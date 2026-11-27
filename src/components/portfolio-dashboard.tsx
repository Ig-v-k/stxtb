import { Image, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import { SettingsButton } from '@/components/settings-button';
import { formatNumber, interpolate } from '@/i18n/formatters';
import { useLocalization, type Locale } from '@/i18n/provider';
import type { LocalizationMessages } from '@/i18n/translations';
import {
  getLocalizedMetricDescription,
  localizeMetricLabel,
  normalizeMetricId,
} from '@/i18n/metric-localization';
import type { ImportedReport } from '@/utils/imported-files';
import type { Assessment, GroupSummary, Verdict } from '@/utils/portfolio-assessment';
import type { Metric } from '@/utils/portfolio-metrics';
import { parseStatisticNumber } from '@/utils/statement-stats';
import { ThemedText } from './themed-text';
import { ThemedView } from './themed-view';

type Props = {
  latestReport: ImportedReport | undefined;
  periodLabel: string;
  primaryMetrics: Metric[];
  otherMetrics: Metric[];
  availableMetricCount: number;
  assessments: Assessment[];
  assessmentSummary: { groups: GroupSummary[]; problems: Assessment[]; strengths: Assessment[] };
  selectedMetric: Metric | null;
  onSelectMetric: (metric: Metric) => void;
  onCloseMetric: () => void;
};

export function PortfolioDashboard({
  latestReport,
  periodLabel,
  primaryMetrics,
  otherMetrics,
  availableMetricCount,
  assessments,
  assessmentSummary,
  selectedMetric,
  onSelectMetric,
  onCloseMetric,
}: Props) {
  const metrics = [...primaryMetrics, ...otherMetrics];
  const { locale, messages } = useLocalization();

  return (
    <ThemedView style={styles.screen}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}>
          <View style={styles.header}>
            <View style={styles.brandLine}>
              <View style={styles.brandGroup}>
                <Image
                  source={require('@/assets/images/icon.png')}
                  style={styles.logo}
                  accessibilityLabel={messages.common.logo}
                />
                <ThemedText type="smallBold" themeColor="textSecondary">
                  {messages.portfolio.brand}
                </ThemedText>
              </View>
              <SettingsButton />
            </View>
            <ThemedText type="title" style={styles.title}>{messages.portfolio.title}</ThemedText>
            {latestReport && (
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                {periodLabel} · {latestReport.name}
              </ThemedText>
            )}
          </View>

          {!latestReport ? (
            <View style={styles.emptyState}>
              <ThemedText type="subtitle" style={styles.emptyTitle}>
                {messages.portfolio.emptyTitle}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {messages.portfolio.emptyDescription}
              </ThemedText>
            </View>
          ) : (
            <View style={styles.dashboard}>
              <AssessmentSection summary={assessmentSummary} />
              {primaryMetrics.length > 0 && (
                <MetricSection
                  title={messages.portfolio.mainSection}
                  metrics={primaryMetrics}
                  locale={locale}
                  onSelect={onSelectMetric}
                />
              )}
              {otherMetrics.length > 0 && (
                <View style={styles.section}>
                  <ThemedText type="smallBold" themeColor="textSecondary" style={styles.sectionTitle}>
                    {messages.portfolio.detailsSection}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {interpolate(messages.portfolio.availableMetrics, {
                      count: formatNumber(availableMetricCount, locale),
                    })}
                  </ThemedText>
                  <MetricList metrics={otherMetrics} locale={locale} onSelect={onSelectMetric} />
                </View>
              )}
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
      <MetricDialog
        metric={selectedMetric}
        metrics={metrics}
        assessments={assessments}
        onClose={onCloseMetric}
      />
    </ThemedView>
  );
}

const VERDICT_TONES: Record<Verdict, keyof typeof ASSESSMENT_COLORS> = {
  good: 'positive',
  neutral: 'caution',
  bad: 'negative',
};

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function getAssessmentText(assessment: Assessment, locale: Locale, messages: LocalizationMessages) {
  const key = `${assessment.rule}${capitalize(assessment.verdict)}` as keyof LocalizationMessages['assessment']['rules'];
  const values = Object.fromEntries(
    Object.entries(assessment.params).map(([name, value]) => [
      name,
      typeof value === 'number'
        ? formatNumber(value, locale)
        : name === 'sector'
          ? (messages.reference.sectors as Record<string, string>)[value] ?? value
          : name === 'region'
            ? (messages.reference.regions as Record<string, string>)[value] ?? value
            : value,
    ])
  );
  const text = interpolate(messages.assessment.rules[key], values);
  return assessment.confidence === 'low' ? `${text} (${messages.assessment.lowConfidence})` : text;
}

function AssessmentSection({ summary }: { summary: Props['assessmentSummary'] }) {
  const { locale, messages } = useLocalization();

  return (
    <View style={styles.section}>
      <ThemedText type="smallBold" themeColor="textSecondary" style={styles.sectionTitle}>
        {messages.assessment.title}
      </ThemedText>
      {summary.groups.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">{messages.assessment.empty}</ThemedText>
      ) : (
        <>
          <View style={styles.metricList}>
            {summary.groups.map((group) => (
              <View key={group.group} style={styles.metricRow}>
                <ThemedText type="small" style={styles.metricLabel}>
                  {messages.assessment.groups[group.group]}
                </ThemedText>
                <ThemedText
                  type="smallBold"
                  style={[styles.metricValue, { color: ASSESSMENT_COLORS[VERDICT_TONES[group.verdict]] }]}>
                  {messages.assessment.verdicts[group.verdict]}
                  {group.confidence === 'low' ? ` (${messages.assessment.lowConfidence})` : ''}
                </ThemedText>
              </View>
            ))}
          </View>
          {[
            { title: messages.assessment.problems, items: summary.problems, tone: 'negative' as const },
            { title: messages.assessment.strengths, items: summary.strengths, tone: 'positive' as const },
          ]
            .filter((list) => list.items.length > 0)
            .map((list) => (
              <View key={list.title} style={styles.assessment}>
                <ThemedText type="smallBold" style={{ color: ASSESSMENT_COLORS[list.tone] }}>
                  {list.title}
                </ThemedText>
                {list.items.map((item) => (
                  <ThemedText key={`${item.rule}-${item.metricId}`} type="small">
                    · {getAssessmentText(item, locale, messages)}
                  </ThemedText>
                ))}
              </View>
            ))}
        </>
      )}
      <ThemedText type="small" themeColor="textSecondary">{messages.assessment.disclaimer}</ThemedText>
    </View>
  );
}

function MetricSection({
  title,
  metrics,
  locale,
  onSelect,
}: {
  title: string;
  metrics: Metric[];
  locale: Locale;
  onSelect: (metric: Metric) => void;
}) {
  return (
    <View style={styles.section}>
      <ThemedText type="smallBold" themeColor="textSecondary" style={styles.sectionTitle}>{title}</ThemedText>
      <MetricList metrics={metrics} locale={locale} onSelect={onSelect} />
    </View>
  );
}

function MetricList({
  metrics,
  locale,
  onSelect,
}: {
  metrics: Metric[];
  locale: Locale;
  onSelect: (metric: Metric) => void;
}) {
  const { messages } = useLocalization();

  return (
    <View style={styles.metricList}>
      {metrics.map((metric, index) => (
        <Pressable
          key={`${metric.label}-${index}`}
          accessibilityRole="button"
          accessibilityLabel={`${localizeMetricLabel(metric.id ?? normalizeMetricId(metric.label), locale, metric.label, metric.note)}, ${metric.value}`}
          accessibilityHint={messages.portfolio.openMetricHint}
          onPress={() => onSelect(metric)}
          style={({ pressed }) => [styles.metricRow, pressed && styles.metricPressed]}>
          <ThemedText type="small" style={styles.metricLabel}>
            {localizeMetricLabel(metric.id ?? normalizeMetricId(metric.label), locale, metric.label, metric.note)}
          </ThemedText>
          <ThemedText type="small" style={styles.metricValue}>{metric.value}</ThemedText>
        </Pressable>
      ))}
    </View>
  );
}

function MetricDialog({
  metric,
  metrics,
  assessments,
  onClose,
}: {
  metric: Metric | null;
  metrics: Metric[];
  assessments: Assessment[];
  onClose: () => void;
}) {
  const { locale, messages } = useLocalization();
  const tradeDetails = metric
    ? getTradeDetails(metric.label, metrics, locale, messages)
    : null;
  const metricId = metric ? metric.id ?? normalizeMetricId(metric.label) : null;
  // У доли кэша и маржи есть строка-сумма с тем же id; оценку показываем только у строки с числом.
  const metricAssessments =
    metric && (metric.raw !== undefined || !metrics.some((item) => item !== metric && item.id === metricId && item.raw !== undefined))
      ? assessments.filter((item) => item.metricId === metricId)
      : [];

  return (
    <Modal animationType="fade" transparent visible={metric !== null} onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <ThemedView type="backgroundElement" style={styles.metricDialog}>
          <ThemedText type="subtitle" style={styles.metricDialogTitle}>
            {metric ? localizeMetricLabel(metric.id ?? normalizeMetricId(metric.label), locale, metric.label, metric.note) : ''}
          </ThemedText>
          <ThemedText type="smallBold">{metric?.value}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {metric ? getLocalizedMetricDescription(metric.id ?? normalizeMetricId(metric.label), locale) : ''}
          </ThemedText>
          {metricAssessments.map((item) => (
            <View key={item.rule} style={styles.assessment}>
              <ThemedText
                type="smallBold"
                style={{ color: ASSESSMENT_COLORS[VERDICT_TONES[item.verdict]] }}>
                {messages.assessment.verdictLabel}: {messages.assessment.verdicts[item.verdict]}
              </ThemedText>
              <ThemedText type="small">{getAssessmentText(item, locale, messages)}</ThemedText>
            </View>
          ))}
          {tradeDetails && (
            <View style={styles.assessment}>
              <ThemedText
                type="smallBold"
                style={{ color: ASSESSMENT_COLORS[tradeDetails.tone] }}>
                {tradeDetails.label}
              </ThemedText>
              {tradeDetails.rows.map((row) => (
                <ThemedText key={row} type="small">{row}</ThemedText>
              ))}
            </View>
          )}
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.closeButton}>
            <ThemedText type="smallBold">{messages.common.close}</ThemedText>
          </Pressable>
        </ThemedView>
      </View>
    </Modal>
  );
}

function getTradeDetails(
  label: string,
  metrics: Metric[],
  locale: Locale,
  messages: LocalizationMessages
) {
  const tradeMetricIds = ['winRate', 'profitFactor', 'payoffRatio', 'expectancy'] as const;
  const labelId = normalizeMetricId(label);
  if (!tradeMetricIds.includes(labelId as typeof tradeMetricIds[number])) {
    return null;
  }

  const getMetric = (name: string) =>
    metrics.find((metric) => (metric.id ?? normalizeMetricId(metric.label)) === normalizeMetricId(name));
  const winRateMetric = getMetric('winRate');
  const payoffMetric = getMetric('payoffRatio');
  const expectancyMetric = getMetric('expectancy');
  const profitFactorMetric = getMetric('profitFactor');
  const tradeCountMetric = metrics.find((item) =>
    (item.id ?? normalizeMetricId(item.label)) === 'closedTrades'
  );
  const winRate = winRateMetric ? parseStatisticNumber(winRateMetric.value) : null;
  const payoff = payoffMetric ? parseStatisticNumber(payoffMetric.value) : null;
  const expectancy = expectancyMetric ? parseStatisticNumber(expectancyMetric.value) : null;
  const profitFactor = profitFactorMetric ? parseStatisticNumber(profitFactorMetric.value) : null;
  const rows: string[] = [];
  const signals: number[] = [];

  if (
    winRateMetric &&
    payoff !== null &&
    payoff >= 0 &&
    winRate !== null &&
    winRate >= 0 &&
    winRate <= 100
  ) {
    const breakEven = 100 / (1 + payoff);
    const margin = winRate - breakEven;
    rows.push(
      `${localizeMetricLabel('winRate', locale)} ${winRateMetric.value} · ${interpolate(messages.portfolio.breakeven, { value: formatNumber(breakEven, locale) })} · ${margin > 0 ? '+' : ''}${formatNumber(margin, locale)} ${messages.portfolio.percentagePoints}`
    );
    signals.push(Math.sign(margin));
  }
  if (expectancyMetric && expectancy !== null) {
    signals.push(Math.sign(expectancy));
  }
  if (profitFactor !== null) {
    signals.push(Math.sign(profitFactor - 1));
  } else if (profitFactorMetric?.value.startsWith('∞')) {
    signals.push(1);
  }

  const summary = [
    expectancy !== null
      ? `${localizeMetricLabel('expectancy', locale)} ${expectancyMetric?.value}`
      : '',
    profitFactorMetric
      ? `${localizeMetricLabel('profitFactor', locale)} ${profitFactorMetric.value}`
      : '',
    tradeCountMetric
      ? interpolate(messages.portfolio.trades, {
          count: tradeCountMetric.value,
        })
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  if (summary) {
    rows.push(summary);
  }
  if (rows.length === 0) {
    return null;
  }

  const hasPositive = signals.some((signal) => signal > 0);
  const hasNegative = signals.some((signal) => signal < 0);
  const isMixed = hasPositive && hasNegative;
  return {
    tone: isMixed ? 'caution' : hasPositive ? 'positive' : hasNegative ? 'negative' : 'caution',
    label: isMixed
      ? messages.portfolio.mixed
      : hasPositive
        ? messages.portfolio.positive
        : hasNegative
          ? messages.portfolio.negative
          : messages.portfolio.neutral,
    rows,
  } as const;
}

const ASSESSMENT_COLORS = {
  positive: '#16803C',
  negative: '#C62828',
  caution: '#A05A00',
};

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safeArea: { flex: 1 },
  scrollView: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: Spacing.one,
    paddingTop: Spacing.three,
    paddingBottom: BottomTabInset + Spacing.three,
    ...Platform.select({
      web: {
        paddingHorizontal: Spacing.four,
        paddingTop: Spacing.five,
      },
    }),
  },
  header: { gap: Spacing.two, marginBottom: Spacing.four },
  brandLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  logo: { width: 20, height: 20, borderRadius: Spacing.one },
  title: {
    fontSize: 32,
    lineHeight: 38,
    ...Platform.select({
      web: {
        fontSize: 40,
        lineHeight: 46,
      },
    }),
  },
  emptyState: { gap: Spacing.two, marginTop: Spacing.four },
  emptyTitle: { fontSize: 24, lineHeight: 30 },
  dashboard: { gap: Spacing.five },
  section: { gap: Spacing.one },
  sectionTitle: { letterSpacing: 1.2, marginBottom: Spacing.two },
  metricList: { gap: Spacing.one },
  metricRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  metricLabel: { flex: 1 },
  metricValue: { flex: 1, textAlign: 'right' },
  metricPressed: { opacity: 0.65 },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: Spacing.four,
    backgroundColor: '#00000066',
  },
  metricDialog: {
    alignSelf: 'center',
    width: '100%',
    maxWidth: 420,
    gap: Spacing.three,
    padding: Spacing.four,
    borderRadius: Spacing.four,
  },
  metricDialogTitle: { fontSize: 22, lineHeight: 28 },
  assessment: { gap: Spacing.one },
  closeButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: Spacing.one,
  },
});
