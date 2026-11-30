import { useEffect, useMemo, useState } from 'react';

import { PortfolioDashboard } from '@/components/portfolio-dashboard';
import { useBenchmarkData } from '@/hooks/use-benchmark-data';
import { useOnlineLookup } from '@/hooks/use-online-lookup';
import { useSessionReports } from '@/hooks/use-session-reports';
import { hasBenchmarkHistory, type Metric } from '@/utils/portfolio-metrics';
import { buildPortfolioScreenData } from '@/utils/portfolio-screen';
import { isInReference } from '@/utils/instrument-reference';
import { getLookupKey } from '@/utils/online-instrument-lookup';
import { formatReportPeriod } from '@/i18n/formatters';
import { useLocalization } from '@/i18n/provider';

export default function HomeScreen() {
  const [selectedMetric, setSelectedMetric] = useState<Metric | null>(null);
  const { reports } = useSessionReports();
  const { locale } = useLocalization();

  const sortedReports = useMemo(
    () =>
      reports
        .slice()
        .sort((first, second) => {
          const firstEnd = first.period?.kind === 'range' ? first.period.end : '';
          const secondEnd = second.period?.kind === 'range' ? second.period.end : '';
          return secondEnd.localeCompare(firstEnd);
        }),
    [reports]
  );

  const latestReport = sortedReports[0];
  const benchmarkState = useBenchmarkData(
    Boolean(
      latestReport &&
        latestReport.accountCurrency === 'USD' &&
        hasBenchmarkHistory(sortedReports, latestReport.accountCurrency)
    )
  );

  // Онлайн-уточнение (уровень 3) — только если пользователь включил его в настройках.
  const onlineLookup = useOnlineLookup();
  const { enabled: onlineEnabled, lookup: lookupOnline } = onlineLookup;
  const unknownKeys = useMemo(
    () =>
      (latestReport?.positions ?? [])
        .filter((position) => !isInReference(position))
        .map(getLookupKey),
    [latestReport]
  );
  useEffect(() => {
    if (onlineEnabled && unknownKeys.length > 0) lookupOnline(unknownKeys);
  }, [onlineEnabled, unknownKeys, lookupOnline]);

  const dashboard = buildPortfolioScreenData(
    sortedReports,
    latestReport,
    benchmarkState,
    onlineEnabled ? onlineLookup.instruments : undefined
  );

  return (
    <PortfolioDashboard
      latestReport={latestReport}
      periodLabel={formatReportPeriod(latestReport?.period ?? null, locale)}
      primaryMetrics={dashboard.primaryMetrics}
      otherMetrics={dashboard.otherMetrics}
      availableMetricCount={dashboard.availableMetricCount}
      assessments={dashboard.assessments}
      assessmentSummary={dashboard.assessmentSummary}
      selectedMetric={selectedMetric}
      onSelectMetric={setSelectedMetric}
      onCloseMetric={() => setSelectedMetric(null)}
    />
  );
}
