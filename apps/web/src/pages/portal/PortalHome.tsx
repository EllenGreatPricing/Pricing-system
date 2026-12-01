import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ChevronRight } from 'lucide-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { useMe, type ClientMe } from '../../lib/scope';
import { date, humanize, naira } from '../../lib/format';
import { MiniBar } from '../../components/PriceBar';
import { Banner, Button, Empty, ErrorBanner, Loading, Panel, Status } from '../../components/ui';

export type MyReport = { id: string; type: string; title: string; version_no: number; released_at: string };
type ExportJob = { id: string; status: 'queued' | 'running' | 'done' | 'failed'; error?: string | null; url: string | null };

export function PortalHome() {
  const me = useMe<ClientMe>();
  const reports = useQuery({ queryKey: ['me', 'reports'], queryFn: () => api<{ items: MyReport[] }>('/v1/me/reports') });
  const dishes = useQuery({ queryKey: ['recipes', '/v1/me'], queryFn: () => api<{ items: Dish[] }>('/v1/me/recipes') });
  if (!me.data) return <Loading />;
  const b = me.data.business;

  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <h1>{b.business_name}</h1>
          <p className="sub">What each dish costs, what to charge, and what makes money.</p>
        </div>
      </header>

      <Verdicts dishes={dishes} />

      <div className="grid-2">
        <Panel title="Latest reports" actions={<Link to="/portal/reports">All reports</Link>} flush>
          {reports.error ? (
            <div className="panel-body"><ErrorBanner error={reports.error} /></div>
          ) : !reports.data ? (
            <div className="panel-body"><Loading /></div>
          ) : reports.data.items.length === 0 ? (
            <Empty title="No reports yet">Reports appear here once your consultant releases them.</Empty>
          ) : (
            <ReportList items={reports.data.items.slice(0, 5)} />
          )}
        </Panel>

        <Panel title="Work on your numbers" flush>
          <div className="list-rows">
            <Link to="/portal/recipes" className="list-row"><span className="list-main"><strong>Dishes and prices</strong><span>What each dish costs and what it should sell for</span></span><ChevronRight aria-hidden /></Link>
            <Link to="/portal/ingredients" className="list-row"><span className="list-main"><strong>Ingredient prices</strong><span>Update them from your latest purchases</span></span><ChevronRight aria-hidden /></Link>
            <Link to="/portal/sales" className="list-row"><span className="list-main"><strong>Monthly sales</strong><span>Add them so we can see what earns the most</span></span><ChevronRight aria-hidden /></Link>
          </div>
        </Panel>
      </div>

      <div className="grid-2">
        <Panel title="Your account">
          <dl className="kv">
            <dt>Workspace</dt><dd><Status value={b.workspace_status} /></dd>
            <dt>Licence</dt><dd><Status value={b.licence_status} label={b.licence_status === 'none' ? 'Not set up' : undefined} /></dd>
            <dt>Valid until</dt><dd>{date(b.licence_expires_on)}</dd>
          </dl>
        </Panel>
        <ExportPanel />
      </div>
    </div>
  );
}

type Pricing = {
  evaluated_price: string | null; total_cost: string | null; profit: string | null; overhead_amount: string | null;
  suggested_price: string | null; rounded_price: string | null; profitability_status: string | null; stale: boolean;
  current_price: string | null; current_overhead_amount: string | null; current_total_cost: string | null; current_profit: string | null;
};
type Dish = { id: string; name: string; portion_size: string | null; pricing: Pricing | null; direct_cost_per_unit: string | null };

/** One dish's verdict, at today's price when the business has recorded one. */
function verdictOf(d: Dish) {
  const p = d.pricing!;
  const today = p.current_price !== null && p.current_profit !== null;
  return {
    today,
    price: today ? p.current_price : p.evaluated_price,
    cost: today ? p.current_total_cost : p.total_cost,
    overhead: today ? p.current_overhead_amount : p.overhead_amount,
    profit: (today ? p.current_profit : p.profit)!,
    charge: p.rounded_price ?? p.suggested_price,
  };
}

/** Verdict first (PRODUCT.md): which dishes lose money today, and what to charge. */
function Verdicts({ dishes }: { dishes: ReturnType<typeof useQuery<{ items: Dish[] }>> }) {
  if (dishes.error) return <ErrorBanner error={dishes.error} />;
  if (!dishes.data) return <Loading />;
  if (dishes.data.items.length === 0) {
    return <Panel><Empty title="Your dishes will appear here">Your consultant is costing your menu. Each dish will show what it costs and what to charge.</Empty></Panel>;
  }
  const priced = dishes.data.items.filter((d) => d.pricing && !d.pricing.stale && (d.pricing.current_profit ?? d.pricing.profit) !== null);
  const rows = priced.map((d) => ({ d, v: verdictOf(d) }));
  const losing = rows.filter((r) => r.v.profit.startsWith('-'));
  const allToday = rows.every((r) => r.v.today);
  const unpriced = dishes.data.items.length - priced.length;
  rows.sort((x, y) => Number(x.v.profit) - Number(y.v.profit)); // biggest loss first (ordering only)

  return (
    <Panel
      title={
        <div className="stack-sm" style={{ gap: 2 }}>
          <span className={losing.length ? 'headline loss' : 'headline'}>
            {losing.length ? `${losing.length} of ${rows.length} dishes lose money` : `All ${rows.length} priced dishes make money`}
          </span>
          <span className="muted small">
            {allToday ? 'At the prices you charge today.' : 'At the prices you charge today, or your consultant’s assessed price where none is recorded.'} Open a dish to see where its money goes.
          </span>
        </div>
      }
      actions={<Link to="/portal/recipes">All dishes</Link>}
      flush
    >
      <div className="verdicts">
        {rows.map(({ d, v }) => {
          const loss = v.profit.startsWith('-');
          return (
            <Link key={d.id} to={`/portal/recipes/${d.id}`} className="verdict-row">
              <strong>{d.name}</strong>
              <span className={loss ? 'amount loss' : 'amount profit'}>
                {loss ? `Loses ${naira(v.profit.slice(1))}` : `Earns ${naira(v.profit)}`} each
              </span>
              <span className="bar-line"><MiniBar wide price={v.price} direct={d.direct_cost_per_unit} overhead={v.overhead} profit={v.profit} /></span>
              <span className="what">
                <span>{v.today ? 'You charge' : 'Assessed at'} {naira(v.price)}, it costs {naira(v.cost)}</span>
                {v.charge && (loss || v.charge !== v.price) && <span className="charge">Charge {naira(v.charge)}</span>}
              </span>
            </Link>
          );
        })}
      </div>
      {unpriced > 0 && <p className="muted small" style={{ padding: '12px 18px', borderTop: '1px solid var(--line)' }}>{unpriced} more {unpriced === 1 ? 'dish is' : 'dishes are'} still being costed.</p>}
    </Panel>
  );
}

export function ReportList({ items }: { items: MyReport[] }) {
  return (
    <div className="list-rows">
      {items.map((r) => (
        <Link key={r.id} to={`/portal/reports/${r.id}`} className="list-row">
          <span className="list-main">
            <strong>{r.title}</strong>
            <span>{humanize(r.type)} report, version {r.version_no}, released {date(r.released_at)}</span>
          </span>
          <ChevronRight aria-hidden />
        </Link>
      ))}
    </div>
  );
}

function ExportPanel() {
  const [jobId, setJobId] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () => api<ExportJob>('/v1/me/export', { method: 'POST' }),
    onSuccess: (j) => setJobId(j.id),
  });
  const job = useQuery({
    queryKey: ['me', 'export', jobId],
    queryFn: () => api<ExportJob>(`/v1/me/exports/${jobId}`),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data && ['done', 'failed'].includes(q.state.data.status) ? false : 1500),
  });
  // A signed link lasts 10 minutes; reset after that so the person asks for a fresh one.
  useEffect(() => {
    if (job.data?.status !== 'done') return;
    const t = setTimeout(() => setJobId(null), 9 * 60_000);
    return () => clearTimeout(t);
  }, [job.data?.status]);

  const status = job.data?.status;
  return (
    <Panel title="Download all my data">
      <div className="stack-sm">
        <p className="muted">
          A copy of everything held for your business: ingredients, recipes, prices, sales and released reports, as one JSON file.
        </p>
        {start.error && <Banner tone="error">{errorMessage(start.error)}</Banner>}
        {status === 'failed' && <Banner tone="error">The export could not be prepared. Try again, and contact your consultant if it fails twice.</Banner>}
        {status === 'done' && job.data?.url ? (
          <div className="row">
            <a className="btn" href={job.data.url}>Download file</a>
            <span className="muted small">The link works for 10 minutes.</span>
          </div>
        ) : jobId && status !== 'failed' ? (
          <p className="muted" role="status">Preparing your file…</p>
        ) : (
          <div>
            <Button variant="secondary" busy={start.isPending} onClick={() => start.mutate()}>Prepare download</Button>
          </div>
        )}
      </div>
    </Panel>
  );
}
