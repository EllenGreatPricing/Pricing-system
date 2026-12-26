import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { BookOpenCheck, ChefHat, ChevronRight, FileText, FolderOpen, ShoppingBasket } from 'lucide-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { useMe, type ClientMe } from '../../lib/scope';
import { date, humanize, monthLabel, naira } from '../../lib/format';
import { reportTypeLabel } from '../../lib/reports';
import { MiniBar } from '../../components/PriceBar';
import { Banner, Button, Empty, ErrorBanner, Loading, ModuleCards, PageBand, Panel, Status, type BandFigure, type Module, Select } from '../../components/ui';

export type MyReport = { id: string; series_id: string; type: string; title: string; period: string | null; version_no: number; released_at: string; latest: boolean };
type ExportJob = { id: string; status: 'queued' | 'running' | 'done' | 'failed'; error?: string | null; url: string | null; files?: { table: string; rows: number; url: string }[] | null };

/** The places an owner works in, as cards. The icons match the rail (PortalLayout). */
const MODULES: Module[] = [
  { to: '/portal/recipes', label: 'Dishes and prices', text: 'What each dish costs and what it should sell for', icon: ChefHat, tone: 'orange' },
  { to: '/portal/ingredients', label: 'Ingredients', text: 'Update prices from your latest purchases', icon: ShoppingBasket, tone: 'purple' },
  { to: '/portal/sales', label: 'Monthly sales', text: 'Add them so we can see what earns the most', icon: BookOpenCheck, tone: 'green' },
  { to: '/portal/reports', label: 'Reports', text: 'Costing reports from your consultant', icon: FileText, tone: 'indigo' },
  { to: '/portal/documents', label: 'Documents', text: 'Files you and your consultant have shared', icon: FolderOpen, tone: 'blue' },
];

export function PortalHome() {
  const me = useMe<ClientMe>();
  const reports = useQuery({ queryKey: ['me', 'reports'], queryFn: () => api<{ items: MyReport[] }>('/v1/me/reports') });
  const dishes = useQuery({ queryKey: ['recipes', '/v1/me'], queryFn: () => api<{ items: Dish[] }>('/v1/me/recipes') });
  if (!me.data) return <Loading />;
  const b = me.data.business;
  const v = dishes.data ? summarise(dishes.data.items) : null;
  const worst = v?.rows[0];
  const best = v?.rows[v.rows.length - 1];

  let figures: BandFigure[] | undefined;
  if (v && worst && best) {
    figures = [
      v.losing.length
        ? { label: 'Biggest loss on one sale', value: naira(worst.v.profit.slice(1)), note: worst.d.name, tone: 'loss' }
        : { label: 'Best earner on one sale', value: naira(best.v.profit), note: best.d.name },
      { label: 'Losing money', value: v.losing.length },
      { label: 'Making money', value: v.rows.length - v.losing.length },
      ...(v.unpriced > 0 ? [{ label: 'Still being costed', value: v.unpriced }] : []),
    ];
  }

  return (
    <div className="stack">
      {v && v.rows.length > 0 ? (
        <PageBand
          title={v.losing.length ? `${v.losing.length} of ${v.rows.length} dishes lose money` : `All ${v.rows.length} priced dishes make money`}
          loss={v.losing.length > 0}
          sub={`${b.business_name}. ${v.allToday ? 'At the prices you charge today.' : 'At the prices you charge today, or your consultant’s assessed price where none is recorded.'}`}
          figures={figures}
        />
      ) : (
        <PageBand title={`Welcome, ${b.client_name.trim().split(/\s+/)[0]}!`} sub={`${b.business_name}. Select a module to get started.`} />
      )}

      <ModuleCards items={MODULES} />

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

/** Priced dishes with their verdicts, biggest loss first. */
function summarise(items: Dish[]) {
  const priced = items.filter((d) => d.pricing && !d.pricing.stale && (d.pricing.current_profit ?? d.pricing.profit) !== null);
  const rows = priced.map((d) => ({ d, v: verdictOf(d) }));
  rows.sort((x, y) => Number(x.v.profit) - Number(y.v.profit)); // ordering only; every figure shown is the API's own
  return {
    rows,
    losing: rows.filter((r) => r.v.profit.startsWith('-')),
    allToday: rows.every((r) => r.v.today),
    unpriced: items.length - priced.length,
  };
}

/** Verdict first (PRODUCT.md): which dishes lose money today, and what to charge. */
function Verdicts({ dishes }: { dishes: ReturnType<typeof useQuery<{ items: Dish[] }>> }) {
  if (dishes.error) return <ErrorBanner error={dishes.error} />;
  if (!dishes.data) return <Loading />;
  if (dishes.data.items.length === 0) {
    return <Panel><Empty title="Your dishes will appear here">Your consultant is costing your menu. Each dish will show what it costs and what to charge.</Empty></Panel>;
  }
  const { rows, unpriced } = summarise(dishes.data.items);

  return (
    <Panel title="Your dishes" actions={<Link to="/portal/recipes">All dishes</Link>} flush>
      <div className="verdicts">
        {rows.map(({ d, v }) => {
          const loss = v.profit.startsWith('-');
          return (
            <Link key={d.id} to={`/portal/recipes/${d.id}`} className="verdict-row">
              <strong>{d.name}</strong>
              <span className={loss ? 'amount loss' : 'amount profit'}>
                {loss ? `Loses ${naira(v.profit.slice(1))}` : `Earns ${naira(v.profit)}`}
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
      {rows.length === 0 && <p className="muted" style={{ padding: '16px 20px' }}>No dish has a price yet.</p>}
      {unpriced > 0 && <p className="muted small" style={{ padding: '12px 20px', borderTop: '1px solid var(--line)' }}>{unpriced} more {unpriced === 1 ? 'dish is' : 'dishes are'} still being costed.</p>}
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
            <span>{reportTypeLabel(r.type)}{r.period ? `, ${monthLabel(r.period)}` : ''}, version {r.version_no}, released {date(r.released_at)}{r.latest ? '' : '. Replaced by a newer version'}</span>
          </span>
          <ChevronRight aria-hidden />
        </Link>
      ))}
    </div>
  );
}

function ExportPanel() {
  const [jobId, setJobId] = useState<string | null>(null);
  const [format, setFormat] = useState<'json' | 'csv'>('csv');
  const start = useMutation({
    mutationFn: () => api<ExportJob>('/v1/me/export', { body: { format } }),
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
          A copy of everything held for your business: ingredients, recipes, prices, sales and released reports.
        </p>
        {start.error && <Banner tone="error">{errorMessage(start.error)}</Banner>}
        {status === 'failed' && <Banner tone="error">The export could not be prepared. Try again, and contact your consultant if it fails twice.</Banner>}
        {status === 'done' && job.data?.files?.length ? (
          <div className="stack-sm">
            <ul className="small">{job.data.files.map((f) => <li key={f.table}><a href={f.url}>{f.table}.csv</a> <span className="muted">({f.rows} rows)</span></li>)}</ul>
            <span className="muted small">The links work for 10 minutes.</span>
          </div>
        ) : status === 'done' && job.data?.url ? (
          <div className="row">
            <a className="btn" href={job.data.url}>Download file</a>
            <span className="muted small">The link works for 10 minutes.</span>
          </div>
        ) : jobId && job.error ? (
          <div className="stack-sm"><Banner tone="error">We could not check on your file: {errorMessage(job.error)}</Banner><div><Button variant="secondary" onClick={() => setJobId(null)}>Try again</Button></div></div>
        ) : jobId && status !== 'failed' ? (
          <p className="muted" role="status">Preparing your file…</p>
        ) : (
          <div className="row">
            <Select aria-label="File type" value={format} onChange={(e) => setFormat(e.target.value as 'json' | 'csv')} style={{ maxWidth: 260 }}>
              <option value="csv">Spreadsheet files (CSV, one per table)</option>
              <option value="json">One data file (JSON)</option>
            </Select>
            <Button variant="secondary" busy={start.isPending} onClick={() => start.mutate()}>Prepare download</Button>
          </div>
        )}
      </div>
    </Panel>
  );
}
