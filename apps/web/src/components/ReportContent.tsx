import { date, dateTime, humanize, monthLabel, naira, pct, plain, rateAsPct } from '../lib/format';
import { reportTypeLabel } from '../lib/reports';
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
  competitors: { count: number; average: string | null; low: string | null; high: string | null } | null;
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
  overhead?: { method: string; assessment_period: string; assumptions: string | null; effective_from: string | null } | null;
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
            </div>
          </section>

          {recipes.map((r) => <RecipeSection key={r.id} r={r} />)}
        </>
      )}
    </article>
  );
}

function RecipeSection({ r }: { r: Recipe }) {
  const unit = r.output_unit ?? 'unit';
  return (
    <section className="panel report-recipe" id={`recipe-${r.id}`}>
      <div className="panel-head">
        <div>
          <h3>{r.name}</h3>
          <p className="muted small">
            {[r.category, r.portion_size && `Portion ${r.portion_size}`, `Makes ${plain(r.expected_output)} ${String(r.expected_output).replace(/\.0+$/, "") === "1" || unit.endsWith("s") ? unit : unit + "s"}, ${plain(r.expected_saleable_output)} saleable`].filter(Boolean).join('. ')}
          </p>
        </div>
        <div className="row">
          <CostingTag s={r.costing_status} />
          <Status value={r.profitability_status} label={r.profitability_status ? undefined : 'Not priced'} />
          {r.margin_status && r.profitability_status === 'profit' && <Status value={r.margin_status} label={MARGIN[r.margin_status]} />}
        </div>
      </div>
      <div className="panel-body stack">
        {r.evaluated_price ? (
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
        )}
        {r.current_price && r.current_profit && r.evaluated_price_type !== 'current' && (
          <Banner tone={r.current_profit.startsWith('-') ? 'error' : 'ok'}>
            At the {naira(r.current_price)} charged today, each {unit}{' '}
            {r.current_profit.startsWith('-') ? `loses ${naira(r.current_profit.slice(1))}` : `earns ${naira(r.current_profit)}`}
            {r.current_margin_pct ? ` (${pct(r.current_margin_pct)} margin)` : ''}.
          </Banner>
        )}

        <div className="grid-2">
          <dl className="kv">
            <dt>Suggested price</dt>
            <dd>{naira(r.suggested_price)}{r.target_margin ? ` at ${rateAsPct(r.target_margin)} target margin` : ''}</dd>
            <dt>Rounded price</dt>
            <dd>{naira(r.rounded_price)}</dd>
            <dt>Current price</dt>
            <dd>{naira(r.current_price)}</dd>
            {r.proposed_price && (<><dt>Proposed price</dt><dd>{naira(r.proposed_price)}</dd></>)}
            <dt>Food cost</dt>
            <dd>{pct(r.food_cost_pct)} of price</dd>
            {r.total_cost_pct && (
              <>
                <dt>Packaging cost</dt><dd>{pct(r.packaging_cost_pct)} of price</dd>
                <dt>Direct cost</dt><dd>{pct(r.direct_cost_pct)} of price</dd>
                <dt>Overhead</dt><dd>{pct(r.overhead_pct)} of price</dd>
                <dt>Total cost</dt><dd>{pct(r.total_cost_pct)} of price</dd>
              </>
            )}
          </dl>
          <dl className="kv">
            <dt>Ingredients per batch</dt>
            <dd>{naira(r.ingredient_cost)}</dd>
            <dt>Packaging</dt>
            <dd>{naira(r.packaging_cost)}</dd>
            <dt>Labour</dt>
            <dd>{naira(r.labour_cost)}</dd>
            <dt>Other direct costs</dt>
            <dd>{naira(r.other_cost)}</dd>
            <dt>Batch direct cost</dt>
            <dd>{naira(r.batch_direct_cost)}</dd>
          </dl>
        </div>

        {r.competitors && r.competitors.count > 0 && (
          <p className="small">
            Competitors ({r.competitors.count} comparable): average {naira(r.competitors.average)}, from {naira(r.competitors.low)} to {naira(r.competitors.high)}.
          </p>
        )}

        {r.lines.length > 0 && (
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
      </div>
    </section>
  );
}
