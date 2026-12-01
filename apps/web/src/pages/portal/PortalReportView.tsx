import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { date, humanize } from '../../lib/format';
import { Button, ErrorBanner, Loading } from '../../components/ui';
import { ReportContent } from '../../components/ReportContent';

type ReleasedReport = {
  id: string;
  type: string;
  title: string;
  version_no: number;
  released_at: string;
  content: any;
  engine_version: string;
};

export function PortalReportView() {
  const { reportId } = useParams();
  const q = useQuery({ queryKey: ['me', 'report', reportId], queryFn: () => api<ReleasedReport>(`/v1/me/reports/${reportId}`) });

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
      <header className="page-head">
        <div>
          <h1>{r.title}</h1>
          <p className="sub">
            {humanize(r.type)} report, version {r.version_no}, released {date(r.released_at)}
          </p>
        </div>
        <div className="row">
          <Link to="/portal/reports" className="btn secondary">All reports</Link>
          <Button variant="secondary" onClick={() => window.print()}>Print or save as PDF</Button>
        </div>
      </header>
      <ReportContent content={r.content} />
    </div>
  );
}
