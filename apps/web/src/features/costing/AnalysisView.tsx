import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { basePath, type Scope } from '../../lib/scope';
import { monthLabel, naira, plain } from '../../lib/format';
import { Banner, ErrorBanner, Field, Figures, Input, Loading, Panel, Status } from '../../components/ui';

type BreakEven = {
  period: string; fixedCosts: string | null; averagePrice?: string | null; averageVariableCost?: string | null;
  contributionPerUnit?: string | null; breakEvenQuantity?: string | null; breakEvenRevenue?: string | null;
  warnings?: string[]; error?: string;
};
type Dashboard = {
  period: string;
  pricing: { products: number; loss_making: number; at_cost: number; stale: number };
  sales: { revenue: string | null; contribution: string | null; products: number; unmatchedSalesLines: number };
  breakEven: BreakEven;
};
type Contribution = {
  period: string;
  unmatchedSalesLines: number;
  items: { productId: string; name: string; qtySold: string; averagePrice?: string; variableCost?: string; contributionPerUnit?: string; totalContribution?: string; warnings?: string[]; error?: string }[];
};
type MenuEng = {
  period: string; averageQty: string | null; averageContribution: string | null;
  items: { id: string; name?: string; popularity: 'high' | 'low'; profitability: 'high' | 'low'; class: 'star' | 'plowhorse' | 'puzzle' | 'dog' }[];
  skipped: { id: string; name?: string; reason: string }[];
};

const CLASSES: { key: MenuEng['items'][number]['class']; title: string; meaning: string; action: string }[] = [
  { key: 'star', title: 'Stars', meaning: 'Sell well and earn well.', action: 'Keep quality and price steady; feature them.' },
  { key: 'plowhorse', title: 'Plowhorses', meaning: 'Sell well but earn little each.', action: 'Review the cost or raise the price a little.' },
  { key: 'puzzle', title: 'Puzzles', meaning: 'Earn well but sell slowly.', action: 'Promote them or reposition on the menu.' },
  { key: 'dog', title: 'Dogs', meaning: 'Sell slowly and earn little.', action: 'Rework or consider removing them.' },
];

function lastMonth() {
  const d = new Date();
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function AnalysisView({ scope }: { scope: Scope }) {
  const base = basePath(scope);
  const [period, setPeriod] = useState(lastMonth());
  const enabled = scope.kind === 'staff' && /^\d{4}-\d{2}$/.test(period);
  const opts = (name: string) => ({ queryKey: ['analysis', name, base, period], enabled });
  const url = (name: string) => `${base}/analysis/${name}?period=${period}`;
  const dash = useQuery({ ...opts('dashboard'), queryFn: () => api<Dashboard>(url('dashboard')) });
  const contrib = useQuery({ ...opts('contribution'), queryFn: () => api<Contribution>(url('contribution')) });
  const menu = useQuery({ ...opts('menu-engineering'), queryFn: () => api<MenuEng>(url('menu-engineering')) });

  if (scope.kind !== 'staff') return <Banner tone="info">Analyses are shared with you in released reports.</Banner>;

  const d = dash.data;
  const be = d?.breakEven;

  return (
    <div className="stack">
      <div className="row-between">
        <p className="muted">Figures for {monthLabel(period)}, using current recipe costs and the sales recorded for that month.</p>
        <Field label="Month"><Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
      </div>
      <ErrorBanner error={dash.error ?? contrib.error ?? menu.error} />
      {dash.isLoading ? <Loading /> : d && (
        <>
          <Figures
            items={[
              { label: 'Sales revenue', value: naira(d.sales.revenue) },
              { label: 'Contribution', value: naira(d.sales.contribution) },
              { label: 'Products sold', value: d.sales.products },
              { label: 'Priced products', value: d.pricing.products },
              { label: 'Priced at a loss', value: <span style={d.pricing.loss_making ? { color: 'var(--loss)' } : undefined}>{d.pricing.loss_making}</span> },
              { label: 'Prices not up to date', value: d.pricing.stale },
            ]}
          />
          {d.sales.unmatchedSalesLines > 0 && (
            <Banner tone="warn">{d.sales.unmatchedSalesLines} sales line{d.sales.unmatchedSalesLines === 1 ? ' is' : 's are'} not matched to a recipe, so {d.sales.unmatchedSalesLines === 1 ? 'it is' : 'they are'} left out. Match {d.sales.unmatchedSalesLines === 1 ? 'it' : 'them'} on the Sales tab.</Banner>
          )}
        </>
      )}

      <Panel title="Break-even">
        {!be ? <Loading /> : be.error ? (
          <Banner tone="info">{be.error}. Record sales for this month and make sure the recipes sold have a calculated cost.</Banner>
        ) : (
          <div className="stack">
            {be.warnings?.includes('NON_POSITIVE_CONTRIBUTION') && (
              <Banner tone="error">
                On average each unit sold earns nothing towards fixed costs (price minus variable cost is zero or less), so there is no break-even point. Raise prices or cut direct costs.
              </Banner>
            )}
            <Figures
              items={[
                { label: 'Fixed costs this month', value: naira(be.fixedCosts) },
                { label: 'Average price', value: naira(be.averagePrice) },
                { label: 'Average variable cost', value: naira(be.averageVariableCost) },
                { label: 'Contribution per unit', value: naira(be.contributionPerUnit) },
                { label: 'Units to break even', value: be.breakEvenQuantity ? plain(be.breakEvenQuantity, 0) : '—' },
                { label: 'Revenue to break even', value: naira(be.breakEvenRevenue) },
              ]}
            />
            <p className="small muted">Averages are weighted by this month's sales mix. Fixed costs are expenses marked fixed for the month. Units are rounded up.</p>
          </div>
        )}
      </Panel>

      <Panel title="Contribution by product" flush>
        {contrib.isLoading ? <div className="panel-body"><Loading /></div> : !contrib.data?.items.length ? (
          <div className="panel-body muted">No matched sales for this month.</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Product</th><th className="num">Units sold</th><th className="num">Average price</th><th className="num">Variable cost</th>
                  <th className="num">Contribution per unit</th><th className="num">Total contribution</th>
                </tr>
              </thead>
              <tbody>
                {contrib.data.items.map((i) => (
                  <tr key={i.productId}>
                    <td>{i.name}</td>
                    <td className="num">{plain(i.qtySold)}</td>
                    {i.error ? (
                      <td colSpan={4}><span className="badge warn">{i.error}</span></td>
                    ) : (
                      <>
                        <td className="num">{naira(i.averagePrice)}</td>
                        <td className="num">{naira(i.variableCost)}</td>
                        <td className="num" style={i.warnings?.length ? { color: 'var(--loss)', fontWeight: 600 } : undefined}>
                          {naira(i.contributionPerUnit)}
                        </td>
                        <td className="num">{naira(i.totalContribution)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="Menu engineering">
        {menu.isLoading ? <Loading /> : menu.data && (
          <div className="stack">
            <p className="small muted">
              Each product is compared with the average units sold ({menu.data.averageQty ? plain(menu.data.averageQty) : '—'}) and the average contribution per unit ({naira(menu.data.averageContribution)}).
            </p>
            <div className="grid-2">
              {CLASSES.map((c) => {
                const items = menu.data!.items.filter((i) => i.class === c.key);
                return (
                  <section key={c.key} className="panel" style={{ background: 'var(--surface-2)' }}>
                    <div className="panel-body stack-sm">
                      <div className="row-between">
                        <h3>{c.title}</h3>
                        <span className="muted small">{items.length}</span>
                      </div>
                      <p className="small">{c.meaning} <span className="muted">{c.action}</span></p>
                      {items.length === 0 ? <p className="small muted">None this month</p> : (
                        <ul style={{ margin: 0, paddingLeft: 18 }}>{items.map((i) => <li key={i.id}>{i.name ?? i.id}</li>)}</ul>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
            {menu.data.skipped.length > 0 && (
              <Banner tone="warn">
                Left out because the figures are not reliable yet:
                <ul>{menu.data.skipped.map((s) => <li key={s.id}>{s.name ?? s.id}: {s.reason}. Review the sales line on the Sales tab.</li>)}</ul>
              </Banner>
            )}
            {menu.data.items.length === 0 && menu.data.skipped.length === 0 && <Status value="none" label="No sales to classify this month" />}
          </div>
        )}
      </Panel>
    </div>
  );
}
