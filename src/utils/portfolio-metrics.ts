import type { ImportedReport } from './imported-files';
import { formatDecimal } from './number-format';
import { parseStatisticNumber } from './statement-stats';
import type { BenchmarkData, MarketDataPoint } from './benchmark-data';
import { normalizeMetricId, type MetricId } from '../i18n/metric-localization';
import { SP500_DIVIDEND_YIELDS, SP500_DIVIDENDS_LAST_MONTH } from './sp500-dividend-yields';

export type Metric = {
  id?: MetricId;
  label: string;
  value: string;
  /** Числовое значение для слоя оценок (доли, не проценты). */
  raw?: number;
  /** Значение для сравнения: бенчмарк, TWR, downside capture и т. п. */
  reference?: number;
  /** Число наблюдений (периодов, сделок, дней), на которых построено значение. */
  samples?: number;
  /** Текстовая подробность для оценки (тикер, исходная сумма). */
  note?: string;
};

type Snapshot = {
  start: string;
  end: string;
  value: number;
  netFlow: number | null;
};

type ReturnPeriod = {
  start: string;
  end: string;
  days: number;
  value: number;
  netFlow: number;
};

const DAY_MS = 86_400_000;
const INSUFFICIENT_HISTORY = 'Н/Д';
// Регрессия на рынок (бета, R², TE, IR, Трейнор, Йенсен) по 2–3 точкам бессмысленна: R² по двум точкам всегда 1.
const MIN_REGRESSION_PERIODS = 4;
const NOT_ENOUGH_FOR_REGRESSION = `— (нужно не менее ${MIN_REGRESSION_PERIODS} периодов)`;
// Как в GIPS: доходность за срок меньше года не пересчитывается в годовую — растягивание даёт ложные цифры.
const MIN_ANNUALIZATION_DAYS = 365;
const LESS_THAN_YEAR = '— (история меньше года)';

function formatNumber(value: number) {
  return formatDecimal(value);
}

function formatPercent(value: number) {
  return `${value > 0 ? '+' : ''}${formatNumber(value * 100)}%`;
}

function formatCurrencyAmount(value: number, currency?: string) {
  const symbols: Record<string, string> = {
    USD: '$',
    EUR: '€',
    GBP: '£',
    RUB: '₽',
    PLN: 'zł',
    CZK: 'Kč',
    HUF: 'Ft',
    CHF: 'CHF',
    JPY: '¥',
    CAD: 'CA$',
    AUD: 'A$',
    HKD: 'HK$',
    USDT: '₮',
  };
  const symbol = currency ? symbols[currency.toUpperCase()] ?? currency : '';
  return `${symbol}${formatNumber(value)}`;
}

function parseDate(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function daysBetween(first: string, second: string) {
  return Math.round((parseDate(second) - parseDate(first)) / DAY_MS);
}

function getStatistic(report: ImportedReport, pattern: RegExp) {
  return report.statistics?.find((item) => pattern.test(item.label));
}

function getSnapshot(report: ImportedReport): Snapshot | null {
  if (!report.period || report.period.kind !== 'range' || report.periodConflict) {
    return null;
  }

  const accountValue = getStatistic(
    report,
    /^(?:стоимость счета|net asset value|equity|account value)$/i
  ) ?? getStatistic(report, /^баланс$|^balance$/i);
  const value = accountValue ? parseStatisticNumber(accountValue.value) : null;
  if (value === null || value <= 0) {
    return null;
  }

  const deposits = getStatistic(report, /пополнени|внесени|^deposits?$|^top[\s-]?ups?$/i);
  const withdrawals = getStatistic(report, /вывод|сняти|^withdrawals?$/i);
  const hasCashFlowData = Boolean(deposits || withdrawals);
  const depositValue = deposits ? parseStatisticNumber(deposits.value) : 0;
  const withdrawalValue = withdrawals ? parseStatisticNumber(withdrawals.value) : 0;

  return {
    start: report.period.start,
    end: report.period.end,
    value,
    netFlow:
      hasCashFlowData && depositValue !== null && withdrawalValue !== null
        ? Math.abs(depositValue) - Math.abs(withdrawalValue)
        : null,
  };
}

// Денежные потоки для снимка без пополнений/выводов (PDF): из другого отчёта той же валюты
// с датированными операциями (XLSX), если его период целиком покрывает период снимка.
function getNetFlowFromCashFlows(snapshot: Snapshot, sources: ImportedReport[]) {
  const source = sources.find(
    (report) =>
      report.period?.kind === 'range' &&
      report.period.start <= snapshot.start &&
      report.period.end >= snapshot.end
  );
  if (!source?.cashFlows) {
    return null;
  }
  return source.cashFlows
    .filter((flow) => flow.date >= snapshot.start && flow.date <= snapshot.end)
    .reduce((sum, flow) => sum + flow.amount, 0);
}

function getSnapshots(reports: ImportedReport[], currency?: string) {
  const sameCurrency = reports.filter((report) => report.accountCurrency === currency);
  const flowSources = sameCurrency.filter((report) => report.cashFlows && report.cashFlows.length > 0);
  const snapshots = sameCurrency
    .map(getSnapshot)
    .filter((snapshot): snapshot is Snapshot => snapshot !== null)
    .map((snapshot) =>
      snapshot.netFlow === null
        ? { ...snapshot, netFlow: getNetFlowFromCashFlows(snapshot, flowSources) }
        : snapshot
    )
    .sort((first, second) => first.end.localeCompare(second.end));
  const uniqueSnapshots = new Map<string, Snapshot>();
  for (const snapshot of snapshots) {
    if (!uniqueSnapshots.has(snapshot.end)) {
      uniqueSnapshots.set(snapshot.end, snapshot);
    }
  }
  // Снимок, период которого начинается раньше конца предыдущего (например, XLSX «за всю историю»
  // рядом с квартальными PDF), не продолжает цепочку — он пропускается, а не обрывает её.
  const chain: Snapshot[] = [];
  for (const snapshot of uniqueSnapshots.values()) {
    const previous = chain[chain.length - 1];
    if (previous && snapshot.start <= previous.end) {
      continue;
    }
    chain.push(snapshot);
  }
  return chain;
}

export function hasBenchmarkHistory(reports: ImportedReport[], currency?: string) {
  const snapshots = getSnapshots(reports, currency);
  return snapshots.length >= 2 && getReturnPeriods(snapshots) !== null;
}

function getReturnPeriods(snapshots: Snapshot[]): ReturnPeriod[] | null {
  const periods: ReturnPeriod[] = [];
  for (let index = 1; index < snapshots.length; index += 1) {
    const previous = snapshots[index - 1];
    const current = snapshots[index];
    const days = daysBetween(previous.end, current.end);
    if (
      days <= 0 ||
      current.netFlow === null ||
      daysBetween(previous.end, current.start) < 0 ||
      daysBetween(previous.end, current.start) > 1
    ) {
      return null;
    }

    const denominator = previous.value + current.netFlow * 0.5;
    if (denominator <= 0) {
      return null;
    }
    const periodReturn =
      (current.value - previous.value - current.netFlow) / denominator;
    if (!Number.isFinite(periodReturn) || periodReturn <= -1) {
      return null;
    }

    periods.push({
      start: previous.end,
      end: current.end,
      days,
      netFlow: current.netFlow,
      value: periodReturn,
    });
  }
  return periods;
}

const BENCHMARK_METRIC_LABELS = [
  'Alpha',
  'Доходность сверх T-bills',
  'Max Drawdown S&P 500',
  'Beta',
  'R²',
  'Tracking Error',
  'Information Ratio',
  'Upside/Downside Capture',
  'Active Share',
  'Treynor',
  'Jensen’s Alpha',
  'Alpha Fama–French',
  'Brinson Allocation',
  'Brinson Selection',
];

const DIVIDEND_YIELDS = new Map<string, number>(SP500_DIVIDEND_YIELDS);

// Дивидендная доходность S&P 500 за период: годовая доходность месяца / 365 за каждый день.
// null, если хотя бы для одного месяца нет данных (свежие месяцы не экстраполируются).
function getDividendReturn(start: string, end: string) {
  let total = 0;
  for (let day = parseDate(start) + DAY_MS; day <= parseDate(end); day += DAY_MS) {
    const annualYield = DIVIDEND_YIELDS.get(new Date(day).toISOString().slice(0, 7));
    if (annualYield === undefined) {
      return null;
    }
    total += annualYield / 365;
  }
  return total;
}

function lastPointOnOrBefore(points: MarketDataPoint[], date: string) {
  let match: MarketDataPoint | undefined;
  for (const point of points) {
    if (point.date > date) {
      break;
    }
    match = point;
  }
  return match;
}

function benchmarkMetric(
  label: string,
  value: number | null,
  format: (value: number) => string
): Metric {
  return {
    id: normalizeMetricId(label),
    label,
    value: value === null || !Number.isFinite(value) ? '—' : format(value),
  };
}

export function getBenchmarkMetrics(
  reports: ImportedReport[],
  currency: string | undefined,
  benchmarkData: BenchmarkData | null,
  loading: boolean,
  error: string | null,
  stale: boolean
): Metric[] {
  const unavailable = (reason: string) =>
    BENCHMARK_METRIC_LABELS.map((label) => ({ id: normalizeMetricId(label), label, value: reason }));
  const snapshots = getSnapshots(reports, currency);
  const statusMetric: Metric = {
    id: 'benchmarkFred',
    label: 'Бенчмарк (FRED)',
    value: benchmarkData
      ? `S&P 500 · по ${benchmarkData.prices[benchmarkData.prices.length - 1].date}${
          stale ? ' · устаревший локальный кэш' : ''
        }`
      : loading
        ? 'Загрузка общедоступных рядов'
        : error
          ? `Недоступен: ${error}`
          : currency === 'USD'
            ? 'S&P 500 · ценовой индекс'
            : 'Доступен только для счетов в USD',
  };

  if (snapshots.length < 2) {
    return [
      statusMetric,
      ...unavailable('— (нужны минимум 2 снимка стоимости счёта и данные о денежных потоках)'),
    ];
  }

  const periods = getReturnPeriods(snapshots);
  if (!periods || periods.length === 0) {
    return [
      statusMetric,
      ...unavailable('— (нужна непрерывная история снимков и пополнений/выводов)'),
    ];
  }
  if (!benchmarkData) {
    const reason = loading
      ? '— (загрузка бенчмарка)'
      : `— (${
          currency !== 'USD'
            ? 'для бенчмарка нужен счёт в USD'
            : error
              ? `FRED недоступен: ${error}`
              : 'нет данных бенчмарка'
        })`;
    return [statusMetric, ...unavailable(reason)];
  }

  const observations = periods.flatMap((period) => {
    const start = lastPointOnOrBefore(benchmarkData.prices, period.start);
    const end = lastPointOnOrBefore(benchmarkData.prices, period.end);
    const annualRate = lastPointOnOrBefore(benchmarkData.riskFreeRates, period.end);
    if (!start || !end || !annualRate || start.value <= 0 || end.value <= 0) {
      return [];
    }
    // SP500 во FRED — ценовой индекс; дивиденды добавляются из встроенной таблицы, где она покрывает период.
    const dividendReturn = getDividendReturn(period.start, period.end);
    const marketReturn = end.value / start.value - 1 + (dividendReturn ?? 0);
    const riskFreeReturn = (annualRate.value / 100) * (period.days / 365);
    return Number.isFinite(marketReturn) && Number.isFinite(riskFreeReturn)
      ? [{
          portfolioReturn: period.value,
          marketReturn,
          withDividends: dividendReturn !== null,
          riskFreeReturn,
          days: period.days,
          start: period.start,
          end: period.end,
        }]
      : [];
  });
  const dividendPeriods = observations.filter((item) => item.withDividends).length;
  const dividendCoverage = observations.length ? dividendPeriods / observations.length : 0;
  const coverageStatusMetric: Metric = {
    ...statusMetric,
    value: `${statusMetric.value} · покрытие ${formatNumber(observations.length)}/${formatNumber(periods.length)} периодов · дивиденды ${
      dividendCoverage === 1
        ? 'учтены'
        : `в ${formatNumber(dividendPeriods)}/${formatNumber(observations.length)} периодах`
    } (Shiller, до ${SP500_DIVIDENDS_LAST_MONTH})`,
  };
  if (observations.length === 0) {
    return [
      coverageStatusMetric,
      ...unavailable('— (нет пересечения дат истории портфеля и ряда FRED; S&P 500 доступен с 2016 года)'),
    ];
  }

  const portfolioReturns = observations.map((item) => item.portfolioReturn);
  const marketReturns = observations.map((item) => item.marketReturn);
  const activeReturns = observations.map(
    (item) => item.portfolioReturn - item.marketReturn
  );
  const averagePeriodDays =
    observations.reduce((sum, item) => sum + item.days, 0) / observations.length;
  const periodsPerYear = 365 / averagePeriodDays;
  const portfolioGrowth = portfolioReturns.reduce((growth, value) => growth * (1 + value), 1);
  const marketGrowth = marketReturns.reduce((growth, value) => growth * (1 + value), 1);
  const riskFreeGrowth = observations.reduce(
    (growth, item) => growth * (1 + item.riskFreeReturn),
    1
  );
  const observedDays = observations.reduce((sum, item) => sum + item.days, 0);
  const annualize = (growth: number) =>
    growth > 0 && observedDays >= MIN_ANNUALIZATION_DAYS ? growth ** (365 / observedDays) - 1 : null;
  const annualPortfolio = annualize(portfolioGrowth);
  const annualMarket = annualize(marketGrowth);
  const annualRiskFree = annualize(riskFreeGrowth);
  const annualExcessVsMarket =
    annualPortfolio !== null && annualMarket !== null ? annualPortfolio - annualMarket : null;
  const annualExcessVsCash =
    annualPortfolio !== null && annualRiskFree !== null ? annualPortfolio - annualRiskFree : null;
  const marketDrawdown = getMaxDrawdown(
    marketReturns,
    [observations[0].start, ...observations.map((item) => item.end)]
  ).maximum;
  const meanPortfolio = portfolioReturns.reduce((sum, value) => sum + value, 0) / observations.length;
  const meanMarket = marketReturns.reduce((sum, value) => sum + value, 0) / observations.length;
  const covariance =
    observations.length > 1
      ? observations.reduce(
          (sum, item) =>
            sum + (item.portfolioReturn - meanPortfolio) * (item.marketReturn - meanMarket),
          0
        ) / (observations.length - 1)
      : null;
  const marketDeviation = standardDeviation(marketReturns);
  const portfolioDeviation = standardDeviation(portfolioReturns);
  const sampleMarketVariance = marketDeviation ? marketDeviation ** 2 : 0;
  const beta =
    covariance !== null && sampleMarketVariance > 0
      ? covariance / sampleMarketVariance
      : null;
  const correlation =
    marketDeviation && portfolioDeviation && covariance !== null
      ? covariance / (marketDeviation * portfolioDeviation)
      : null;
  const activeDeviation = standardDeviation(activeReturns);
  const averageActiveReturn =
    activeReturns.reduce((sum, value) => sum + value, 0) / activeReturns.length;
  const riskAdjustedAlpha =
    beta === null
      ? null
      : (observations.reduce(
          (sum, item) =>
            sum +
            (item.portfolioReturn -
              item.riskFreeReturn -
              beta * (item.marketReturn - item.riskFreeReturn)),
          0
        ) /
          observations.length) *
        periodsPerYear;
  const annualizedExcessReturn =
    (observations.reduce(
      (sum, item) => sum + item.portfolioReturn - item.riskFreeReturn,
      0
    ) /
      observations.length) *
    periodsPerYear;
  const capture = (isUpside: boolean) => {
    const selected = observations.filter((item) =>
      isUpside ? item.marketReturn > 0 : item.marketReturn < 0
    );
    if (selected.length === 0) {
      return null;
    }
    const portfolioGrowth = selected.reduce(
      (growth, item) => growth * (1 + item.portfolioReturn),
      1
    );
    const marketGrowth = selected.reduce(
      (growth, item) => growth * (1 + item.marketReturn),
      1
    );
    return marketGrowth === 1 ? null : (portfolioGrowth - 1) / (marketGrowth - 1);
  };
  const upsideCapture = capture(true);
  const downsideCapture = capture(false);
  const formats = {
    ratio: (value: number) => formatNumber(value),
    percent: (value: number) => formatPercent(value),
  };
  const historyNote =
    observations.length < periods.length
      ? ` · ${formatNumber(observations.length)}/${formatNumber(periods.length)} периодов с данными бенчмарка`
      : '';
  const samples = observations.length;
  const regression = (metric: Metric): Metric =>
    samples >= MIN_REGRESSION_PERIODS ? metric : { ...metric, value: NOT_ENOUGH_FOR_REGRESSION };
  const metrics: Metric[] = [
    {
      // Не альфа в строгом смысле: разница доходностей с S&P 500 (с дивидендами, где они есть в таблице).
      ...benchmarkMetric(
        'Alpha',
        portfolioGrowth - marketGrowth,
        (value) =>
          `${formatPercent(value)}${
            annualExcessVsMarket === null ? '' : ` · ${formatPercent(annualExcessVsMarket)}/год`
          }${historyNote}`
      ),
      raw: annualExcessVsMarket ?? undefined,
      // Доля периодов, где бенчмарк включает дивиденды: 1 — сравнение с полной доходностью.
      reference: dividendCoverage,
      samples,
    },
    {
      ...benchmarkMetric(
        'Доходность сверх T-bills',
        annualExcessVsCash ?? portfolioGrowth - riskFreeGrowth,
        (value) => `${formatPercent(value)}${annualExcessVsCash === null ? ' за период' : '/год'} · T-bill 3M`
      ),
      id: 'excessOverRiskFree',
      raw: annualExcessVsCash ?? undefined,
      samples,
    },
    {
      ...benchmarkMetric(
        'Max Drawdown S&P 500',
        marketDrawdown,
        (value) => `${formatPercent(value)} · те же даты`
      ),
      id: 'benchmarkMaxDrawdown',
      raw: marketDrawdown,
      samples,
    },
    regression(benchmarkMetric('Beta', beta, formats.ratio)),
    regression(benchmarkMetric(
      'R²',
      correlation === null ? null : Math.min(1, Math.max(0, correlation ** 2)),
      formats.ratio
    )),
    regression(benchmarkMetric(
      'Tracking Error',
      activeDeviation === null ? null : activeDeviation * Math.sqrt(periodsPerYear),
      formats.percent
    )),
    regression(benchmarkMetric(
      'Information Ratio',
      activeDeviation && activeDeviation > 0
        ? (averageActiveReturn / activeDeviation) * Math.sqrt(periodsPerYear)
        : null,
      formats.ratio
    )),
    {
      id: 'upsideDownsideCapture',
      label: 'Upside/Downside Capture',
      value: `${upsideCapture === null ? '—' : formatPercent(upsideCapture)} / ${
        downsideCapture === null ? '—' : formatPercent(downsideCapture)
      }`,
      raw: upsideCapture ?? undefined,
      reference: downsideCapture ?? undefined,
      samples,
    },
    {
      id: 'activeShare',
      label: 'Active Share',
      value: '— (нужны веса бумаг и состав бенчмарка; тикеры не отправляются наружу)',
    },
    regression(benchmarkMetric(
      'Treynor',
      beta && beta !== 0 ? annualizedExcessReturn / beta : null,
      formats.percent
    )),
    regression(benchmarkMetric('Jensen’s Alpha', riskAdjustedAlpha, formats.percent)),
    {
      id: 'famaFrenchAlpha',
      label: 'Alpha Fama–French',
      value: '— (нужны ряды факторов Fama–French)',
    },
    {
      id: 'brinsonAllocation',
      label: 'Brinson Allocation',
      value: '— (нужны секторные веса портфеля и бенчмарка)',
    },
    {
      id: 'brinsonSelection',
      label: 'Brinson Selection',
      value: '— (нужны доходности и секторные веса бумаг)',
    },
  ];

  return [coverageStatusMetric, ...metrics];
}

function standardDeviation(values: number[]) {
  if (values.length < 2) {
    return null;
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance =
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function quantile(values: number[], probability: number) {
  const sorted = values.slice().sort((first, second) => first - second);
  const position = (sorted.length - 1) * probability;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  return (
    sorted[lowerIndex] +
    (sorted[upperIndex] - sorted[lowerIndex]) * (position - lowerIndex)
  );
}

function xirr(cashFlows: Array<{ date: string; amount: number }>) {
  const start = parseDate(cashFlows[0].date);
  const npv = (rate: number) =>
    cashFlows.reduce((sum, flow) => {
      const years = (parseDate(flow.date) - start) / (365 * DAY_MS);
      return sum + flow.amount / (1 + rate) ** years;
    }, 0);

  const bounds = [-0.9999, -0.99, -0.9, -0.5, 0, 0.1, 0.5, 1, 10, 100, 1_000, 1_000_000];
  for (let index = 1; index < bounds.length; index += 1) {
    let lower = bounds[index - 1];
    let upper = bounds[index];
    let lowerValue = npv(lower);
    const upperValue = npv(upper);
    if (lowerValue === 0) {
      return lower;
    }
    if (upperValue === 0) {
      return upper;
    }
    if (
      !Number.isFinite(lowerValue) ||
      !Number.isFinite(upperValue) ||
      (lowerValue < 0) === (upperValue < 0)
    ) {
      continue;
    }

    for (let iteration = 0; iteration < 100; iteration += 1) {
      const middle = (lower + upper) / 2;
      const middleValue = npv(middle);
      if (!Number.isFinite(middleValue)) {
        break;
      }
      if (Math.abs(middleValue) < 1e-8) {
        return middle;
      }
      if ((lowerValue < 0) !== (middleValue < 0)) {
        upper = middle;
      } else {
        lower = middle;
        lowerValue = middleValue;
      }
    }
    return (lower + upper) / 2;
  }
  return null;
}

function getMaxDrawdown(returns: number[], dates: string[]) {
  let value = 1;
  let peak = 1;
  let peakDate = dates[0];
  let maximum = 0;
  let maximumDuration = 0;
  let underwaterStart: string | null = null;

  for (let index = 0; index < returns.length; index += 1) {
    value *= 1 + returns[index];
    if (value >= peak) {
      peak = value;
      peakDate = dates[index + 1];
      if (underwaterStart) {
        maximumDuration = Math.max(
          maximumDuration,
          daysBetween(underwaterStart, dates[index + 1])
        );
        underwaterStart = null;
      }
    } else {
      underwaterStart ??= peakDate;
      maximum = Math.min(maximum, value / peak - 1);
      maximumDuration = Math.max(
        maximumDuration,
        daysBetween(underwaterStart, dates[index + 1])
      );
    }
  }
  return { maximum, duration: maximumDuration };
}

// Безрисковая доходность каждого периода по ставке DGS3MO; null, если хотя бы для одного периода ставки нет.
function getRiskFreeReturns(periods: ReturnPeriod[], riskFreeRates?: MarketDataPoint[]) {
  if (!riskFreeRates || riskFreeRates.length === 0) {
    return null;
  }
  const values: number[] = [];
  for (const period of periods) {
    const rate = lastPointOnOrBefore(riskFreeRates, period.end);
    if (!rate) {
      return null;
    }
    values.push((rate.value / 100) * (period.days / 365));
  }
  return values;
}

function buildMetrics(
  snapshots: Snapshot[],
  periods: ReturnPeriod[],
  currency?: string,
  riskFreeRates?: MarketDataPoint[]
): Metric[] {
  const returns = periods.map((period) => period.value);
  const riskFreeReturns = getRiskFreeReturns(periods, riskFreeRates);
  const excessReturns = riskFreeReturns
    ? returns.map((value, index) => value - riskFreeReturns[index])
    : returns;
  const dates = [snapshots[0].end, ...periods.map((period) => period.end)];
  const totalDays = daysBetween(dates[0], dates[dates.length - 1]);
  const averagePeriodDays = periods.reduce((sum, period) => sum + period.days, 0) / periods.length;
  const periodsPerYear = 365 / averagePeriodDays;
  const cumulativeReturn = returns.reduce((value, result) => value * (1 + result), 1) - 1;
  const annualizedReturn =
    totalDays >= MIN_ANNUALIZATION_DAYS && cumulativeReturn > -1
      ? (1 + cumulativeReturn) ** (365 / totalDays) - 1
      : null;
  const volatility = standardDeviation(returns);
  const annualizedVolatility =
    volatility === null ? null : volatility * Math.sqrt(periodsPerYear);
  const downsideDeviation =
    Math.sqrt(
      returns.reduce((sum, value) => sum + Math.min(value, 0) ** 2, 0) / returns.length
    ) * Math.sqrt(periodsPerYear);
  const averageAnnualReturn =
    (returns.reduce((sum, value) => sum + value, 0) / returns.length) * periodsPerYear;
  const drawdown = getMaxDrawdown(returns, dates);
  const xirrFlows: Array<{ date: string; amount: number }> = [
    { date: snapshots[0].end, amount: -snapshots[0].value },
  ];

  for (const period of periods) {
    const midpoint = new Date(
      (parseDate(period.start) + parseDate(period.end)) / 2
    ).toISOString().slice(0, 10);
    if (period.netFlow !== 0) {
      xirrFlows.push({ date: midpoint, amount: -period.netFlow });
    }
  }
  xirrFlows.push({
    date: snapshots[snapshots.length - 1].end,
    amount: snapshots[snapshots.length - 1].value,
  });
  const moneyWeightedReturn = totalDays >= MIN_ANNUALIZATION_DAYS ? xirr(xirrFlows) : null;
  const excessDeviation = standardDeviation(excessReturns);
  const averageAnnualExcess =
    (excessReturns.reduce((sum, value) => sum + value, 0) / excessReturns.length) * periodsPerYear;
  const sharpe =
    excessDeviation && excessDeviation > 0
      ? averageAnnualExcess / (excessDeviation * Math.sqrt(periodsPerYear))
      : null;
  const sortino =
    downsideDeviation > 0 ? averageAnnualReturn / downsideDeviation : null;
  const calmar =
    drawdown.maximum < 0 && annualizedReturn !== null
      ? annualizedReturn / Math.abs(drawdown.maximum)
      : null;
  const positiveReturns = returns.reduce((sum, value) => sum + Math.max(value, 0), 0);
  const negativeReturns = returns.reduce((sum, value) => sum + Math.abs(Math.min(value, 0)), 0);
  const omega = negativeReturns > 0 ? positiveReturns / negativeReturns : null;
  const varQuantile = returns.length >= 20 ? quantile(returns, 0.05) : null;
  const cvarReturns =
    varQuantile === null ? [] : returns.filter((value) => value <= varQuantile);
  const cvar = cvarReturns.length
    ? cvarReturns.reduce((sum, value) => sum + value, 0) / cvarReturns.length
    : null;
  const formatRatio = (value: number | null) =>
    value === null || !Number.isFinite(value) ? '—' : formatNumber(value);
  const formatAnnualized = (value: number | null) =>
    totalDays < MIN_ANNUALIZATION_DAYS
      ? LESS_THAN_YEAR
      : value === null || !Number.isFinite(value) ? '—' : formatPercent(value);
  const formatVolatility = (value: number | null) =>
    value === null || !Number.isFinite(value) ? '—' : formatPercent(value);
  const varAmount =
    varQuantile === null ? null : Math.max(0, -varQuantile) * snapshots[snapshots.length - 1].value;
  const cvarAmount =
    cvar === null ? null : Math.max(0, -cvar) * snapshots[snapshots.length - 1].value;

  return [
    { id: 'cashFlowPeriods', label: 'Периодов с денежными потоками', value: formatNumber(periods.length) },
    { id: 'cumulativeReturn', label: 'Cumulative Return (TWR)', value: formatPercent(cumulativeReturn) },
    { id: 'twr', label: 'TWR', value: `${formatPercent(cumulativeReturn)} · Modified Dietz` },
    { id: 'cagr', label: 'CAGR', value: formatAnnualized(annualizedReturn) },
    { id: 'annualizedReturn', label: 'Annualized Return', value: formatAnnualized(annualizedReturn) },
    {
      id: 'mwrXirr',
      label: 'MWR / XIRR',
      value:
        totalDays < MIN_ANNUALIZATION_DAYS
          ? LESS_THAN_YEAR
          : moneyWeightedReturn === null
          ? '— (XIRR не сошёлся)'
          : `${formatPercent(moneyWeightedReturn)} · потоки по середине периода`,
      raw: moneyWeightedReturn ?? undefined,
      reference: annualizedReturn ?? undefined,
      samples: periods.length,
    },
    { id: 'annualizedVolatility', label: 'Стандартное отклонение (год.)', value: formatVolatility(annualizedVolatility) },
    { id: 'downsideDeviation', label: 'Downside Deviation (год.)', value: formatVolatility(downsideDeviation) },
    {
      id: 'maxDrawdown',
      label: 'Max Drawdown',
      value: formatPercent(drawdown.maximum),
      raw: drawdown.maximum,
      samples: periods.length,
    },
    { id: 'drawdownDuration', label: 'Drawdown Duration', value: `${formatNumber(drawdown.duration)} дн.` },
    {
      id: 'var95',
      label: 'VaR 95% (период)',
      value:
        varQuantile === null || varAmount === null
          ? '— (нужно не менее 20 периодов)'
        : `${formatPercent(Math.max(0, -varQuantile))} · ${formatCurrencyAmount(varAmount, currency)}`,
    },
    {
      id: 'cvar95',
      label: 'CVaR 95% (период)',
      value:
        cvar === null || cvarAmount === null
          ? '— (нужно не менее 20 периодов)'
        : `${formatPercent(Math.max(0, -cvar))} · ${formatCurrencyAmount(cvarAmount, currency)}`,
    },
    {
      id: 'sharpe',
      label: 'Sharpe (безрисковая ставка 0%)',
      value:
        sharpe === null || !Number.isFinite(sharpe)
          ? '—'
          : `${formatRatio(sharpe)} · rf ${riskFreeReturns ? 'T-bill 3M' : '0%'}`,
      raw: sharpe ?? undefined,
      samples: periods.length,
    },
    { id: 'sortino', label: 'Sortino (целевая доходность 0%)', value: formatRatio(sortino) },
    { id: 'calmar', label: 'Calmar', value: formatRatio(calmar) },
    { id: 'omega', label: 'Omega (порог 0%)', value: formatRatio(omega) },
  ];
}

export function getDynamicMetrics(
  reports: ImportedReport[],
  currency?: string,
  riskFreeRates?: MarketDataPoint[]
): Metric[] {
  const snapshots = getSnapshots(reports, currency);
  const notAvailable = (reason: string): Metric[] =>
    [
      'Cumulative Return (TWR)',
      'TWR',
      'CAGR',
      'MWR / XIRR',
      'Annualized Return',
      'Стандартное отклонение (год.)',
      'Downside Deviation (год.)',
      'Max Drawdown',
      'Drawdown Duration',
      'VaR 95% (период)',
      'CVaR 95% (период)',
      'Sharpe (безрисковая ставка 0%)',
      'Sortino (целевая доходность 0%)',
      'Calmar',
      'Omega (порог 0%)',
    ].map((label) => ({ id: normalizeMetricId(label), label, value: reason }));

  if (snapshots.length < 2) {
    return [
      { id: 'snapshots', label: 'Снимков портфеля', value: formatNumber(snapshots.length) },
      ...notAvailable(INSUFFICIENT_HISTORY),
    ];
  }

  const periods = getReturnPeriods(snapshots);
  if (!periods || periods.length === 0) {
    return [
      { id: 'snapshots', label: 'Снимков портфеля', value: formatNumber(snapshots.length) },
      ...notAvailable('— (нет непрерывной истории или данных о пополнениях/выводах)'),
    ];
  }

  // Ставка DGS3MO — долларовая, поэтому для других валют Sharpe остаётся при rf 0%.
  return buildMetrics(snapshots, periods, currency, currency === 'USD' ? riskFreeRates : undefined);
}
