import type { MetricId } from '../i18n/metric-localization';
import type { Metric } from './portfolio-metrics';

// Слой оценок: превращает числовые значения метрик (`Metric.raw`) в вердикт «хорошо / норма / плохо».
// Тексты не формируются здесь: UI берёт шаблон `assessment.rules.<rule><Verdict>` и подставляет params.
// Пороги — эвристики для долгосрочного инвестора, а не стандарт; все собраны в ASSESSMENT_THRESHOLDS.

export type Verdict = 'good' | 'neutral' | 'bad';
export type AssessmentGroup = 'result' | 'risk' | 'diversification' | 'costs' | 'behavior';
export type AssessmentRuleId =
  | 'excessVsMarket'
  | 'excessVsMarketTotal'
  | 'excessVsCash'
  | 'timingGap'
  | 'drawdownVsMarket'
  | 'drawdownAbsolute'
  | 'captureAsymmetry'
  | 'sharpe'
  | 'marginUsage'
  | 'singleStock'
  | 'effectivePositions'
  | 'cashShare'
  | 'sectorConcentration'
  | 'regionConcentration'
  | 'conversionExposure'
  | 'costDrag'
  | 'turnover'
  | 'tradeEdge'
  | 'profitConcentration'
  | 'holdingTime';

export type Assessment = {
  rule: AssessmentRuleId;
  group: AssessmentGroup;
  metricId: MetricId;
  verdict: Verdict;
  /** low: мало точек или значение приблизительное; такие оценки не окрашивают группу. */
  confidence: 'high' | 'low';
  /** Значения для шаблона текста; проценты уже умножены на 100. */
  params: Record<string, number | string>;
  /** Насколько значение ушло за порог (для сортировки проблем и сильных сторон). */
  severity: number;
};

export const ASSESSMENT_GROUPS: AssessmentGroup[] = [
  'result',
  'risk',
  'diversification',
  'costs',
  'behavior',
];

export const ASSESSMENT_THRESHOLDS = {
  // SP500 во FRED — ценовой индекс без дивидендов (≈1,5% в год), поэтому зона «наравне» до +1,5 п.п.
  excessVsMarket: { good: 0.015, bad: 0 },
  // Если во всех периодах бенчмарк включает дивиденды — симметричная зона «наравне» ±0,5 п.п.
  excessVsMarketTotal: { good: 0.005, bad: -0.005 },
  // Премия за риск над 3-месячными T-bills, в год.
  excessVsCash: { good: 0.02, bad: 0 },
  // MWR − TWR, в год: отрицательный разрыв — пополнения пришлись перед слабыми периодами.
  timingGap: { good: 0.01, bad: -0.02 },
  // Отношение просадки портфеля к просадке S&P 500 за те же даты.
  drawdownVsMarket: { good: 1, bad: 1.3 },
  drawdownAbsolute: { good: -0.15, bad: -0.35 },
  sharpe: { good: 0.6, bad: 0 },
  marginUsage: { good: 0.25, bad: 0.5 },
  // Доля крупнейшей отдельной акции (ETF не считаются); ориентир — правило UCITS 5/10/40.
  singleStock: { good: 0.1, bad: 0.2 },
  effectivePositions: { good: 10, bad: 5 },
  // Если больше половины бумаг — ETF, число позиций не говорит о диверсификации.
  effectivePositionsMaxEtfShare: 0.5,
  cashShare: { good: 0.1, bad: 0.25 },
  // Доля крупнейшего сектора в стоимости бумаг (широкие ETF по секторам не раскладываются).
  sectorConcentration: { good: 0.3, bad: 0.45 },
  // Доля крупнейшего недиверсифицированного региона (одна страна или регион).
  regionConcentration: { good: 0.7, bad: 0.9 },
  // Доля бумаг в валюте, отличной от валюты счёта: при сделках XTB конвертирует валюту за комиссию.
  conversionExposure: 0.2,
  // Ниже этой доли классифицированных бумаг оценка экспозиции считается неуверенной.
  minExposureCoverage: 0.8,
  costDrag: { good: 0.003, bad: 0.01 },
  turnover: { good: 0.5, bad: 2 },
  tradeEdge: { good: 1.5, bad: 1 },
  // Отношение среднего срока убыточных сделок к прибыльным.
  holdingTime: { good: 1, bad: 1.5 },
  // Минимум наблюдений для высокой уверенности.
  minReturnPeriods: 4,
  minRiskPeriods: 8,
  minTrades: 20,
} as const;

type Range = { good: number; bad: number };

function classify(value: number, range: Range): { verdict: Verdict; severity: number } {
  const higherIsBetter = range.good > range.bad;
  const scale = Math.abs(range.good - range.bad) || 1;
  if (higherIsBetter ? value >= range.good : value <= range.good) {
    return { verdict: 'good', severity: Math.abs(value - range.good) / scale };
  }
  if (higherIsBetter ? value < range.bad : value > range.bad) {
    return { verdict: 'bad', severity: Math.abs(value - range.bad) / scale };
  }
  return { verdict: 'neutral', severity: 0 };
}

function percent(value: number) {
  return Math.round(value * 1000) / 10;
}

function round(value: number, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function confidence(samples: number | undefined, minimum: number): 'high' | 'low' {
  return samples !== undefined && samples >= minimum ? 'high' : 'low';
}

function findRaw(metrics: Metric[], id: MetricId) {
  return metrics.find(
    (metric) => metric.id === id && typeof metric.raw === 'number' && Number.isFinite(metric.raw)
  );
}

export function assessPortfolio(metrics: Metric[]): Assessment[] {
  const t = ASSESSMENT_THRESHOLDS;
  const result: Assessment[] = [];
  const add = (
    rule: AssessmentRuleId,
    group: AssessmentGroup,
    metricId: MetricId,
    value: number,
    range: Range,
    params: Assessment['params'],
    level: 'high' | 'low'
  ) => {
    const { verdict, severity } = classify(value, range);
    result.push({ rule, group, metricId, verdict, confidence: level, params, severity });
  };

  // Результат
  const excessMarket = findRaw(metrics, 'alpha');
  if (excessMarket) {
    const value = excessMarket.raw!;
    const totalReturn = excessMarket.reference === 1;
    add(totalReturn ? 'excessVsMarketTotal' : 'excessVsMarket', 'result', 'alpha', value,
      totalReturn ? t.excessVsMarketTotal : t.excessVsMarket,
      { value: percent(value), abs: percent(Math.abs(value)) },
      confidence(excessMarket.samples, t.minReturnPeriods));
  }
  const excessCash = findRaw(metrics, 'excessOverRiskFree');
  if (excessCash) {
    const value = excessCash.raw!;
    add('excessVsCash', 'result', 'excessOverRiskFree', value, t.excessVsCash,
      { value: percent(value), abs: percent(Math.abs(value)) },
      confidence(excessCash.samples, t.minReturnPeriods));
  }
  const mwr = findRaw(metrics, 'mwrXirr');
  if (mwr && typeof mwr.reference === 'number' && Number.isFinite(mwr.reference)) {
    const gap = mwr.raw! - mwr.reference;
    add('timingGap', 'result', 'mwrXirr', gap, t.timingGap,
      { value: percent(gap), abs: percent(Math.abs(gap)) },
      confidence(mwr.samples, t.minReturnPeriods));
  }

  // Риск
  const drawdown = findRaw(metrics, 'maxDrawdown');
  const marketDrawdown = findRaw(metrics, 'benchmarkMaxDrawdown');
  if (drawdown) {
    const level = confidence(drawdown.samples, t.minReturnPeriods);
    if (
      marketDrawdown &&
      marketDrawdown.raw! < 0 &&
      marketDrawdown.samples === drawdown.samples
    ) {
      add('drawdownVsMarket', 'risk', 'maxDrawdown', drawdown.raw! / marketDrawdown.raw!,
        t.drawdownVsMarket,
        { value: percent(drawdown.raw!), reference: percent(marketDrawdown.raw!) }, level);
    } else {
      add('drawdownAbsolute', 'risk', 'maxDrawdown', drawdown.raw!, t.drawdownAbsolute,
        { value: percent(drawdown.raw!) }, level);
    }
  }
  const capture = findRaw(metrics, 'upsideDownsideCapture');
  if (capture && typeof capture.reference === 'number' && Number.isFinite(capture.reference)) {
    const up = capture.raw!;
    const down = capture.reference;
    const verdict: Verdict = up > down ? 'good' : down > 1 && up < 1 ? 'bad' : 'neutral';
    result.push({
      rule: 'captureAsymmetry',
      group: 'risk',
      metricId: 'upsideDownsideCapture',
      verdict,
      confidence: confidence(capture.samples, t.minRiskPeriods),
      params: { up: percent(up), down: percent(down) },
      severity: Math.abs(up - down),
    });
  }
  const sharpe = findRaw(metrics, 'sharpe');
  if (sharpe) {
    add('sharpe', 'risk', 'sharpe', sharpe.raw!, t.sharpe, { value: round(sharpe.raw!) },
      confidence(sharpe.samples, t.minRiskPeriods));
  }
  const margin = findRaw(metrics, 'collateral');
  if (margin && margin.raw! > 0) {
    add('marginUsage', 'risk', 'collateral', margin.raw!, t.marginUsage,
      { value: percent(margin.raw!) }, 'high');
  }

  // Диверсификация
  const stock = findRaw(metrics, 'largestStock');
  if (stock) {
    add('singleStock', 'diversification', 'largestStock', stock.raw!, t.singleStock,
      { value: percent(stock.raw!), symbol: stock.note ?? '' }, 'high');
  }
  const effective = findRaw(metrics, 'effectivePositions');
  if (
    effective &&
    (effective.reference ?? 0) < t.effectivePositionsMaxEtfShare
  ) {
    add('effectivePositions', 'diversification', 'effectivePositions', effective.raw!,
      t.effectivePositions, { value: round(effective.raw!, 1) }, 'high');
  }
  const cash = findRaw(metrics, 'freeFunds');
  if (cash) {
    // Один снимок: неизвестно, как долго деньги лежат без дела.
    add('cashShare', 'diversification', 'freeFunds', cash.raw!, t.cashShare,
      { value: percent(cash.raw!) }, 'low');
  }

  const exposureConfidence = (coverage: number | undefined): 'high' | 'low' =>
    (coverage ?? 0) >= t.minExposureCoverage ? 'high' : 'low';
  const sector = findRaw(metrics, 'sectorExposure');
  if (sector && sector.note) {
    add('sectorConcentration', 'diversification', 'sectorExposure', sector.raw!, t.sectorConcentration,
      { value: percent(sector.raw!), sector: sector.note }, exposureConfidence(sector.reference));
  }
  const region = findRaw(metrics, 'countryExposure');
  if (region && region.note) {
    add('regionConcentration', 'diversification', 'countryExposure', region.raw!, t.regionConcentration,
      { value: percent(region.raw!), region: region.note }, exposureConfidence(region.reference));
  }

  // Затраты
  const currency = findRaw(metrics, 'currencyExposure');
  if (currency) {
    // Не «плохо»: валютная бумага — осознанный выбор, но каждая сделка стоит конвертации.
    const verdict: Verdict = currency.raw! <= t.conversionExposure ? 'good' : 'neutral';
    result.push({
      rule: 'conversionExposure',
      group: 'costs',
      metricId: 'currencyExposure',
      verdict,
      confidence: exposureConfidence(currency.reference),
      params: { value: percent(currency.raw!) },
      severity: 0,
    });
  }
  const costs = findRaw(metrics, 'costDrag');
  if (costs) {
    add('costDrag', 'costs', 'costDrag', costs.raw!, t.costDrag,
      { value: round(costs.raw! * 100) }, confidence(costs.samples, 60));
  }
  const turnover = findRaw(metrics, 'turnoverRate');
  if (turnover) {
    // Знаменатель — стоимость счёта на конец периода, а не средняя: оценка приблизительная.
    add('turnover', 'costs', 'turnoverRate', turnover.raw!, t.turnover,
      { value: Math.round(turnover.raw! * 100) }, 'low');
  }

  // Поведение
  const edge = findRaw(metrics, 'profitFactor');
  if (edge) {
    add('tradeEdge', 'behavior', 'profitFactor', edge.raw!, t.tradeEdge,
      { value: round(edge.raw!) }, confidence(edge.samples, t.minTrades));
  }
  const withoutBest = findRaw(metrics, 'resultWithoutBestTrade');
  if (withoutBest && (withoutBest.reference ?? 0) > 0) {
    const verdict: Verdict = withoutBest.raw! >= 0 ? 'good' : 'bad';
    result.push({
      rule: 'profitConcentration',
      group: 'behavior',
      metricId: 'resultWithoutBestTrade',
      verdict,
      confidence: confidence(withoutBest.samples, 5),
      params: { value: withoutBest.note ?? String(withoutBest.raw) },
      severity: verdict === 'bad' ? 1 : 0.5,
    });
  }
  const losersHold = findRaw(metrics, 'avgHoldingLosers');
  const winnersHold = findRaw(metrics, 'avgHoldingWinners');
  if (losersHold && winnersHold && winnersHold.raw! > 0) {
    add('holdingTime', 'behavior', 'avgHoldingLosers', losersHold.raw! / winnersHold.raw!,
      t.holdingTime,
      { losers: round(losersHold.raw!, 1), winners: round(winnersHold.raw!, 1) },
      confidence(losersHold.samples, t.minTrades));
  }

  return result;
}

export type GroupSummary = {
  group: AssessmentGroup;
  verdict: Verdict;
  confidence: 'high' | 'low';
};

export function summarizeAssessments(assessments: Assessment[]) {
  const groups: GroupSummary[] = [];
  for (const group of ASSESSMENT_GROUPS) {
    const items = assessments.filter((item) => item.group === group);
    if (items.length === 0) continue;
    const confident = items.filter((item) => item.confidence === 'high');
    const basis = confident.length > 0 ? confident : items;
    // Итог группы — худший вердикт, а не среднее: одна серьёзная проблема не должна теряться.
    const verdict: Verdict = basis.some((item) => item.verdict === 'bad')
      ? 'bad'
      : basis.every((item) => item.verdict === 'good')
        ? 'good'
        : 'neutral';
    groups.push({ group, verdict, confidence: confident.length > 0 ? 'high' : 'low' });
  }

  const ordered = (verdict: Verdict) =>
    assessments
      .filter((item) => item.verdict === verdict)
      .sort((first, second) =>
        first.confidence !== second.confidence
          ? first.confidence === 'high' ? -1 : 1
          : second.severity - first.severity
      );

  return {
    groups,
    problems: ordered('bad').slice(0, 3),
    strengths: ordered('good').slice(0, 3),
  };
}
