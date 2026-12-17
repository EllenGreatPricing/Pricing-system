import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { date, monthLabel } from '../../lib/format';
import { downloadCsv, reportToCsv, reportTypeLabel } from '../../lib/reports';
import { Button, ErrorBanner, Loading, PageBand } from '../../components/ui';
import { useDocumentTitle } from '../../lib/title';
import { ReportContent } from '../../components/ReportContent';

type ReleasedReport = {
  id: string;
  type: string;
  title: string;
  version_no: number;
  period: string | null;
  released_at: string;
  content: any;
  engine_version: string;
};

export function PortalReportView() {
  const { reportId } = useParams();
  const q = useQuery({ queryKey: ['me', 'report', reportId], queryFn: () => api<ReleasedReport>(`/v1/me/reports/${reportId}`) });
  useDocumentTitle(q.data?.title);
  // M12: each download is recorded before the file is made.
  const recordDownload = (format: 'print' | 'csv') => api(`/v1/me/reports/${reportId}/download`, { body: { format } }).catch(() => undefined);

  if (q.error) {
    return (
      <div className="stack">
        <ErrorBanner error={q.error} />
        <Link to="/portal/reports">Back to reports</Link>
      </div>
    );
  }
  if (!q.data) return <Loading />;
  const r = q.data;

  return (
    <div className="stack">
      <PageBand
        back={{ to: '/portal/reports', label: 'All reports' }}
        title={r.title}
        sub={`${reportTypeLabel(r.type)}${r.period ? `, ${monthLabel(r.period)}` : ''}, version ${r.version_no}, released ${date(r.released_at)}`}
        actions={
          <>
            <Button variant="secondary" onClick={async () => { await recordDownload('csv'); downloadCsv(`${r.title} v${r.version_no}.csv`, reportToCsv(r.title, r.content)); }}>Download spreadsheet</Button>
            <Button variant="secondary" onClick={async () => { await recordDownload('print'); window.print(); }}>Print or save as PDF</Button>
          </>
        }
      />
      <ReportContent content={r.content} title={r.title} />
    </div>
  );
}
