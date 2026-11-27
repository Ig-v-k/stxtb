import type { BenchmarkData } from './benchmark-data';
import {
  isMetricValueAvailable,
  type ImportedReport,
  type StatementPosition,
} from './imported-files';
import {
  getBenchmarkMetrics,
  getDynamicMetrics,
  type Metric,
} from './portfolio-metrics';
import { parseStatisticNumber } from './statement-stats';
import { formatDecimal } from './number-format';
import { normalizeMetricId } from '../i18n/metric-localization';
import { assessPortfolio, summarizeAssessments } from './portfolio-assessment';
import {
  getListingCurrency,
  DIVERSIFIED_REGIONS,
  lookupInstrument,
  REGIONS,
  SECTORS,
  type InstrumentInfo,
} from './instrument-reference';
import { getLookupKey, type OnlineInstrument } from './online-instrument-lookup';

type OnlineData = Record<string, OnlineInstrument>;

const DAY_MS = 86_400_000;
// ETF сам по себе диверсифицирован, поэтому не участвует в оценке концентрации на одной компании.
const ETF_PATTERN = /\betf\b|\bucits\b|ishares|vanguard|spdr|xtrackers|amundi|invesco|lyxor|wisdomtree/i;

function looksLikeEtf(position: StatementPosition) {
  return ETF_PATTERN.test(position.assetClass) || ETF_PATTERN.test(position.instrumentName);
}

// Классификация позиции: справочник → онлайн-данные (если включены) → эвристика по названию.
function classifyPosition(position: StatementPosition, online?: OnlineData) {
  const etfLike = looksLikeEtf(position);
  const onlineEntry = online?.[getLookupKey(position)];
  const info = lookupInstrument(position, etfLike, onlineEntry);
  const etf = info ? info.kind === 'etf' : onlineEntry?.kind ? onlineEntry.kind === 'etf' : etfLike;
  return { info, etf };
}

type ExposureItem = { position: StatementPosition; weight: number; info: InstrumentInfo | null; etf: boolean };

function addShare(map: Map<string, number>, key: string, weight: number) {
  map.set(key, (map.get(key) ?? 0) + weight);
}

function shareRows(id: 'sectorShare' | 'regionShare' | 'assetMixShare', label: string, map: Map<string, number>): Metric[] {
  return Array.from(map.entries())
    .filter(([, weight]) => weight > 0)
    .sort((first, second) => second[1] - first[1])
    .map(([key, weight]) => ({ id, label: `${label}: ${key}`, value: formatShare(weight * 100), raw: weight, note: key }));
}

// Экспозиции по сектору, региону, классу активов и валюте котировки — по встроенному справочнику, без сети.
// Веса — доли в стоимости бумаг (не счёта).
function getExposureMetrics(items: ExposureItem[], accountCurrency?: string): Metric[] {
  const coverage = items.reduce((sum, item) => sum + (item.info ? item.weight : 0), 0);
  const sectors = new Map<string, number>();
  const regions = new Map<string, number>();
  const assets = new Map<string, number>();
  let currencyKnown = 0;
  let foreignCurrency = 0;

  for (const item of items) {
    const { info, weight } = item;
    const asset = info?.asset ?? (item.etf ? 'unknown' : 'equity');
    addShare(assets, asset, weight);
    if (asset !== 'equity') {
      addShare(sectors, asset === 'unknown' ? 'unknown' : 'nonEquity', weight);
      addShare(regions, asset === 'unknown' ? 'unknown' : 'nonEquity', weight);
    } else {
      addShare(sectors, info?.sector ?? (info?.kind === 'etf' ? 'broadEtf' : 'unknown'), weight);
      addShare(regions, info?.region ?? 'unknown', weight);
    }
    const currency = getListingCurrency(item.position, info);
    if (currency) {
      currencyKnown += weight;
      if (accountCurrency && currency !== accountCurrency) foreignCurrency += weight;
    }
  }

  const top = (map: Map<string, number>, keys: readonly string[]) =>
    Array.from(map.entries())
      .filter(([key]) => keys.includes(key))
      .reduce<[string, number] | null>((best, entry) => (!best || entry[1] > best[1] ? entry : best), null);
  const sectorCoverage = 1 - (sectors.get('unknown') ?? 0);
  const regionCoverage = 1 - (regions.get('unknown') ?? 0);
  const topSector = top(sectors, SECTORS);
  // global и developed сами диверсифицированы по странам, поэтому концентрацией не считаются.
  const topRegion = top(regions, REGIONS.filter((region) => !DIVERSIFIED_REGIONS.includes(region)));
  const covered = items.filter((item) => item.info).length;
  const coveredOnline = items.filter((item) => item.info?.source === 'online').length;
  const metrics: Metric[] = [
    {
      id: 'referenceCoverage',
      label: 'Покрытие справочником',
      value: `${formatNumber(covered)}/${formatNumber(items.length)} · ${formatShare(coverage * 100)} стоимости${
        coveredOnline ? ` · онлайн: ${formatNumber(coveredOnline)}` : ''
      }`,
      raw: coverage,
    },
  ];
  if (topSector) {
    metrics.push({
      id: 'sectorExposure',
      label: 'Секторная экспозиция',
      value: `макс. ${formatShare(topSector[1] * 100)} · данных ${formatShare(sectorCoverage * 100)}`,
      raw: topSector[1],
      reference: sectorCoverage,
      note: topSector[0],
    });
  }
  metrics.push(...shareRows('sectorShare', 'Сектор', sectors));
  if (topRegion || regions.size > 0) {
    metrics.push({
      id: 'countryExposure',
      label: 'Страновая экспозиция',
      value: `макс. ${formatShare((topRegion?.[1] ?? 0) * 100)} · данных ${formatShare(regionCoverage * 100)}`,
      raw: topRegion?.[1] ?? 0,
      reference: regionCoverage,
      note: topRegion?.[0],
    });
  }
  metrics.push(...shareRows('regionShare', 'Регион', regions));
  metrics.push(...shareRows('assetMixShare', 'Класс', assets));
  if (accountCurrency && currencyKnown > 0) {
    const share = foreignCurrency / currencyKnown;
    metrics.push({
      id: 'currencyExposure',
      label: 'Валютная экспозиция',
      value: `${formatShare(share * 100)} не в ${accountCurrency} · данных ${formatShare(currencyKnown * 100)}`,
      raw: share,
      reference: currencyKnown,
    });
  }
  return metrics;
}

const PRIMARY_METRIC_PATTERNS = [
  /^(?:Снимков портфеля|Периодов с денежными потоками)$/i,
  /^(?:Стоимость сч[её]та|Account Value|Net Asset Value|Equity)$/i,
  /^(?:Cumulative Return \(TWR\)|Annualized Return|CAGR)$/i,
  /^Max Drawdown$/i,
  /^Топ-3 \(доля (?:счёта|бумаг)\)$/i,
  /^Unrealized PnL \(%\)$/i,
  /^Unrealized PnL$/i,
  /^Profit Factor$/i,
  /^Закрытых сделок$/i,
  /^Expectancy$/i,
];

const CURRENCY_SYMBOLS: Record<string, string> = {
  '$': 'USD',
  '€': 'EUR',
  '£': 'GBP',
  '₽': 'RUB',
  '¥': 'JPY',
  'zł': 'PLN',
  'Kč': 'CZK',
  'Ft': 'HUF',
  '₮': 'USDT',
};

const CURRENCY_DISPLAY_SYMBOLS: Record<string, string> = {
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

function formatNumber(value: number) {
  return formatDecimal(value);
}

function formatMoney(value: number, currency?: string) {
  const sign = value < 0 ? '-' : '';
  const symbol = currency ? CURRENCY_DISPLAY_SYMBOLS[currency.toUpperCase()] ?? currency : '';
  return `${sign}${symbol}${formatNumber(Math.abs(value))}`;
}

function formatCurrencyCode(value: string) {
  return value
    .replace(/\bUSD\b/gi, '$')
    .replace(/\bEUR\b/gi, '€')
    .replace(/\bGBP\b/gi, '£')
    .replace(/\bRUB\b/gi, '₽')
    .replace(/\bPLN\b/gi, 'zł')
    .replace(/\bCZK\b/gi, 'Kč')
    .replace(/\bHUF\b/gi, 'Ft')
    .replace(/\bCHF\b/gi, 'CHF')
    .replace(/\bJPY\b/gi, '¥')
    .replace(/\bCAD\b/gi, 'CA$')
    .replace(/\bAUD\b/gi, 'A$')
    .replace(/\bHKD\b/gi, 'HK$')
    .replace(/\bUSDT\b/gi, '₮');
}

function getDisplayCurrency(value: string, fallback?: string) {
  const code = /\b(USD|EUR|GBP|RUB|PLN|CZK|HUF|CHF|JPY|CAD|AUD|HKD|USDT)\b/i.exec(value)?.[1];
  if (code) return CURRENCY_DISPLAY_SYMBOLS[code.toUpperCase()] ?? code;
  const symbol = /CA\$|A\$|HK\$|[$€£₽¥]|zł|Kč|Ft|₮|CHF/i.exec(value)?.[0];
  if (symbol) {
    const symbolCode = CURRENCY_SYMBOLS[symbol];
    return symbolCode ? CURRENCY_DISPLAY_SYMBOLS[symbolCode] : symbol;
  }
  return fallback ? CURRENCY_DISPLAY_SYMBOLS[fallback.toUpperCase()] ?? fallback : '';
}

function formatPercent(value: number) {
  return `${value > 0 ? '+' : ''}${formatNumber(value)}%`;
}

function formatShare(value: number) {
  return `${formatNumber(value)}%`;
}

function getStatistic(report: ImportedReport, ...labels: string[]) {
  return report.statistics?.find((item) => labels.includes(item.label));
}

function getStatisticMatching(report: ImportedReport, pattern: RegExp) {
  return report.statistics?.find((item) => pattern.test(item.label));
}

function formatStatisticValue(value: string, currency?: string, label?: string) {
  const hasCurrency = /\b(?:USD|EUR|GBP|RUB|PLN|CZK|HUF|CHF|JPY|CAD|AUD|HKD|USDT)\b|CA\$|A\$|HK\$|[$€£₽¥]|zł|Kč|Ft|₮/i.test(value);
  const hasPercent = /%|percent|процент/i.test(value);
  const numericValue = parseStatisticNumber(value);
  const isPercentage = /%|percent|процент|доходност|return|volatility|deviation|drawdown|capture|alpha/i.test(label ?? '');
  // «Profit Factor» и «Payoff Ratio» — безразмерные отношения: без знака «+» и без валюты.
  const isRatio = /factor|ratio/i.test(label ?? '');
  const isMonetary = !isRatio && /p.?n.?l|profit|loss|income|dividend|deposit|withdraw|cash|balance|equity|account value|net asset value|collateral|margin|fee|commission|swap|turnover|volume|cost|expectancy|price|amount|tax|стоимост|баланс|прибыл|убыт|доход|дивиденд|пополн|вывод|средств|обеспеч|комис|своп|оборот|объем|налог/i.test(label ?? '');
  const isProfitLoss = !isRatio && /p.?n.?l|profit|loss|результат|прибы|убыток|изменени/i.test(label ?? '');
  if (isPercentage && numericValue !== null && !hasPercent) {
    const sign = isProfitLoss && numericValue > 0 ? '+' : '';
    return `${sign}${formatNumber(numericValue)}%`;
  }
  if (numericValue === null) return formatCurrencyCode(value);
  if (!hasPercent && !isPercentage && (isMonetary || hasCurrency)) {
    const symbol = getDisplayCurrency(value, currency);
    if (symbol) {
      const sign = numericValue < 0 ? '-' : isProfitLoss && numericValue > 0 ? '+' : '';
      return `${sign}${symbol}${formatNumber(Math.abs(numericValue))}`;
    }
  }

  const numericToken = /[-+]?\d[\d\u00a0 ,.'’]*/.exec(value);
  if (!numericToken || numericToken.index === undefined) return formatCurrencyCode(value);
  const trailingWhitespace = /\s+$/.exec(numericToken[0])?.[0] ?? '';
  const tokenEnd = numericToken.index + numericToken[0].length - trailingWhitespace.length;
  const sign = isProfitLoss && numericValue > 0 ? '+' : '';
  return `${value.slice(0, numericToken.index)}${sign}${formatNumber(numericValue)}${value.slice(tokenEnd)}`;
}

function getSourceMetric(report: ImportedReport, label: string, pattern: RegExp, currency?: string, percentage = false): Metric {
  const statistic = getStatisticMatching(report, pattern);
  if (!statistic) return { id: normalizeMetricId(label), label, value: '— (нет данных в отчёте)' };
  if (percentage) {
    const value = parseStatisticNumber(statistic.value);
    const isProfitLoss = /p.?n.?l|profit|loss|результат|прибы|убыток/i.test(label);
    const sign = isProfitLoss && value !== null && value > 0 ? '+' : '';
    return { id: normalizeMetricId(label), label, value: value === null ? statistic.value : `${sign}${formatNumber(value)}%` };
  }
  return { id: normalizeMetricId(label), label, value: formatStatisticValue(statistic.value, currency, statistic.label) };
}

function getPositionAnalysis(
  positions: StatementPosition[],
  accountCurrency?: string,
  accountValue?: number | null,
  online?: OnlineData
) {
  const isEtf = (position: StatementPosition) => classifyPosition(position, online).etf;
  const valuedPositions = positions.flatMap((position) => {
    const amount = parseStatisticNumber(position.marketValue);
    if (amount === null) return [];
    const symbol = /[$€£₽]/.exec(position.marketValue)?.[0];
    const code = /\b(?:USD|EUR|GBP|RUB|PLN|CZK|HUF|CHF|JPY|CAD|AUD|HKD|USDT)\b/i.exec(position.marketValue)?.[0];
    const currency = code?.toUpperCase() ?? (symbol ? CURRENCY_SYMBOLS[symbol] : accountCurrency);
    return [{ position, amount, currency: currency ?? '' }];
  });
  const currencies = new Set(valuedPositions.map((item) => item.currency));
  const comparable = valuedPositions.length > 0 && currencies.size === 1;
  const total = comparable ? valuedPositions.reduce((sum, item) => sum + item.amount, 0) : null;
  const largest = comparable ? valuedPositions.reduce((first, second) => second.amount > first.amount ? second : first) : null;
  const currency = comparable ? valuedPositions[0].currency || undefined : undefined;
  const portfolioValueForWeight =
    comparable && typeof accountValue === 'number' && accountValue > 0 && currency === accountCurrency
      ? accountValue
      : null;
  const weightTotal = portfolioValueForWeight ?? total;
  const assetClasses = new Set(positions.map((position) => position.assetClass).filter(Boolean));
  const classMetrics: Metric[] = [];
  const concentrationMetrics: Metric[] = [];
  const exposureMetrics: Metric[] = [];

  if (comparable && total !== null) {
    const totalsByClass = new Map<string, { amount: number; count: number }>();
    for (const item of valuedPositions) {
      const label = item.position.assetClass || 'Класс не указан';
      const current = totalsByClass.get(label) ?? { amount: 0, count: 0 };
      current.amount += item.amount;
      current.count += 1;
      totalsByClass.set(label, current);
    }
    for (const [label, value] of totalsByClass) {
      classMetrics.push({
        label: `${label} (${formatNumber(value.count)})`,
        value: `${formatMoney(value.amount, currency)} · ${total === 0 ? '—' : formatShare((value.amount / total) * 100)}`,
      });
    }
  }
  if (positions.length > 0) {
    concentrationMetrics.push({
      label: 'Оценено',
      value: `${formatNumber(valuedPositions.length)}/${formatNumber(positions.length)} · ${formatShare((valuedPositions.length / positions.length) * 100)}`,
    });
  }
  if (comparable && valuedPositions.length === positions.length) {
    const grossValue = valuedPositions.reduce((sum, item) => sum + Math.abs(item.amount), 0);
    if (grossValue > 0) {
      const weights = valuedPositions.map((item) => Math.abs(item.amount) / grossValue).sort((first, second) => second - first);
      const shareDenominator = portfolioValueForWeight ?? grossValue;
      const topWeights = valuedPositions.map((item) => Math.abs(item.amount) / shareDenominator).sort((first, second) => second - first);
      const hhi = weights.reduce((sum, weight) => sum + weight ** 2, 0);
      const etfShare =
        valuedPositions
          .filter((item) => isEtf(item.position))
          .reduce((sum, item) => sum + Math.abs(item.amount), 0) / grossValue;
      const stocks = valuedPositions.filter((item) => !isEtf(item.position));
      const largestStock = stocks.length
        ? stocks.reduce((first, second) => Math.abs(second.amount) > Math.abs(first.amount) ? second : first)
        : null;
      concentrationMetrics.push(
        { label: 'HHI', value: `${formatNumber(hhi * 10_000)} / ${formatNumber(10_000)}` },
        { id: 'effectivePositions', label: 'Эфф. позиций', value: formatNumber(1 / hhi), raw: 1 / hhi, reference: etfShare },
        { label: portfolioValueForWeight !== null ? 'Топ-3 (доля счёта)' : 'Топ-3 (доля бумаг)', value: formatShare(topWeights.slice(0, 3).reduce((sum, weight) => sum + weight, 0) * 100) },
        { label: portfolioValueForWeight !== null ? 'Топ-1 (доля счёта)' : 'Топ-1 (доля бумаг)', value: formatShare((topWeights[0] ?? 0) * 100) },
        { label: portfolioValueForWeight !== null ? 'Топ-5 (доля счёта)' : 'Топ-5 (доля бумаг)', value: formatShare(topWeights.slice(0, 5).reduce((sum, weight) => sum + weight, 0) * 100) }
      );
      exposureMetrics.push(
        ...getExposureMetrics(
          valuedPositions.map((item) => {
            const { info, etf } = classifyPosition(item.position, online);
            return { position: item.position, weight: Math.abs(item.amount) / grossValue, info, etf };
          }),
          accountCurrency
        )
      );
      if (largestStock) {
        const share = Math.abs(largestStock.amount) / shareDenominator;
        concentrationMetrics.push({
          id: 'largestStock',
          label: 'Крупнейшая акция (без ETF)',
          value: `${largestStock.position.symbol} · ${formatShare(share * 100)}`,
          raw: share,
          note: largestStock.position.symbol,
        });
      }
      for (const item of valuedPositions) {
        concentrationMetrics.push({
          label: `Доля ${item.position.symbol} (${portfolioValueForWeight !== null ? 'сч.' : 'поз.'})`,
          value: formatShare((Math.abs(item.amount) / shareDenominator) * 100),
        });
      }
    }
  }
  return {
    valuedCount: valuedPositions.length,
    unvaluedCount: positions.length - valuedPositions.length,
    assetClassCount: assetClasses.size,
    total,
    weightTotal,
    weightBasis: portfolioValueForWeight !== null ? 'сч.' : 'поз.',
    currency,
    largest,
    classMetrics,
    concentrationMetrics,
    exposureMetrics,
  };
}

function splitPrimaryMetrics(metrics: Metric[]) {
  const primaryMetrics: Metric[] = [];
  const selectedMetrics = new Set<Metric>();
  for (const pattern of PRIMARY_METRIC_PATTERNS) {
    const metric = metrics.find((candidate) => !selectedMetrics.has(candidate) && pattern.test(candidate.label));
    if (metric) {
      primaryMetrics.push(metric);
      selectedMetrics.add(metric);
    }
  }
  return { primaryMetrics, otherMetrics: metrics.filter((metric) => !selectedMetrics.has(metric)) };
}

// Метрики сделок хранятся в отчёте строками; для оценок добавляем числовые значения и число сделок.
function withTradeValues(metrics: Metric[]): Metric[] {
  const idOf = (metric: Metric) => metric.id ?? normalizeMetricId(metric.label);
  const valueOf = (id: string) => {
    const metric = metrics.find((item) => idOf(item) === id);
    return metric ? parseStatisticNumber(metric.value) : null;
  };
  const trades = valueOf('closedTrades') ?? undefined;
  const expectancy = valueOf('expectancy');
  return metrics.map((metric) => {
    const id = idOf(metric);
    if (!['profitFactor', 'resultWithoutBestTrade', 'avgHoldingWinners', 'avgHoldingLosers'].includes(id)) {
      return metric;
    }
    // Единицу «дн» отрезаем: точку из «дн.» parseStatisticNumber принял бы за разделитель.
    const raw = parseStatisticNumber(metric.value.replace(/\s*дн\.?\s*$/, ''));
    if (raw === null || !isMetricValueAvailable(metric.value)) return metric;
    return {
      ...metric,
      id,
      raw,
      samples: trades,
      // Для «без лучшей сделки» важно, был ли общий результат положительным (знак Expectancy).
      reference: id === 'resultWithoutBestTrade' && expectancy !== null ? expectancy : metric.reference,
      note: id === 'resultWithoutBestTrade' ? metric.value : metric.note,
    };
  });
}

type BenchmarkState = {
  data: BenchmarkData | null;
  loading: boolean;
  error: string | null;
  stale: boolean;
};

export function buildPortfolioScreenData(
  sortedReports: ImportedReport[],
  latestReport: ImportedReport | undefined,
  benchmarkState: BenchmarkState,
  online?: OnlineData
) {
  const metricGroups: Metric[][] = [];
  const positions = latestReport?.positions ?? [];

  if (latestReport) {
    const accountValue = getStatistic(latestReport, 'Стоимость счета', 'Баланс');
    const freeFunds = getStatistic(latestReport, 'Свободные средства');
    const accountValueNumber = accountValue ? parseStatisticNumber(accountValue.value) : null;
    const freeFundsNumber = freeFunds ? parseStatisticNumber(freeFunds.value) : null;
    const collateral = getStatistic(latestReport, 'Обеспечение');
    const collateralNumber = collateral ? parseStatisticNumber(collateral.value) : null;
    const latestReportEnd = latestReport.period?.kind === 'range' ? latestReport.period.end : undefined;
    const previousReport = latestReportEnd
      ? sortedReports.find((report) =>
          report.id !== latestReport.id &&
          report.period?.kind === 'range' &&
          report.period.end < latestReportEnd &&
          report.accountCurrency === latestReport.accountCurrency)
      : undefined;
    const previousAccountValue = previousReport
      ? getStatistic(previousReport, 'Стоимость счета', 'Баланс')
      : undefined;
    const previousAccountValueNumber = previousAccountValue
      ? parseStatisticNumber(previousAccountValue.value)
      : null;
    const positionAnalysis = getPositionAnalysis(positions, latestReport.accountCurrency, accountValueNumber, online);
    const accountMetrics: Metric[] = [];
    const resultMetrics: Metric[] = [];
    const positionMetrics: Metric[] = [];

    if (accountValue) accountMetrics.push({ label: accountValue.label, value: formatStatisticValue(accountValue.value, latestReport.accountCurrency, accountValue.label) });
    for (const label of ['Баланс', 'Свободные средства', 'Обеспечение']) {
      const statistic = getStatistic(latestReport, label);
      if (statistic && statistic !== accountValue) accountMetrics.push({ label: statistic.label, value: formatStatisticValue(statistic.value, latestReport.accountCurrency, statistic.label) });
    }
    if (accountValueNumber !== null && freeFundsNumber !== null && accountValueNumber !== 0) accountMetrics.push({ id: 'freeFunds', label: 'Свободные средства', value: formatShare((freeFundsNumber / accountValueNumber) * 100), raw: freeFundsNumber / accountValueNumber });
    if (collateralNumber !== null && accountValueNumber !== null && accountValueNumber > 0) accountMetrics.push({ id: 'collateral', label: 'Обеспечение', value: formatShare((collateralNumber / accountValueNumber) * 100), raw: collateralNumber / accountValueNumber });

    for (const label of ['Прибыль / убыток', 'Дивиденды', 'Пополнения', 'Выводы', 'Комиссии', 'Свопы']) {
      const statistic = getStatistic(latestReport, label);
      if (statistic) resultMetrics.push({ label: statistic.label, value: formatStatisticValue(statistic.value, latestReport.accountCurrency, statistic.label) });
    }
    if (accountValueNumber !== null && previousAccountValueNumber !== null && previousAccountValueNumber !== 0) {
      const change = accountValueNumber - previousAccountValueNumber;
      resultMetrics.push({
        label: 'Изменение счёта',
        value: `${change > 0 ? '+' : ''}${formatMoney(change, latestReport.accountCurrency)} · ${formatPercent((change / previousAccountValueNumber) * 100)}`,
      });
    }

    if (positions.length) {
      positionMetrics.push({ label: 'Позиции', value: formatNumber(positions.length) });
      if (positionAnalysis.assetClassCount) positionMetrics.push({ label: 'Классы', value: formatNumber(positionAnalysis.assetClassCount) });
      if (positionAnalysis.total !== null) {
        positionMetrics.push({ label: 'Стоимость бумаг', value: formatMoney(positionAnalysis.total, positionAnalysis.currency) });
        if (positionAnalysis.total > 0 && accountValueNumber !== null && accountValueNumber > 0 && positionAnalysis.currency === latestReport.accountCurrency) {
          positionMetrics.push({ label: 'Доля бумаг в счёте', value: formatShare((positionAnalysis.total / accountValueNumber) * 100) });
        }
      } else if (positionAnalysis.valuedCount > 0) {
        positionMetrics.push({ label: 'Стоимость бумаг', value: '— (разные валюты)' });
      }
      if (positionAnalysis.largest && positionAnalysis.weightTotal) {
        positionMetrics.push({
          label: `Макс. ${positionAnalysis.largest.position.symbol} (${positionAnalysis.weightBasis})`,
          value: `${formatMoney(positionAnalysis.largest.amount, positionAnalysis.currency)} · ${formatShare((positionAnalysis.largest.amount / positionAnalysis.weightTotal) * 100)}`,
        });
      }
      if (positionAnalysis.unvaluedCount) positionMetrics.push({ label: 'Без оценки', value: formatNumber(positionAnalysis.unvaluedCount) });
    }

    const displayedLabels = new Set([...accountMetrics, ...resultMetrics].map((metric) => metric.label));
    const additionalMetrics = (latestReport.statistics ?? [])
      .filter((statistic) =>
        !displayedLabels.has(statistic.label) &&
        statistic.label !== 'Общий доход' &&
        !/^(?:unrealized|realized)\s+p.?l(?:\s*\(%\))?$|^(?:win rate|profit factor|payoff ratio|expectancy)$/i.test(statistic.label))
      .map((statistic) => ({ label: statistic.label, value: formatStatisticValue(statistic.value, latestReport.accountCurrency, statistic.label) }));

    const fee = getStatisticMatching(latestReport, /комисси|commission|^fees?$/i);
    const tax = getStatisticMatching(latestReport, /налог|^tax(?:es)?$/i);
    const feeAmount = fee ? parseStatisticNumber(fee.value) : null;
    const taxAmount = tax ? parseStatisticNumber(tax.value) : null;
    const totalCosts = feeAmount === null && taxAmount === null ? null : Math.abs(feeAmount ?? 0) + Math.abs(taxAmount ?? 0);
    const feeTaxDrag = totalCosts === null
      ? '— (нет данных о комиссиях и налогах)'
      : `${formatMoney(totalCosts, latestReport.accountCurrency)}${accountValueNumber !== null && accountValueNumber > 0 ? ` · ${formatShare((totalCosts / accountValueNumber) * 100)} от стоимости счёта` : ''}`;
    const periodDays =
      latestReport.period?.kind === 'range'
        ? Math.round((Date.parse(latestReport.period.end) - Date.parse(latestReport.period.start)) / DAY_MS) + 1
        : null;
    const annualFactor = periodDays !== null && periodDays > 0 ? 365 / periodDays : null;
    const swaps = getStatisticMatching(latestReport, /своп|swap|rollover/i);
    const swapAmount = swaps ? parseStatisticNumber(swaps.value) : null;
    // Затраты, на которые инвестор влияет: комиссии и свопы (налоги не входят), в % от стоимости счёта в год.
    const controllableCosts =
      feeAmount === null && swapAmount === null
        ? null
        : Math.abs(feeAmount ?? 0) + Math.max(0, -(swapAmount ?? 0));
    const costDrag =
      controllableCosts !== null && annualFactor !== null && accountValueNumber !== null && accountValueNumber > 0
        ? (controllableCosts / accountValueNumber) * annualFactor
        : null;
    const tradedValue = getStatistic(latestReport, 'Объем сделок');
    const tradedAmount = tradedValue ? parseStatisticNumber(tradedValue.value) : null;
    // Приближение: делим на стоимость счёта на конец периода, а не на среднюю.
    const turnover =
      tradedAmount !== null && annualFactor !== null && accountValueNumber !== null && accountValueNumber > 0
        ? (Math.abs(tradedAmount) / accountValueNumber) * annualFactor
        : null;
    const turnoverRate = tradedValue
      ? turnover === null
        ? `${formatStatisticValue(tradedValue.value, latestReport.accountCurrency, tradedValue.label)} · — (нет стоимости счёта или периода)`
        : `${formatShare(turnover * 100)}/год · к конечной стоимости счёта`
      : '— (нет данных об обороте сделок)';
    const dryMetrics: Metric[] = [
      getSourceMetric(latestReport, 'Unrealized PnL', /^(?!.*(?:%|процент)).*(?:unrealized|unrealised|нереализован|открыт.*(?:p.?l|прибыл))/i, latestReport.accountCurrency),
      getSourceMetric(latestReport, 'Unrealized PnL (%)', /(?:(?:unrealized|unrealised|нереализован|открыт.*(?:p.?l|прибыл)).*(?:%|процент)|(?:%|процент).*(?:unrealized|unrealised|нереализован))/i, undefined, true),
      getSourceMetric(latestReport, 'Realized PnL', /^(?!.*(?:%|процент))(?:.*[^a-zа-яё])?(?:realized|realised|реализован|закрыт.*(?:p.?l|прибыл))/i, latestReport.accountCurrency),
      getSourceMetric(latestReport, 'Realized PnL (%)', /(?:(?:^|[^a-zа-яё])(?:realized|realised|реализован|закрыт.*(?:p.?l|прибыл)).*(?:%|процент)|(?:%|процент).*(?:^|[^a-zа-яё])(?:realized|realised|реализован))/i, undefined, true),
      getSourceMetric(latestReport, 'Общий доход', /общ.*доход|total income/i, latestReport.accountCurrency),
      { label: 'Contribution to Return', value: '— (нужны доходности позиций за период)' },
      getSourceMetric(latestReport, 'Yield on Cost', /yield on cost|доходность.*(?:цен|стоимост).*покуп|дивидендн.*цен.*приобрет/i, undefined, true),
      getSourceMetric(latestReport, 'Текущая дивидендная доходность', /current.*(?:dividend )?yield|текущ.*дивидендн.*доходност/i, undefined, true),
      getSourceMetric(latestReport, 'Win Rate', /^win rate$/i, undefined, true),
      getSourceMetric(latestReport, 'Profit Factor', /^profit factor$/i),
      getSourceMetric(latestReport, 'Payoff Ratio', /^payoff ratio$/i),
      getSourceMetric(latestReport, 'Expectancy', /^expectancy$/i, latestReport.accountCurrency),
      { id: 'turnoverRate', label: 'Turnover Rate', value: turnoverRate, raw: turnover ?? undefined },
      { label: 'Fee / Tax Drag', value: feeTaxDrag },
      {
        id: 'costDrag',
        label: 'Затраты (комиссии + свопы), в год',
        value: costDrag === null ? '— (нет комиссий, свопов или периода)' : `${formatShare(costDrag * 100)} от стоимости счёта`,
        raw: costDrag ?? undefined,
        samples: periodDays ?? undefined,
      },
      getSourceMetric(latestReport, 'Средневзвешенный P/E', /(?:средневзвеш|weighted).*(?:p\s*\/?\s*e|price.?earnings)/i),
      getSourceMetric(latestReport, 'Средневзвешенный P/S', /(?:средневзвеш|weighted).*(?:p\s*\/?\s*s|price.?sales)/i),
      getSourceMetric(latestReport, 'Средневзвешенный P/B', /(?:средневзвеш|weighted).*(?:p\s*\/?\s*b|price.?book)/i),
      getSourceMetric(latestReport, 'Средневзвешенный EV/EBITDA', /(?:средневзвеш|weighted).*ev\s*\/?\s*ebitda/i),
      getSourceMetric(latestReport, 'Средневзвешенный ROE', /(?:средневзвеш|weighted).*roe/i, undefined, true),
      getSourceMetric(latestReport, 'Средневзвешенный Debt/Equity', /(?:средневзвеш|weighted).*(?:debt\s*\/?\s*equity|долг.*капитал)/i),
    ];

    metricGroups.push(accountMetrics, resultMetrics, positionMetrics, positionAnalysis.classMetrics, positionAnalysis.concentrationMetrics, positionAnalysis.exposureMetrics, additionalMetrics, dryMetrics);
  }

  const metrics = [
    ...metricGroups.flatMap((group) => group),
    ...(latestReport
      ? getDynamicMetrics(sortedReports, latestReport.accountCurrency, benchmarkState.data?.riskFreeRates)
      : []),
    ...(latestReport
      ? getBenchmarkMetrics(sortedReports, latestReport.accountCurrency, benchmarkState.data, benchmarkState.loading, benchmarkState.error, benchmarkState.stale)
      : []),
  ];
  const availableMetrics = withTradeValues(metrics).filter((metric) => isMetricValueAvailable(metric.value));
  const split = splitPrimaryMetrics(availableMetrics);
  const assessments = assessPortfolio(availableMetrics);
  return {
    primaryMetrics: split.primaryMetrics,
    otherMetrics: split.otherMetrics,
    availableMetricCount: availableMetrics.length,
    assessments,
    assessmentSummary: summarizeAssessments(assessments),
  };
}
