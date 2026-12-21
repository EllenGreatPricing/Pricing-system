import type { ReactNode } from 'react';
import { naira, pct, plain, monthLabel } from '../lib/format';
import { Banner, Figures, Status } from './ui';

/**
 * Phase 3 analysis shown two ways: live on the staff Analysis tab, and frozen inside a
 * released report. These components only display what the API calculated; nothing here
 * does arithmetic on money.
 */

export type Ref = { productId: string; name?: string };

export type SalesPerformance = {
  period: string; available: boolean; reason?: string | null; totalQty?: string; totalRevenue?: string | null;
  bestSellers?: string[]; highestRevenue?: string[]; lowestVolume?: string[];
  items: { productId: string; name: string; category: string | null; reviewed: boolean; qtySold: string; revenue: string | null; averagePrice: string | null; revenueSharePct: string | null }[];
  unmatchedSalesLines: number;
  // L15: a from-to range, and sales not matched to a recipe counted as their own line.
  toPeriod?: string;
  matchedRevenue?: string | null;
  unmatched?: { lines: number; qtySold: string; revenue: string | null; revenueSharePct: string | null } | null;
};

export type Contribution = {
  period: string; costBasisNote: string; totalContribution: string | null; unmatchedSalesLines: number;
  items: {
    productId: string; name: string; category: string | null; qtySold: string; revenue: string | null; averagePrice?: string | null; variableCost?: string | null; costSource?: 'approved' | 'draft' | null; costVersion?: number | null;
    contributionPerUnit?: string | null; totalContribution?: string | null; contributionMarginPct?: string | null; warnings?: string[]; error?: string;
  }[];
  rankings: { highestTotalContribution: string[]; highestContributionPerUnit: string[]; lowestContributionPerUnit: string[]; highestSalesVolume: string[]; highestRevenue: string[] };
  negativeContribution: string[];
};

export type BreakEven = {
  period: string; scope?: 'product' | 'business'; name?: string; fixedCosts: string | null; recordedFixedCosts?: string | null;
  price?: string | null; variableCost?: string | null; contributionPerUnit?: string | null; breakEvenQuantity?: string | null; breakEvenRevenue?: string | null;
  qtySold?: string | null; sources?: Record<string, string>; warnings?: string[]; error?: string; code?: string;
  // M4: expenses not yet marked fixed or variable are left out of fixed costs.
  unclassifiedExpenses?: { count: number; total: string };
};

export type MenuClass = 'star' | 'plowhorse' | 'puzzle' | 'dog';
export type MenuEngineering = {
  available?: boolean; reason?: string | null;
  period: string; rule?: string; averageQty: string | null; averageContribution: string | null;
  counts: Record<MenuClass, number>;
  items: { id: string; name: string; class: MenuClass; qtySold: string; revenue: string | null; contributionPerUnit: string | null; totalContribution: string | null; observation: string | null }[];
  skipped: { id: string; name?: string; reason: string }[];
};

export type Dashboard = {
  period: string; categories: string[];
  /** What each block rests on; costing is approved, draft or mixed (absent on older reports). */
  dataStatus?: { sales?: string; costing?: string };
  overview: { products: number; productsCosted: number; productsWithApprovedPrices: number; totalRevenue: string | null };
  costingPricing: {
    totalDirectCost: string | null;
    prices: (Ref & { currentPrice: string | null; suggestedPrice: string | null })[];
    belowRecommended: (Ref & { currentPrice: string | null; suggestedPrice: string | null })[];
    lowOrNegativeContribution: Ref[];
  };
  sales: { available: boolean; reason?: string | null; totalRevenue?: string | null; totalQty?: string; bestSeller?: Ref | null; topRevenue?: Ref | null; lowestSelling?: Ref[]; unmatchedSalesLines: number };
  profitability: { available: boolean; reason?: string; highestContribution?: Ref[]; lowestContribution?: Ref[]; negativeContribution?: Ref[]; totalContribution?: string | null; averageContributionMarginPct?: string | null; note?: string };
  breakEven: BreakEven;
  menuEngineering: { available: boolean; reason?: string; counts?: Record<MenuClass, number>; skipped: number };
};

export const MENU_CLASSES: { key: MenuClass; title: string; one: string; meaning: string; action: string }[] = [
  { key: 'star', title: 'Stars', one: 'Star', meaning: 'High popularity and high contribution.', action: 'Maintain quality, consistency and availability. Protect their profitability.' },
  { key: 'plowhorse', title: 'Plowhorses', one: 'Plowhorse', meaning: 'High popularity but lower contribution.', action: 'Review portion sizes, ingredient costs, pricing and production efficiency without cutting customer value.' },
  { key: 'puzzle', title: 'Puzzles', one: 'Puzzle', meaning: 'Low popularity but high contribution.', action: 'Review positioning, visibility, promotion and customer awareness.' },
  { key: 'dog', title: 'Dogs', one: 'Dog', meaning: 'Low popularity and low contribution.', action: 'Review pricing, relevance, production effort and whether it should stay on the menu.' },
];

/** The costing the profitability figures rest on (spec 3.6.4). */
const COSTING_BASIS: Record<string, string> = { approved: 'Approved costing', mixed: 'Approved and draft costing', draft: 'Draft costing', current: 'Current costing' };

/** "Not yet available", said plainly, with the reason (spec 3.6.4). */
export function Unavailable({ children }: { children: ReactNode }) {
  return <p className="muted">Not yet available. {children}</p>;
}

/** Product names inside a figures strip: body size, so a long name does not shout. */
const names = (refs: Ref[] | undefined): ReactNode =>
  refs && refs.length ? <span style={{ fontSize: 'var(--text-md, 0.875rem)', fontWeight: 600, letterSpacing: 0 }}>{refs.map((r) => r.name ?? 'Unnamed').join(', ')}</span> : '—';
const SOURCE: Record<string, string> = {
  realised: 'average price actually charged this month', current: 'current selling price', assessed: 'assessed price',
  costing: 'current costing', approved_costing: 'approved costing', draft_costing: 'draft costing (not yet approved)',
  approved_and_draft_costing: 'approved costing, with draft costing for products not yet approved', expenses: 'recorded fixed expenses', assumption: 'your assumption',
};

export function SalesPerformanceTable({ data }: { data: SalesPerformance }) {
  if (!data.available) return <div className="panel-body"><Unavailable>{data.reason ?? 'No sales recorded for this month.'}</Unavailable></div>;
  const range = data.toPeriod && data.toPeriod !== data.period;
  const rank = (id: string) => (data.bestSellers ?? []).indexOf(id);
  const rows = [...data.items].sort((a, b) => (rank(a.productId) < 0 ? 99 : rank(a.productId)) - (rank(b.productId) < 0 ? 99 : rank(b.productId)));
  const best = data.bestSellers?.[0];
  const top = data.highestRevenue?.[0];
  const low = data.items.length > 1 ? data.lowestVolume?.[0] : undefined;
  return (
    <>
      <div className="panel-body">
        <Figures
          items={[
            // Audit (3.2.4): with unmatched lines the headline figures are all sales, said so.
            { label: data.unmatched ? 'Units sold, all sales' : 'Units sold', value: plain(data.totalQty) },
            { label: data.unmatched ? 'Sales revenue, all sales' : 'Sales revenue', value: naira(data.totalRevenue) },
            ...(data.unmatched ? [{ label: 'Of which matched to recipes', value: naira(data.matchedRevenue) }] : []),
            { label: 'Products sold', value: data.items.length },
          ]}
        />
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Product</th><th className="num">Units sold</th><th className="num">Revenue</th><th className="num">Share of revenue</th><th className="num">Average price charged</th></tr></thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.productId}>
                <td>
                  {i.name}{' '}
                  {i.productId === best && <span className="badge good">Best seller</span>}{' '}
                  {i.productId === top && <span className="badge good">Highest revenue</span>}{' '}
                  {i.productId === low && <span className="badge warn">Lowest volume</span>}
                  {!i.reviewed && <div className="small muted">Sales not yet reviewed</div>}
                </td>
                <td className="num">{plain(i.qtySold)}</td>
                <td className="num">{naira(i.revenue)}</td>
                <td className="num">{pct(i.revenueSharePct)}</td>
                <td className="num">{naira(i.averagePrice)}</td>
              </tr>
            ))}
            {data.unmatched && (
              <tr>
                <td><em>Not matched to a recipe</em><div className="small muted">{data.unmatched.lines} sales line{data.unmatched.lines === 1 ? '' : 's'}; match them on the Sales tab</div></td>
                <td className="num">{plain(data.unmatched.qtySold)}</td>
                <td className="num">{naira(data.unmatched.revenue)}</td>
                <td className="num">{pct(data.unmatched.revenueSharePct)}</td>
                <td className="num muted">—</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="panel-body"><p className="small muted">Actual sales as submitted for {range ? `${monthLabel(data.period)} to ${monthLabel(data.toPeriod)}` : 'the month'}, not projections.</p></div>
    </>
  );
}

export function ContributionTable({ data }: { data: Contribution }) {
  if (data.items.length === 0) return <div className="panel-body"><Unavailable>No matched sales for this month.</Unavailable></div>;
  const order = data.rankings.highestTotalContribution;
  const rows = [...data.items].sort((a, b) => (order.indexOf(a.productId) < 0 ? 99 : order.indexOf(a.productId)) - (order.indexOf(b.productId) < 0 ? 99 : order.indexOf(b.productId)));
  const topTotal = data.rankings.highestTotalContribution[0];
  const topUnit = data.rankings.highestContributionPerUnit[0];
  const lowUnit = data.items.length > 1 ? data.rankings.lowestContributionPerUnit[0] : undefined;
  const topRevenue = data.rankings.highestRevenue[0];
  return (
    <>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr><th>Product</th><th className="num">Units sold</th><th className="num">Revenue</th><th className="num">Price charged</th><th className="num">Direct cost per unit</th><th className="num">Contribution per unit</th><th className="num">Total contribution</th><th className="num">Contribution margin</th></tr>
          </thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.productId}>
                <td>
                  {i.name}{' '}
                  {i.productId === topTotal && <span className="badge good">Highest total</span>}{' '}
                  {i.productId === topUnit && <span className="badge good">Highest per unit</span>}{' '}
                  {i.productId === lowUnit && <span className="badge warn">Lowest per unit</span>}
                </td>
                <td className="num">{plain(i.qtySold)}</td>
                <td className="num">{naira(i.revenue)}</td>
                {i.error ? (
                  <td colSpan={5} className="small"><Status value="stale" label={i.error} /></td>
                ) : (
                  <>
                    <td className="num">{naira(i.averagePrice)}</td>
                    <td className="num">
                      {naira(i.variableCost)}
                      {i.costSource === 'draft'
                        ? <div><span className="badge warn" title="This product's costing has not been approved yet">Draft cost</span></div>
                        : i.costVersion ? <div className="small muted">Approved v{i.costVersion}</div> : null}
                    </td>
                    <td className="num" style={i.contributionPerUnit?.startsWith('-') ? { color: 'var(--loss)', fontWeight: 600 } : undefined}>{naira(i.contributionPerUnit)}</td>
                    <td className="num" style={i.totalContribution?.startsWith('-') ? { color: 'var(--loss)', fontWeight: 600 } : undefined}>{naira(i.totalContribution)}</td>
                    <td className="num">{pct(i.contributionMarginPct)}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel-body stack-sm">
        {topRevenue && topTotal && topRevenue !== topTotal && (
          <Banner tone="info">The product with the highest revenue is not the one with the highest contribution. High sales do not by themselves mean high profit.</Banner>
        )}
        {data.negativeContribution.length > 0 && <Banner tone="error">{data.negativeContribution.length} product{data.negativeContribution.length === 1 ? ' sells' : 's sell'} below direct cost. Every sale adds to the loss.</Banner>}
        <p className="small muted">Contribution is price less direct cost, before overhead. It is not net profit. {data.costBasisNote}</p>
      </div>
    </>
  );
}

export function BreakEvenFigures({ data }: { data: BreakEven }) {
  if (data.error) {
    return (
      <div className="stack-sm">
        <Figures items={[{ label: 'Fixed costs for the month', value: naira(data.fixedCosts) }]} />
        <Unavailable>{data.error}.</Unavailable>
      </div>
    );
  }
  const noContribution = data.warnings?.includes('NON_POSITIVE_CONTRIBUTION');
  const unclassified = data.unclassifiedExpenses && data.unclassifiedExpenses.count > 0 ? data.unclassifiedExpenses : null;
  return (
    <div className="stack-sm">
      {unclassified && (
        <Banner tone="warn">
          {unclassified.count} expense{unclassified.count === 1 ? '' : 's'} for this month ({naira(unclassified.total)}) {unclassified.count === 1 ? 'is' : 'are'} not yet marked fixed or variable, so {unclassified.count === 1 ? 'it is' : 'they are'} left out of fixed costs below. Classify {unclassified.count === 1 ? 'it' : 'them'} on the Overhead tab.
        </Banner>
      )}
      <Figures
        items={[
          { label: 'Fixed costs for the month', value: naira(data.fixedCosts) },
          { label: 'Selling price per unit', value: naira(data.price) },
          { label: 'Variable cost per unit', value: naira(data.variableCost) },
          { label: 'Contribution per unit', value: <span style={noContribution ? { color: 'var(--loss)' } : undefined}>{naira(data.contributionPerUnit)}</span> },
          ...(noContribution ? [] : [
            { label: 'Break-even quantity', value: `${plain(data.breakEvenQuantity)} units` },
            { label: 'Break-even revenue', value: naira(data.breakEvenRevenue) },
          ]),
          ...(data.qtySold ? [{ label: 'Sold this month', value: `${plain(data.qtySold)} units` }] : []),
        ]}
      />
      {noContribution && (
        <Banner tone="error">The selling price does not cover the variable cost, so no amount of sales breaks even. Raise the price or reduce the cost.</Banner>
      )}
      {data.sources && (
        <p className="small muted">
          Price: {SOURCE[data.sources.price ?? ''] ?? '—'}. Variable cost: {SOURCE[data.sources.variableCost ?? ''] ?? '—'}. Fixed costs: {SOURCE[data.sources.fixedCosts ?? ''] ?? '—'}.
          {' '}Fixed costs already hold the overhead expenses, so overhead is not added a second time.
        </p>
      )}
    </div>
  );
}

export function MenuCounts({ counts }: { counts: Record<MenuClass, number> }) {
  return <Figures items={MENU_CLASSES.map((c) => ({ label: c.title, value: counts[c.key] ?? 0 }))} />;
}

/** The frozen menu engineering table used in reports; the live tab has its own editable version. */
export function MenuEngineeringTable({ data }: { data: MenuEngineering }) {
  if (data.items.length === 0) return <div className="panel-body"><Unavailable>No reviewed, costed sales for this month, so nothing can be classified.</Unavailable></div>;
  return (
    <>
      <div className="panel-body"><MenuCounts counts={data.counts} /></div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Product</th><th className="num">Units sold</th><th className="num">Revenue</th><th className="num">Contribution per unit</th><th className="num">Total contribution</th><th>Class</th><th>Observation</th></tr></thead>
          <tbody>
            {data.items.map((i) => {
              const c = MENU_CLASSES.find((x) => x.key === i.class)!;
              return (
                <tr key={i.id}>
                  <td>{i.name}</td>
                  <td className="num">{plain(i.qtySold)}</td>
                  <td className="num">{naira(i.revenue)}</td>
                  <td className="num">{naira(i.contributionPerUnit)}</td>
                  <td className="num">{naira(i.totalContribution)}</td>
                  <td><strong>{c.one}</strong><div className="small muted">{c.meaning}</div></td>
                  <td className="small" style={{ maxWidth: 320 }}>{i.observation ?? <span className="muted">{c.action}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="panel-body stack-sm">
        {data.skipped.length > 0 && <p className="small muted">Not classified: {data.skipped.map((s) => `${s.name ?? 'Unnamed'} (${s.reason.toLowerCase()})`).join('; ')}.</p>}
        <p className="small muted">{data.rule} Averages: {plain(data.averageQty)} units and {naira(data.averageContribution)} per unit.</p>
      </div>
    </>
  );
}

/** The six sections of spec 3.6.2, each saying plainly when its data is missing. */
export function DashboardSections({ d }: { d: Dashboard }) {
  const be = d.breakEven;
  return (
    <div className="grid-2" style={{ alignItems: 'start' }}>
      <section className="panel">
        <div className="panel-head"><h3>Business overview</h3></div>
        <div className="panel-body">
          <Figures
            items={[
              { label: 'Menu products', value: d.overview.products },
              { label: 'Products costed', value: d.overview.productsCosted },
              { label: 'With approved costing', value: d.overview.productsWithApprovedPrices },
              { label: d.sales.unmatchedSalesLines ? 'Revenue for the month, all sales' : 'Revenue for the month', value: d.overview.totalRevenue ? naira(d.overview.totalRevenue) : 'No sales yet' },
            ]}
          />
          {d.overview.productsWithApprovedPrices < d.overview.productsCosted && (
            <p className="small muted">A costed recipe counts as approved once a consultant opens it and chooses Approve costing.</p>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h3>Costing and pricing</h3></div>
        <div className="panel-body stack-sm">
          <Figures
            items={[
              { label: 'Direct cost, one of each', value: naira(d.costingPricing.totalDirectCost) },
              { label: 'Priced below the recommended price', value: <span style={d.costingPricing.belowRecommended.length ? { color: 'var(--loss)' } : undefined}>{d.costingPricing.belowRecommended.length}</span> },
              { label: 'Selling at or below direct cost', value: <span style={d.costingPricing.lowOrNegativeContribution.length ? { color: 'var(--loss)' } : undefined}>{d.costingPricing.lowOrNegativeContribution.length}</span> },
            ]}
          />
          {d.costingPricing.belowRecommended.length > 0 && (
            <p className="small">Below recommended: {d.costingPricing.belowRecommended.map((p) => `${p.name} (${naira(p.currentPrice, 0)} against ${naira(p.suggestedPrice, 0)})`).join('; ')}.</p>
          )}
          {d.costingPricing.prices.length === 0 && <Unavailable>No product has a calculated price yet.</Unavailable>}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h3>Sales performance</h3><Status value="active" label="Actual sales" /></div>
        <div className="panel-body stack-sm">
          {d.sales.available ? (
            <Figures
              items={[
                { label: d.sales.unmatchedSalesLines ? 'Sales revenue, all sales' : 'Sales revenue', value: naira(d.sales.totalRevenue) },
                { label: d.sales.unmatchedSalesLines ? 'Units sold, all sales' : 'Units sold', value: plain(d.sales.totalQty) },
                { label: 'Best seller', value: names(d.sales.bestSeller ? [d.sales.bestSeller] : []) },
                { label: 'Highest revenue', value: names(d.sales.topRevenue ? [d.sales.topRevenue] : []) },
                { label: 'Lowest selling', value: names(d.sales.lowestSelling) },
              ]}
            />
          ) : (
            <Unavailable>{d.sales.reason ?? 'No sales recorded for this month.'}</Unavailable>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h3>Profitability</h3><Status value={d.dataStatus?.costing === 'approved' ? 'approved' : 'pending'} label={COSTING_BASIS[d.dataStatus?.costing ?? 'current'] ?? COSTING_BASIS.current} /></div>
        <div className="panel-body stack-sm">
          {d.profitability.available ? (
            <>
              <Figures
                items={[
                  { label: 'Total contribution', value: naira(d.profitability.totalContribution) },
                  { label: 'Average contribution margin', value: pct(d.profitability.averageContributionMarginPct) },
                  { label: 'Highest contribution', value: names(d.profitability.highestContribution) },
                  { label: 'Lowest contribution', value: names(d.profitability.lowestContribution) },
                  { label: 'Negative contribution', value: <span style={d.profitability.negativeContribution?.length ? { color: 'var(--loss)' } : undefined}>{d.profitability.negativeContribution?.length ? names(d.profitability.negativeContribution) : 'None'}</span> },
                ]}
              />
              <p className="small muted">{d.profitability.note}</p>
            </>
          ) : (
            <Unavailable>{d.profitability.reason}.</Unavailable>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head"><h3>Break-even{be.scope === 'product' && be.name ? `: ${be.name}` : ''}</h3></div>
        <div className="panel-body"><BreakEvenFigures data={be} /></div>
      </section>

      <section className="panel">
        <div className="panel-head"><h3>Menu engineering</h3></div>
        <div className="panel-body stack-sm">
          {d.menuEngineering.available && d.menuEngineering.counts ? <MenuCounts counts={d.menuEngineering.counts} /> : <Unavailable>{d.menuEngineering.reason}.</Unavailable>}
          {d.menuEngineering.skipped > 0 && <p className="small muted">{d.menuEngineering.skipped} product{d.menuEngineering.skipped === 1 ? ' is' : 's are'} left unclassified until sales are reviewed and costs calculated.</p>}
        </div>
      </section>
    </div>
  );
}
