import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { Empty, ErrorBanner, Loading, PageBand, Panel } from '../../components/ui';
import { ReportList, type MyReport } from './PortalHome';
import { useAppConfig } from '../../lib/config';

export function PortalReports() {
  const q = useQuery({ queryKey: ['me', 'reports'], queryFn: () => api<{ items: MyReport[] }>('/v1/me/reports') });
  const config = useAppConfig();
  return (
    <div className="stack">
      <PageBand title="Reports" sub="Approved costing and pricing reports for your business." />
      <Panel flush>
        {q.error ? (
          <div className="panel-body"><ErrorBanner error={q.error} /></div>
        ) : !q.data ? (
          <div className="panel-body"><Loading /></div>
        ) : q.data.items.length === 0 ? (
          <Empty title="No reports yet">
            Reports appear here once your consultant has checked and released them.{config.data?.emailEnabled ? ' You will also get an email.' : ''}
          </Empty>
        ) : (
          <ReportList items={q.data.items} />
        )}
      </Panel>
    </div>
  );
}
