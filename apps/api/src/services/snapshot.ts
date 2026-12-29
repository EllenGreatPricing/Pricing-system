import { D, ENGINE_VERSION, competitorStats, priceComparison } from '@egf/engine';
import type { Queryable } from '../db/types';
import { approvedOverheadRate } from './recalculate';
import { breakEvenFor, contributionFor, dashboardFor, expenseAppliesSql, menuEngineeringFor, salesPerformanceFor } from './analysis';
import { labourCheck, recipesWithLabour } from './labour';
import { rateInputsDrifted } from './overhead';

/**
 * Builds the frozen content of a report: everything a reader needs to see and
 * explain the numbers later. Never includes internal notes.
 */
export async function buildCostingSnapshot(q: Queryable, businessId: string) {
  const business = (
    await q.query('SELECT id, business_name, client_name, reg_number, currency FROM businesses WHERE id = $1', [businessId])
  ).rows[0];
  const recipes = (
    await q.query(
      `SELECT r.id, r.name, r.category, r.expected_output, r.expected_saleable_output, r.output_unit, r.production_unit, r.batch_size, r.batch_unit, r.portion_size,
              r.version_no, r.status, r.ingredient_cost, r.packaging_cost, r.labour_cost, r.other_cost,
              r.batch_direct_cost, r.direct_cost_per_unit, r.ingredient_cost_per_unit, r.stale, r.calc_errors,
              p.target_margin, p.suggested_price, p.rounded_price, p.current_price, p.proposed_price,
              p.evaluated_price_type, p.evaluated_price, p.overhead_rate, p.overhead_amount, p.total_cost, p.profit,
              p.actual_margin_pct, p.food_cost_pct, p.profitability_status, p.current_total_cost, p.current_profit,
              p.current_margin_pct, p.current_status, p.stale AS pricing_stale, p.calc_errors AS pricing_errors,
              p.packaging_cost_pct, p.overhead_pct, p.direct_cost_pct, p.total_cost_pct, p.margin_status,
              p.price_assessments, p.overhead_per_batch, p.total_cost_per_batch,
              -- false for the row made automatically at first costing, which nobody has priced yet
              (p.created_by IS NOT NULL) AS pricing_set,
              r.description, r.packaging_cost_per_unit, r.changed_since_approval,
              -- L14: whether this costing was approved as it stands, or is still work in progress
              CASE WHEN r.status = 'approved' AND NOT r.changed_since_approval THEN 'approved'
                   WHEN r.status = 'approved' THEN 'approved_changed' ELSE 'draft' END AS costing_status
       FROM recipes r LEFT JOIN pricing p ON p.recipe_id = r.id
       WHERE r.business_id = $1 AND r.archived_at IS NULL ORDER BY r.name`,
      [businessId],
    )
  ).rows;
  const lines = (
    await q.query(
      `SELECT l.recipe_id, i.name AS ingredient, l.qty, l.unit, l.line_cost
       FROM recipe_lines l JOIN ingredients i ON i.id = l.ingredient_id WHERE l.business_id = $1 ORDER BY l.position NULLS LAST, i.name`,
      [businessId],
    )
  ).rows;
  const competitors = (
    await q.query('SELECT recipe_id, competitor, product, price, portion_size, location, observed_on, source, include_in_average, comparable, exclusion_reason FROM competitors WHERE business_id = $1 AND archived_at IS NULL ORDER BY competitor', [businessId])
  ).rows;

  const withDetail = recipes.map((r) => {
    const recs = competitors.filter((c) => c.recipe_id === r.id);
    const stats = competitorStats(recs.map((c) => ({ price: c.price, includeInAverage: c.include_in_average, comparable: c.comparable })));
    const s = stats.ok ? stats.value : null;
    return {
      ...r,
      lines: lines.filter((l) => l.recipe_id === r.id).map(({ recipe_id, ...l }) => l),
      competitors: s && {
        count: s.count,
        average: s.average?.toFixed(2) ?? null,
        low: s.low?.toFixed(2) ?? null,
        high: s.high?.toFixed(2) ?? null,
        records: recs.map(({ recipe_id, ...c }) => c),
        // Spec 2.7.4, 2.10.2 "client price comparison": each of the client's prices against the average.
        comparison: (['current', 'suggested', 'proposed'] as const).map((kind) => {
          const price = r[`${kind}_price`] ?? null;
          const c = price !== null && s.average ? priceComparison(price, s.average) : null;
          return c?.ok
            ? { kind, price, difference: c.value.difference.toFixed(2), differencePct: c.value.differencePct.toFixed(2), position: c.value.position }
            : { kind, price, difference: null, differencePct: null, position: null };
        }),
      },
    };
  });

  const rateRow = (
    await q.query(
      `SELECT rate, method, assessment_period, total_overhead, total_revenue, assumptions, effective_from, approved_at, inputs_changed_at, source
       FROM overhead_rates WHERE business_id = $1 AND approved ORDER BY approved_at DESC LIMIT 1`,
      [businessId],
    )
  ).rows[0] ?? null;
  // Spec 2.10.2 "Overhead": the operating expenses, the assessment period and the figures the rate
  // was calculated from. `months` are the monthly totals as they stood when the rate was calculated;
  // `expenses` are the overhead expenses of those months as recorded now.
  let rate: Record<string, unknown> | null = null;
  if (rateRow) {
    const { source, ...r } = rateRow;
    const months: { period: string; overhead: string; revenue: string | null }[] = Array.isArray(source?.months) ? source.months : [];
    const periods = months.map((m) => m.period).filter((p) => /^\d{4}-\d{2}$/.test(p));
    const expenses = r.method === 'historical' && periods.length
      ? (
          await q.query(
            `SELECT e.description, e.category, e.frequency, COALESCE(e.monthly_amount, e.amount)::text AS monthly_amount,
                    count(*)::int AS months, sum(COALESCE(e.monthly_amount, e.amount))::text AS total
             FROM expenses e JOIN unnest($2::text[]) AS m(p) ON ${expenseAppliesSql('e', 'm.p')}
             WHERE e.business_id = $1 AND e.classification = 'overhead' AND e.archived_at IS NULL
             GROUP BY e.id, e.description, e.category, e.frequency, e.monthly_amount, e.amount
             ORDER BY lower(COALESCE(e.category, '')), lower(e.description)`,
            [businessId, periods],
          )
        ).rows
      : [];
    const recordedNow = expenses.reduce((t, e) => t.plus(e.total), new D(0));
    rate = {
      ...r,
      months,
      expenses,
      // The expenses no longer add up to the total the approved rate used: say so rather than show two figures silently.
      expensesChanged: r.method === 'historical' && (!!r.inputs_changed_at || !recordedNow.eq(new D(r.total_overhead)) || (await rateInputsDrifted(q, businessId, r))),
    };
  }
  const ingredients = (
    await q.query(
      `SELECT name, category, purchase_unit, pack_count, qty_per_pack, standard_unit, price, price_date, purchased_std_qty,
              cost_per_standard_unit, COALESCE(usable_std_qty, usable_qty) AS usable_qty, yield_pct, loss_pct, yield_method, usable_unit_cost, costing_method, supplier,
              custom_unit, custom_unit_qty, custom_unit_content
       FROM ingredients WHERE business_id = $1 AND archived_at IS NULL ORDER BY lower(name)`,
      [businessId],
    )
  ).rows;

  // A report freezes figures a client will rely on, so anything uncalculated blocks it (spec 2.10.4).
  const blockers = withDetail.flatMap((r) => {
    const reason = (e: any) => (Array.isArray(e) && e[0]?.message ? `: ${e[0].message}` : '');
    if (r.stale || r.calc_errors) return [`${r.name}: the cost is not calculated${reason(r.calc_errors)}`];
    // A product nobody has priced yet does not hold up a costing report; one that has been priced must calculate.
    if (r.pricing_set && (r.pricing_stale || r.pricing_errors)) return [`${r.name}: the price is not calculated${reason(r.pricing_errors)}`];
    return [];
  });
  // Spec 2.3.4: a price must not carry the same wages twice. Until the consultant resolves or
  // confirms it on the recipe, the report would freeze figures that may count labour twice.
  for (const r of await recipesWithLabour(q, businessId)) {
    if ((await labourCheck(q, r.id)).status === 'warning') {
      blockers.push(`${r.name}: its direct labour may also be in the overhead expenses. Resolve or confirm it on the recipe`);
    }
  }

  const notIncluded = (
    await q.query<{ name: string }>('SELECT name FROM recipes WHERE business_id = $1 AND archived_at IS NOT NULL ORDER BY lower(name)', [businessId])
  ).rows.map((r) => ({ name: r.name, reason: 'Retired' }));
  const unapproved = withDetail.filter((r) => r.costing_status !== 'approved').map((r) => (r.costing_status === 'draft' ? `${r.name} (draft)` : `${r.name} (changed since approval)`));

  return {
    // 2: costing reports show the sections that match their type (costing, pricing, profitability, summary).
    // Reports frozen before carry no layout and keep showing everything.
    layout: 2,
    generatedAt: new Date().toISOString(),
    engineVersion: ENGINE_VERSION,
    business,
    overheadRate: await approvedOverheadRate(q, businessId),
    // Historical or projected, with its period and source totals (spec 2.4.6, 2.10.3).
    overhead: rate,
    ingredients,
    recipes: withDetail,
    // F3: products left out of this report, by name, so nobody wonders where a menu item went.
    notIncluded,
    blockers,
    warnings: [
      ...(notIncluded.length ? [`Not included in this report (retired): ${notIncluded.map((n) => n.name).join(', ')}`] : []),
      ...(unapproved.length ? [`Costings not yet approved: ${unapproved.join(', ')}`] : []),
    ],
  };
}

export const COSTING_REPORT_TYPES = ['costing', 'pricing', 'profitability', 'summary'] as const;
export const ANALYSIS_REPORT_TYPES = ['sales_performance', 'product_profitability', 'break_even', 'menu_engineering', 'dashboard'] as const;
export const REPORT_TYPES = [...COSTING_REPORT_TYPES, ...ANALYSIS_REPORT_TYPES] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

/**
 * The frozen content of a report of any type. Costing reports (Phase 2) carry the costing
 * snapshot. Phase 3 reports carry the analysis for their month (spec 3.7), plus the costing
 * it was calculated from, so the version used stays identifiable (spec 3.8).
 */
export async function buildReportContent(
  q: Queryable,
  businessId: string,
  report: { type: ReportType; period: string | null; observations: string | null },
) {
  const costing = await buildCostingSnapshot(q, businessId);
  const base = { ...costing, reportType: report.type, period: report.period, observations: report.observations };
  if ((COSTING_REPORT_TYPES as readonly string[]).includes(report.type)) return base;

  const blockers: string[] = [];
  if (!report.period) return { ...base, blockers: ['Choose the month this report covers'] };
  const p = report.period;
  let analysis: Record<string, unknown> = {};
  if (report.type === 'sales_performance') {
    const sales = await salesPerformanceFor(q, businessId, p);
    if (!sales.available) blockers.push(sales.reason ?? 'No sales recorded for this month');
    analysis = { salesPerformance: sales };
  } else if (report.type === 'product_profitability') {
    const contribution = await contributionFor(q, businessId, p);
    if (!contribution.rankings.highestTotalContribution.length) blockers.push('No costed sales for this month');
    analysis = { salesPerformance: await salesPerformanceFor(q, businessId, p), contribution };
  } else if (report.type === 'break_even') {
    const breakEven = await breakEvenFor(q, businessId, p);
    if ('error' in breakEven && breakEven.error) blockers.push(`Break-even: ${breakEven.error}`);
    analysis = { breakEven };
  } else if (report.type === 'menu_engineering') {
    const menuEngineering = await menuEngineeringFor(q, businessId, p);
    if (!menuEngineering.available) blockers.push(`${menuEngineering.reason}, so nothing can be classified`);
    analysis = { menuEngineering };
  } else {
    const dashboard = await dashboardFor(q, businessId, p);
    if (!dashboard.sales.available) blockers.push('No sales recorded for this month');
    analysis = {
      dashboard,
      salesPerformance: await salesPerformanceFor(q, businessId, p),
      contribution: await contributionFor(q, businessId, p),
      menuEngineering: await menuEngineeringFor(q, businessId, p),
    };
  }
  // Phase 3 reports are not held up by an unrelated product that is still being costed;
  // those products are left out of the analysis and named here instead.
  // Spec 3.3.2, 3.8: costs come from approved recipe versions; a product never approved uses
  // its draft costing and is marked so, here and on each line.
  const costBasis = (analysis.contribution as { costBasis?: string } | undefined)?.costBasis
    ?? (analysis.dashboard as { dataStatus?: { costing?: string } } | undefined)?.dataStatus?.costing ?? 'approved';
  return { ...base, blockers, warnings: [...costing.warnings, ...costing.blockers], dataStatus: { sales: 'actual', costing: costBasis }, analysis };
}

