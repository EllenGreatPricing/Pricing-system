import { counted, date, dateTime, humanize, monthLabel, naira, pct, plain, rateAsPct } from '../lib/format';
import { costingSections, reportTypeLabel, type CostingSections } from '../lib/reports';
import { Banner, Status } from './ui';
import { PriceBar } from './PriceBar';
import { BreakEvenFigures, ContributionTable, DashboardSections, MenuEngineeringTable, SalesPerformanceTable } from './AnalysisBlocks';

type Line = { ingredient: string; qty: string; unit: string; line_cost: string | null };
type Recipe = {
  id: string;
  name: string;
  category: string | null;
  expected_output: string;
  expected_saleable_output: string;
  output_unit: string | null;
  /** What the production output is measured in. Reports frozen earlier have only output_unit, for both. */
  production_unit?: string | null;
  portion_size: string | null;
  version_no: number;
  ingredient_cost: string | null;
  packaging_cost: string | null;
  labour_cost: string | null;
  other_cost: string | null;
  batch_direct_cost: string | null;
  direct_cost_per_unit: string | null;
  target_margin: string | null;
  suggested_price: string | null;
  rounded_price: string | null;
  current_price: string | null;
  evaluated_price_type: string | null;
  evaluated_price: string | null;
  overhead_rate: string | null;
  overhead_amount: string | null;
  total_cost: string | null;
  profit: string | null;
  actual_margin_pct: string | null;
  food_cost_pct: string | null;
  profitability_status: string | null;
  // Verdict at today's selling price; absent on reports frozen before these fields existed.
  current_total_cost?: string | null;
  current_profit?: string | null;
  current_margin_pct?: string | null;
  current_status?: string | null;
  proposed_price?: string | null;
  packaging_cost_pct?: string | null;
  overhead_pct?: string | null;
  direct_cost_pct?: string | null;
  total_cost_pct?: string | null;
  margin_status?: string | null;
  // L14: absent on reports frozen before it existed.
  costing_status?: 'approved' | 'approved_changed' | 'draft';
  lines: Line[];
  competitors: {
    count: number; average: string | null; low: string | null; high: string | null;
    // Absent on reports frozen before they were kept.
    records?: { competitor: string; product: string; price: string; portion_size: string | null; location: string | null; observed_on: string | null; include_in_average: boolean; comparable: boolean; exclusion_reason: string | null }[];
    comparison?: { kind: string; price: string | null; difference: string | null; differencePct: string | null; position: 'below' | 'at' | 'above' | null }[];
  } | null;
};
type Ingredient = {
  name: string; category: string | null; supplier: string | null; purchase_unit: string | null; pack_count: string | null; qty_per_pack: string | null;
  standard_unit: string | null; price: string | null; price_date: string | null; purchased_std_qty: string | null; cost_per_standard_unit: string | null;
  yield_pct: string | null; yield_method: string | null; usable_unit_cost: string | null; custom_unit: string | null; custom_unit_qty: string | null; custom_unit_content: string | null;
};
type Overhead = {
  method: string; assessment_period: string; assumptions: string | null; effective_from: string | null;
  rate?: string; total_overhead?: string; total_revenue?: string; approved_at?: string | null;
  months?: { period: string; overhead: string; revenue: string | null }[];
  expenses?: { description: string; category: string | null; frequency: string; monthly_amount: string; months: number; total: string }[];
  expensesChanged?: boolean;
};
type Snapshot = {
  generatedAt?: string;
  engineVersion?: string;
  business?: { business_name: string; client_name: string; reg_number: string | null };
  overheadRate?: string | null;
  recipes?: Recipe[];
  warnings?: string[];
  reportType?: string;
  period?: string | null;
  observations?: string | null;
  overhead?: Overhead | null;
  ingredients?: Ingredient[];
  layout?: number;
  analysis?: Record<string, any>;
};

/** L14: whether a product's costing was approved as it stands when the report was frozen. */
function CostingTag({ s }: { s: Recipe['costing_status'] }) {
  if (!s) return null;
  return s === 'approved' ? <Status value="approved" label="Costing approved" />
    : s === 'approved_changed' ? <Status value="pending" label="Changed since approval" />
      : <Status value="draft" label="Draft costing" />;
}

/** What a Phase 3 report's costs rest on (spec 3.3.2, 3.6.4); 'current' is for reports frozen before approved costs were used. */
const DATA_USED: Record<string, string> = {
  approved: 'Actual sales submitted for the month, with the approved costing',
  mixed: 'Actual sales submitted for the month, with the approved costing (draft costing where a product is not yet approved, marked as such)',
  draft: 'Actual sales submitted for the month, with draft costing (not yet approved)',
  current: 'Actual sales submitted for the month, with the costing current when this report was prepared',
};

const OUR_PRICE: Record<string, string> = { current: 'Current price', suggested: 'Suggested price', proposed: 'Proposed price' };
const YIELD_BASIS: Record<string, string> = { measured: 'Measured', estimated: 'Estimated' };
const frequency = (f: string) => (f === 'one_off' ? 'One-off' : f === 'monthly' ? 'This month only' : humanize(f));
const signed = (v: string, show: (x: string) => string) => `${v.startsWith('-') ? '' : '+'}${show(v)}`;

const MARGIN: Record<string, string> = { target_achieved: 'Target margin achieved', above_target: 'Margin above target', below_target: 'Margin below target' };

const PRINT_CSS = `
@media print {
  @page { margin: 14mm; }
  body { background: var(--white); }
  .tabs, .btn, .toasts { display: none !important; }
  .main { padding: 0 !important; }
  .panel { break-inside: avoid; }
  .print-only { display: block !important; }
  .reports-grid > :first-child { display: none !important; }
  .reports-grid { display: block !important; }
  .report-recipe { break-inside: avoid; }
  .pricebar-seg { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .pricebar-legend i { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  a { color: inherit; text-decoration: none; }
}`;

/** A frozen report snapshot (reports.content / versions.snapshot). Never recalculates. */
export function ReportContent({ content, title }: { content: any; title?: string }) {
  const c = (content ?? {}) as Snapshot;
  // A Phase 3 report shows its analysis; the costing it was built on stays in the snapshot for traceability.
  const a = c.analysis;
  const recipes = a ? [] : c.recipes ?? [];
  const sec = costingSections(c.reportType, c.layout);
  const priced = sec.pricing || sec.profitability;
  const hasToday = recipes.some((r) => r.current_price && r.current_status);

  return (
    <article className="stack">
      <style>{PRINT_CSS}</style>
      {title && <h2 className="print-only" style={{ display: 'none' }}>{title}</h2>}

      <section className="panel">
        <div className="panel-body">
          <dl className="kv">
            {c.business && (
              <>
                <dt>Business</dt>
                <dd>{c.business.business_name}{c.business.reg_number ? ` (reg. ${c.business.reg_number})` : ''}</dd>
                <dt>Owner</dt>
                <dd>{c.business.client_name}</dd>
              </>
            )}
            {c.reportType && (<><dt>Report</dt><dd>{reportTypeLabel(c.reportType)}</dd></>)}
            {c.period && (<><dt>Period</dt><dd>{monthLabel(c.period)}</dd></>)}
            <dt>Overhead recovery rate</dt>
            <dd>
              {c.overheadRate ? rateAsPct(c.overheadRate) + ' of selling price' : 'Not set'}
              {/* Spec 2.10.3: a projected rate is never presented as a recorded one. */}
              {c.overhead && <> <Status value={c.overhead.method === 'projected' ? 'pending' : 'active'} label={c.overhead.method === 'projected' ? 'Projected figures' : 'Historical figures'} /></>}
              {c.overhead?.effective_from && <span className="muted small"> from {date(c.overhead.effective_from)}</span>}
            </dd>
            {a && (<><dt>Data used</dt><dd>{DATA_USED[(c as { dataStatus?: { costing?: string } }).dataStatus?.costing ?? 'current'] ?? DATA_USED.current}</dd></>)}
            <dt>Figures as at</dt>
            <dd>{dateTime(c.generatedAt)}</dd>
            <dt>Calculation version</dt>
            <dd>{c.engineVersion ?? '—'}</dd>
          </dl>
        </div>
      </section>

      {c.warnings && c.warnings.length > 0 && (
        <Banner tone="warn">
          {a ? 'These products were still being costed and are left out of this analysis:' : 'Some figures were not up to date when this report was prepared:'}
          <ul>{c.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </Banner>
      )}

      {c.observations && (
        <section className="panel">
          <div className="panel-head"><h3>Observations and recommendations</h3></div>
          <div className="panel-body"><p style={{ whiteSpace: 'pre-wrap', maxWidth: '68ch' }}>{c.observations}</p></div>
        </section>
      )}

      {a?.dashboard && <DashboardSections d={a.dashboard} />}
      {a?.salesPerformance && <section className="panel"><div className="panel-head"><h3>Sales performance</h3></div><SalesPerformanceTable data={a.salesPerformance} /></section>}
      {a?.contribution && <section className="panel"><div className="panel-head"><h3>Product profitability</h3></div><ContributionTable data={a.contribution} /></section>}
      {a?.breakEven && <section className="panel"><div className="panel-head"><h3>Break-even analysis</h3></div><div className="panel-body"><BreakEvenFigures data={a.breakEven} /></div></section>}
      {a?.menuEngineering && <section className="panel"><div className="panel-head"><h3>Menu engineering</h3></div><MenuEngineeringTable data={a.menuEngineering} /></section>}

      {a ? null : recipes.length === 0 ? (
        <p className="muted">This report has no products.</p>
      ) : (
        <>
          <section className="panel">
            <div className="panel-head"><h3>Summary</h3></div>
            <div className="table-wrap">
              {priced ? (
                <table className="table report-summary">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th className="num">Direct cost per unit</th>
                      {hasToday && <th className="num">You charge today</th>}
                      {hasToday && <th>Result today</th>}
                      <th className="num">Assessed price</th>
                      <th className="num">Margin</th>
                      <th>Result at assessed price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recipes.map((r) => (
                      <tr key={r.id}>
                        <td><a href={`#recipe-${r.id}`}>{r.name}</a>{r.costing_status && r.costing_status !== 'approved' && <> <CostingTag s={r.costing_status} /></>}</td>
                        <td className="num">{naira(r.direct_cost_per_unit)}</td>
                        {hasToday && <td className="num">{naira(r.current_price)}</td>}
                        {hasToday && <td>{r.current_status ? <Status value={r.current_status} label={r.current_profit?.startsWith('-') ? `Loses ${naira(r.current_profit.slice(1))}` : `Earns ${naira(r.current_profit)}`} /> : <span className="muted">—</span>}</td>}
                        <td className="num">{naira(r.evaluated_price)}</td>
                        <td className="num">{pct(r.actual_margin_pct)}</td>
                        <td><Status value={r.profitability_status} label={r.profitability_status ? undefined : 'Not priced'} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                // A costing report stops at cost; prices and results belong to the pricing and profitability reports.
                <table className="table report-summary">
                  <thead><tr><th>Product</th><th className="num">Batch direct cost</th><th className="num">Saleable output</th><th className="num">Direct cost per unit</th></tr></thead>
                  <tbody>
                    {recipes.map((r) => (
                      <tr key={r.id}>
                        <td><a href={`#recipe-${r.id}`}>{r.name}</a>{r.costing_status && r.costing_status !== 'approved' && <> <CostingTag s={r.costing_status} /></>}</td>
                        <td className="num">{naira(r.batch_direct_cost)}</td>
                        <td className="num">{plain(r.expected_saleable_output)} {r.output_unit ?? ''}</td>
                        <td className="num">{naira(r.direct_cost_per_unit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          {recipes.map((r) => <RecipeSection key={r.id} r={r} sec={sec} />)}
        </>
      )}

      {!a && sec.overhead && <OverheadSection o={c.overhead ?? null} rate={c.overheadRate} />}
      {!a && sec.ingredients && c.ingredients && <IngredientSection items={c.ingredients} />}
    </article>
  );
}

/** Spec 2.10.2 "Overhead": expenses, period, basis, assumptions and the resulting rate. */
function OverheadSection({ o, rate }: { o: Overhead | null; rate: string | null | undefined }) {
  const projected = o?.method === 'projected';
  return (
    <section className="panel report-recipe">
      <div className="panel-head"><h3>Overhead</h3>{o && <Status value={projected ? 'pending' : 'active'} label={projected ? 'Projected figures' : 'Historical figures'} />}</div>
      <div className="panel-body stack">
        {!o ? <p className="muted">No overhead recovery rate had been approved.</p> : (
          <>
            <dl className="kv">
              <dt>Assessment period</dt>
              <dd>{projected ? 'One projected month' : o.assessment_period.split('..').map((p) => monthLabel(p)).join(' to ')}</dd>
              {o.total_overhead && (<><dt>Total overhead</dt><dd>{naira(o.total_overhead)}</dd></>)}
              {o.total_revenue && (<><dt>{projected ? 'Projected revenue' : 'Total revenue'}</dt><dd>{naira(o.total_revenue)}</dd></>)}
              <dt>Overhead recovery rate</dt><dd>{rateAsPct(rate ?? o.rate ?? null)} of selling price</dd>
              {o.approved_at && (<><dt>Approved</dt><dd>{date(o.approved_at)}</dd></>)}
              {o.assumptions && (<><dt>Assumptions</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{o.assumptions}</dd></>)}
            </dl>
            {o.months && o.months.length > 1 && (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Month</th><th className="num">Overhead</th><th className="num">Revenue</th></tr></thead>
                  <tbody>{o.months.map((m) => <tr key={m.period}><td>{monthLabel(m.period)}</td><td className="num">{naira(m.overhead)}</td><td className="num">{naira(m.revenue)}</td></tr>)}</tbody>
                </table>
              </div>
            )}
            {o.expenses && o.expenses.length > 0 && (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Operating expense</th><th>Frequency</th><th className="num">Per month</th><th className="num">Months</th><th className="num">In the period</th></tr></thead>
                  <tbody>
                    {o.expenses.map((e, i) => (
                      <tr key={i}>
                        <td>{e.description}{e.category && <div className="muted small">{e.category}</div>}</td>
                        <td>{frequency(e.frequency)}</td>
                        <td className="num">{naira(e.monthly_amount)}</td>
                        <td className="num">{e.months}</td>
                        <td className="num">{naira(e.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {o.expensesChanged && <Banner tone="warn">The expenses for this period have changed since the rate was approved. The rate still uses the totals above, as approved, until it is recalculated and approved again.</Banner>}
            <p className="muted small">Overhead = total overhead ÷ total revenue for the period. It is recovered as a share of each selling price and is not added again after pricing.</p>
          </>
        )}
      </div>
    </section>
  );
}

/** Spec 2.10.2 "Ingredient costing": purchase, conversion, yield and usable unit cost. */
function IngredientSection({ items }: { items: Ingredient[] }) {
  return (
    <section className="panel">
      <div className="panel-head"><h3>Ingredient costing</h3></div>
      {items.length === 0 ? <div className="panel-body"><p className="muted">No ingredients were recorded.</p></div> : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Ingredient</th><th>Bought as</th><th className="num">Price paid</th><th className="num">Quantity bought</th><th className="num">Cost per unit</th><th>Yield</th><th className="num">Usable unit cost</th></tr>
              </thead>
              <tbody>
                {items.map((i, n) => (
                  <tr key={n}>
                    <td>{i.name}{(i.supplier || i.category) && <div className="muted small">{[i.supplier, i.category].filter(Boolean).join(' · ')}</div>}</td>
                    <td>
                      {plain(i.pack_count)} × {plain(i.qty_per_pack, 3)} {i.purchase_unit}
                      {i.custom_unit && <div className="muted small">1 {i.custom_unit} = {plain(i.custom_unit_qty, 3)} {i.custom_unit_content}</div>}
                    </td>
                    <td className="num">{naira(i.price)}{i.price_date && <div className="muted small">{date(i.price_date)}</div>}</td>
                    <td className="num">{plain(i.purchased_std_qty, 3)} {i.standard_unit}</td>
                    <td className="num">{naira(i.cost_per_standard_unit, 4)} / {i.standard_unit ?? 'unit'}</td>
                    <td>{i.yield_pct ? <>{pct(i.yield_pct)} usable <div className="muted small">{YIELD_BASIS[i.yield_method ?? ''] ?? 'Not stated'}</div></> : 'No loss'}</td>
                    <td className="num">{naira(i.usable_unit_cost, 4)} / {i.standard_unit ?? 'unit'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="panel-body"><p className="muted small">Usable unit cost is the cost of each unit that ends up in the dish, after trimming and cooking loss. Estimated yields have not been measured in the kitchen.</p></div>
        </>
      )}
    </section>
  );
}

function CompetitorBlock({ c }: { c: NonNullable<Recipe['competitors']> }) {
  const cmp = (c.comparison ?? []).filter((x) => x.price !== null);
  if (!c.records?.length && !c.count) return null;
  return (
    <div className="stack-sm">
      <h4>Competitor benchmarking</h4>
      <p className="small">
        {c.count > 0
          ? `${c.count} comparable price${c.count === 1 ? '' : 's'} in the average: average ${naira(c.average)}, lowest ${naira(c.low)}, highest ${naira(c.high)}.`
          : 'No comparable competitor price is included in the average.'}
      </p>
      {c.records && c.records.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Competitor</th><th>Product</th><th>Portion</th><th className="num">Price</th><th>Observed</th><th>In the average</th></tr></thead>
            <tbody>
              {c.records.map((x, i) => (
                <tr key={i}>
                  <td>{x.competitor}{x.location && <div className="muted small">{x.location}</div>}</td>
                  <td>{x.product}</td>
                  <td>{x.portion_size ?? '—'}</td>
                  <td className="num">{naira(x.price)}</td>
                  <td>{x.observed_on ? date(x.observed_on) : '—'}</td>
                  <td>{x.include_in_average && x.comparable !== false ? 'Yes' : <span className="muted">No{x.exclusion_reason ? `: ${x.exclusion_reason}` : x.comparable === false ? ': not comparable' : ''}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cmp.length > 0 && c.average && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Our price</th><th className="num">Price</th><th className="num">Against the average</th><th>Position</th></tr></thead>
            <tbody>
              {cmp.map((x) => (
                <tr key={x.kind}>
                  <td>{OUR_PRICE[x.kind] ?? humanize(x.kind)}</td>
                  <td className="num">{naira(x.price)}</td>
                  <td className="num">{x.difference === null ? '—' : `${signed(x.difference, naira)} (${signed(x.differencePct!, pct)})`}</td>
                  <td>{x.position === null ? '—' : x.position === 'at' ? 'At the average' : `${x.position === 'below' ? 'Below' : 'Above'} the average`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">Competitor prices are a reference for judgement. They never change the suggested price.</p>
    </div>
  );
}

function RecipeSection({ r, sec }: { r: Recipe; sec: CostingSections }) {
  const unit = r.output_unit ?? 'unit';
  const made = r.production_unit ?? unit;
  const priced = sec.pricing || sec.profitability;
  return (
    <section className="panel report-recipe" id={`recipe-${r.id}`}>
      <div className="panel-head">
        <div>
          <h3>{r.name}</h3>
          <p className="muted small">
            {[r.category, r.portion_size && `Portion ${r.portion_size}`, `Makes ${counted(r.expected_output, made)}, ${made === unit ? plain(r.expected_saleable_output) : counted(r.expected_saleable_output, unit)} saleable`].filter(Boolean).join('. ')}
          </p>
        </div>
        <div className="row">
          <CostingTag s={r.costing_status} />
          {priced && <Status value={r.profitability_status} label={r.profitability_status ? undefined : 'Not priced'} />}
          {priced && r.margin_status && r.profitability_status === 'profit' && <Status value={r.margin_status} label={MARGIN[r.margin_status]} />}
        </div>
      </div>
      <div className="panel-body stack">
        {priced && (r.evaluated_price ? (
          <PriceBar
            price={r.evaluated_price}
            direct={r.direct_cost_per_unit}
            overhead={r.overhead_amount}
            profit={r.profit}
            margin={r.actual_margin_pct}
            label={`${humanize(r.evaluated_price_type)} price per ${unit}`}
          />
        ) : (
          <p className="muted">No price was set for this product.</p>
        ))}
        {priced && r.current_price && r.current_profit && r.evaluated_price_type !== 'current' && (
          <Banner tone={r.current_profit.startsWith('-') ? 'error' : 'ok'}>
            At the {naira(r.current_price)} charged today, each {unit}{' '}
            {r.current_profit.startsWith('-') ? `loses ${naira(r.current_profit.slice(1))}` : `earns ${naira(r.current_profit)}`}
            {r.current_margin_pct ? ` (${pct(r.current_margin_pct)} margin)` : ''}.
          </Banner>
        )}

        <div className={priced && sec.costing ? 'grid-2' : undefined}>
          {priced && (
            <dl className="kv">
              {sec.pricing && (
                <>
                  <dt>Target profit margin</dt><dd>{rateAsPct(r.target_margin)}</dd>
                  <dt>Suggested price</dt><dd>{naira(r.suggested_price)}</dd>
                  <dt>Rounded price</dt><dd>{naira(r.rounded_price)}</dd>
                  <dt>Current price</dt><dd>{naira(r.current_price)}</dd>
                  {r.proposed_price && (<><dt>Proposed price</dt><dd>{naira(r.proposed_price)}</dd></>)}
                  <dt>Allocated overhead</dt><dd>{naira(r.overhead_amount)}</dd>
                </>
              )}
              {sec.profitability && (
                <>
                  <dt>Total cost per unit</dt><dd>{naira(r.total_cost)}</dd>
                  <dt>{r.profit?.startsWith('-') ? 'Loss' : 'Profit'}</dt><dd>{naira(r.profit?.startsWith('-') ? r.profit.slice(1) : r.profit)}</dd>
                  <dt>Actual margin</dt><dd>{pct(r.actual_margin_pct)}</dd>
                  <dt>Food cost</dt><dd>{pct(r.food_cost_pct)} of price</dd>
                  {r.total_cost_pct && (
                    <>
                      <dt>Packaging cost</dt><dd>{pct(r.packaging_cost_pct)} of price</dd>
                      <dt>Direct cost</dt><dd>{pct(r.direct_cost_pct)} of price</dd>
                      <dt>Overhead</dt><dd>{pct(r.overhead_pct)} of price</dd>
                      <dt>Total cost</dt><dd>{pct(r.total_cost_pct)} of price</dd>
                    </>
                  )}
                </>
              )}
            </dl>
          )}
          {sec.costing && (
            <dl className="kv">
              <dt>Ingredients per batch</dt><dd>{naira(r.ingredient_cost)}</dd>
              <dt>Packaging</dt><dd>{naira(r.packaging_cost)}</dd>
              <dt>Direct labour</dt><dd>{naira(r.labour_cost)}</dd>
              <dt>Other direct costs</dt><dd>{naira(r.other_cost)}</dd>
              <dt>Batch direct cost</dt><dd>{naira(r.batch_direct_cost)}</dd>
              <dt>Expected output</dt><dd>{plain(r.expected_output)} {made}</dd>
              <dt>Expected saleable output</dt><dd>{plain(r.expected_saleable_output)} {unit}</dd>
              <dt>Direct cost per saleable unit</dt><dd>{naira(r.direct_cost_per_unit)}</dd>
            </dl>
          )}
        </div>

        {sec.costing && r.lines.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Ingredient</th>
                  <th className="num">Quantity</th>
                  <th className="num">Cost per batch</th>
                </tr>
              </thead>
              <tbody>
                {r.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.ingredient}</td>
                    <td className="num">{plain(l.qty, 3)} {l.unit}</td>
                    <td className="num">{naira(l.line_cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {sec.competitors && r.competitors && <CompetitorBlock c={r.competitors} />}
      </div>
    </section>
  );
}
