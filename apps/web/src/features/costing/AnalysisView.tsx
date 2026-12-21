import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { basePath, type Scope } from '../../lib/scope';
import { isPeriod, monthLabel, naira, periodAgo, plain, sym } from '../../lib/format';
import { BandFigures, Banner, Button, ErrorBanner, Field, Input, Loading, NumberInput, Panel, Select, useToast } from '../../components/ui';
import {
  BreakEvenFigures, ContributionTable, DashboardSections, MENU_CLASSES, MenuCounts, SalesPerformanceTable, Unavailable,
  type BreakEven, type Contribution, type Dashboard, type MenuEngineering, type SalesPerformance,
} from '../../components/AnalysisBlocks';
import { isDecimal, isPositive, type Recipe } from './shared';

/** One panel's worth of loading, error and data states, so no section can hang on "Loading…". */
function Section<T>({ q, children }: { q: { data: T | undefined; error: unknown; isLoading: boolean }; children: (data: T) => React.ReactNode }) {
  if (q.error) return <div className="panel-body"><ErrorBanner error={q.error} /></div>;
  if (q.isLoading || !q.data) return <div className="panel-body"><Loading /></div>;
  return <>{children(q.data)}</>;
}

export function AnalysisView({ scope }: { scope: Scope }) {
  const base = basePath(scope);
  const staff = scope.kind === 'staff';
  const [period, setPeriod] = useState(periodAgo(1));
  const [category, setCategory] = useState('');
  const [productId, setProductId] = useState('');
  // L15: sales performance can cover a range of months; the other analyses stay on one month.
  const [toPeriod, setToPeriod] = useState('');
  const valid = isPeriod(period);
  const rangeOk = !toPeriod || (isPeriod(toPeriod) && toPeriod >= period);
  const enabled = staff && valid;
  const qs = `period=${period}${category ? `&category=${encodeURIComponent(category)}` : ''}${productId ? `&productId=${productId}` : ''}`;
  const q = <T,>(name: string) => ({ queryKey: ['analysis', name, base, qs], enabled, queryFn: () => api<T>(`${base}/analysis/${name}?${qs}`) });

  const dash = useQuery(q<Dashboard>('dashboard'));
  const salesQs = `${qs}${toPeriod && rangeOk ? `&toPeriod=${toPeriod}` : ''}`;
  const sales = useQuery({ queryKey: ['analysis', 'sales-performance', base, salesQs], enabled: enabled && rangeOk, queryFn: () => api<SalesPerformance>(`${base}/analysis/sales-performance?${salesQs}`) });
  const contrib = useQuery(q<Contribution>('contribution'));
  const menu = useQuery(q<MenuEngineering>('menu-engineering'));
  const recipes = useQuery({ queryKey: ['recipes', base], queryFn: () => api<{ items: Recipe[] }>(`${base}/recipes`), enabled: staff });

  if (!staff) return <Banner tone="info">Analyses are shared with you in released reports.</Banner>;

  const products = (recipes.data?.items ?? []).filter((r) => !category || r.category === category);
  const unmatched = dash.data?.sales.unmatchedSalesLines ?? 0;

  return (
    <div className="stack">
      <div className="row-between" style={{ alignItems: 'flex-end' }}>
        <p className="muted" style={{ maxWidth: '62ch' }}>
          {valid ? `Figures for ${monthLabel(period)}: actual sales recorded for the month, analysed with today’s recipe costs.` : 'Choose a month to see its figures.'}
        </p>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Month"><Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
          <Field label="Menu category">
            <Select value={category} onChange={(e) => { setCategory(e.target.value); setProductId(''); }}>
              <option value="">All categories</option>
              {(dash.data?.categories ?? []).map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Product">
            <Select value={productId} onChange={(e) => setProductId(e.target.value)}>
              <option value="">All products</option>
              {products.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </Field>
        </div>
      </div>

      {!valid ? (
        <Banner tone="info">Pick a month above. Each analysis covers one month of sales.</Banner>
      ) : (
        <>
          {unmatched > 0 && (
            <Banner tone="warn">{unmatched} sales line{unmatched === 1 ? ' is' : 's are'} not matched to a recipe, so {unmatched === 1 ? 'it is' : 'they are'} left out of the product analysis. {unmatched === 1 ? 'It still counts' : 'They still count'} in the revenue and units for all sales. Match {unmatched === 1 ? 'it' : 'them'} on the Sales tab.</Banner>
          )}

          <Section q={dash}>
            {(d) => (
              <>
                <BandFigures
                  figures={[
                    { label: unmatched > 0 ? 'Revenue for the month, all sales' : 'Revenue for the month', value: d.overview.totalRevenue ? naira(d.overview.totalRevenue) : 'No sales yet' },
                    { label: 'Products costed', value: `${d.overview.productsCosted} of ${d.overview.products}` },
                    { label: 'Below the recommended price', value: d.costingPricing.belowRecommended.length, tone: d.costingPricing.belowRecommended.length ? 'loss' : undefined },
                    { label: 'At or below direct cost', value: d.costingPricing.lowOrNegativeContribution.length, tone: d.costingPricing.lowOrNegativeContribution.length ? 'loss' : undefined },
                  ]}
                />
                <DashboardSections d={d} />
              </>
            )}
          </Section>

          <Panel
            title="Sales performance"
            actions={
              <div className="row" style={{ alignItems: 'center' }}>
                <span className="small muted">{monthLabel(period)} to</span>
                <Input type="month" aria-label="Last month for sales performance" value={toPeriod || period} min={period} onChange={(e) => setToPeriod(e.target.value === period ? '' : e.target.value)} style={{ width: 170 }} />
              </div>
            }
            flush
          >
            {!rangeOk ? <div className="panel-body"><Banner tone="warn">The last month must be the same as or after {monthLabel(period)}.</Banner></div> : <Section q={sales}>{(d) => <SalesPerformanceTable data={d} />}</Section>}
          </Panel>

          <Panel title="Product profitability" flush><Section q={contrib}>{(d) => <ContributionTable data={d} />}</Section></Panel>

          <BreakEvenPanel base={base} period={period} products={recipes.data?.items ?? []} initialProduct={productId} />

          <Panel title="Menu engineering" flush>
            <Section q={menu}>{(d) => <MenuEngineeringEditor base={base} period={period} data={d} />}</Section>
          </Panel>
        </>
      )}
    </div>
  );
}

/** Spec 3.4: a selected product, with price, variable cost and fixed costs open to "what if" changes. */
function BreakEvenPanel({ base, period, products, initialProduct }: { base: string; period: string; products: Recipe[]; initialProduct: string }) {
  const [productId, setProductId] = useState(initialProduct);
  const [draft, setDraft] = useState({ price: '', variableCost: '', fixedCosts: '' });
  const [applied, setApplied] = useState(draft);
  const params = new URLSearchParams({ period });
  if (productId) params.set('productId', productId);
  for (const [k, v] of Object.entries(applied)) if (v) params.set(k, v);
  const be = useQuery({ queryKey: ['analysis', 'break-even', base, params.toString()], queryFn: () => api<BreakEven>(`${base}/analysis/break-even?${params}`) });
  const bad = (draft.price && !isPositive(draft.price)) || (draft.variableCost && !isDecimal(draft.variableCost)) || (draft.fixedCosts && !isDecimal(draft.fixedCosts));
  const changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const assuming = Object.values(applied).some(Boolean);
  const reset = () => { const blank = { price: '', variableCost: '', fixedCosts: '' }; setDraft(blank); setApplied(blank); };

  return (
    <Panel title="Break-even">
      <div className="stack">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="For">
            <Select value={productId} onChange={(e) => { setProductId(e.target.value); reset(); }}>
              <option value="">Whole business, at this month’s sales mix</option>
              {products.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </Field>
          <Field label={`What if the price were (${sym()})`}><NumberInput value={draft.price} onChange={(v) => setDraft({ ...draft, price: v })} placeholder={be.data?.price ?? ''} /></Field>
          <Field label={`Variable cost per unit (${sym()})`}><NumberInput value={draft.variableCost} onChange={(v) => setDraft({ ...draft, variableCost: v })} placeholder={be.data?.variableCost ?? ''} /></Field>
          <Field label={`Fixed costs for the month (${sym()})`}><NumberInput value={draft.fixedCosts} onChange={(v) => setDraft({ ...draft, fixedCosts: v })} placeholder={be.data?.recordedFixedCosts ?? ''} /></Field>
          <Button variant="secondary" disabled={!changed || !!bad} onClick={() => setApplied(draft)}>Recalculate</Button>
          {assuming && <Button variant="ghost" onClick={reset}>Use recorded figures</Button>}
        </div>
        {assuming && <Banner tone="info">Showing a what-if with your assumptions. Nothing is saved, and recorded prices and costs are unchanged.</Banner>}
        {be.error ? <ErrorBanner error={be.error} /> : be.isLoading || !be.data ? <Loading /> : <BreakEvenFigures data={be.data} />}
        <p className="small muted">Fixed costs are the expenses marked Fixed on the Overhead tab that apply to {monthLabel(period)}. Sales and fixed costs are for the same month.</p>
      </div>
    </Panel>
  );
}

/** The classification is automatic; the consultant adds an observation per product before it is shared (spec 3.5.5). */
function MenuEngineeringEditor({ base, period, data }: { base: string; period: string; data: MenuEngineering }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: (v: { productId: string; observation: string }) =>
      api(`${base}/analysis/menu-engineering/observations/${v.productId}`, { method: 'PUT', body: { period, observation: v.observation } }),
    onSuccess: (_d, v) => {
      toast('Observation saved');
      setNotes((n) => { const { [v.productId]: _drop, ...rest } = n; return rest; });
      qc.invalidateQueries({ queryKey: ['analysis', 'menu-engineering'] });
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  // Audit (3.5): the API's own reason, so this panel and the overview say the same thing.
  if (data.items.length === 0 && data.skipped.length === 0) return <div className="panel-body"><Unavailable>{data.reason ?? 'No sales recorded for this month.'}</Unavailable></div>;
  return (
    <>
      <div className="panel-body stack-sm">
        <MenuCounts counts={data.counts} />
        {data.items.length === 0 && <Unavailable>{data.reason ? `${data.reason}. ` : ''}Nothing is classified until then; missing data is never guessed.</Unavailable>}
      </div>
      {data.items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Product</th><th className="num">Units sold</th><th className="num">Revenue</th><th className="num">Contribution per unit</th><th className="num">Total contribution</th><th>Class</th><th>Your observation or recommendation</th></tr></thead>
            <tbody>
              {data.items.map((i) => {
                const c = MENU_CLASSES.find((x) => x.key === i.class)!;
                const value = notes[i.id] ?? i.observation ?? '';
                const dirty = notes[i.id] !== undefined && notes[i.id] !== (i.observation ?? '');
                return (
                  <tr key={i.id}>
                    <td>{i.name}</td>
                    <td className="num">{plain(i.qtySold)}</td>
                    <td className="num">{naira(i.revenue)}</td>
                    <td className="num">{naira(i.contributionPerUnit)}</td>
                    <td className="num">{naira(i.totalContribution)}</td>
                    <td><strong>{c.one}</strong><div className="small muted">{c.meaning}</div></td>
                    <td style={{ minWidth: 260 }}>
                      <div className="row">
                        <Input aria-label={`Observation for ${i.name}`} value={value} placeholder={c.action} maxLength={2000} onChange={(e) => setNotes({ ...notes, [i.id]: e.target.value })} />
                        {dirty && <Button size="small" variant="secondary" busy={save.isPending} onClick={() => save.mutate({ productId: i.id, observation: value })}>Save</Button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="panel-body stack-sm">
        {data.skipped.length > 0 && <p className="small muted">Not classified: {data.skipped.map((s) => `${s.name ?? 'Unnamed'} (${s.reason.toLowerCase()})`).join('; ')}.</p>}
        <p className="small muted">{data.rule} Averages for the month: {plain(data.averageQty)} units and {naira(data.averageContribution)} per unit. Observations are included when a Menu engineering report is prepared.</p>
      </div>
    </>
  );
}
