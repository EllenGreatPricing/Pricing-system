import { D, breakEven, contribution, menuEngineering, salesPerformance, type Dec } from '@egf/engine';
import type { Queryable } from '../db/types';

/**
 * Phase 3 analyses (spec 3.2 to 3.6). Used by the analysis routes and frozen into
 * Phase 3 reports. Everything here reads actual submitted sales and the approved
 * costing; nothing is estimated or filled in when data is missing (spec 3.9).
 */

const money = (d: Dec | null | undefined) => (d === null || d === undefined ? null : d.toFixed(2));
const pct = (d: Dec | null | undefined) => (d === null || d === undefined ? null : d.toFixed(2));
const sumOf = (xs: Dec[]) => xs.reduce((a, x) => a.plus(x), new D(0));

/**
 * The direct cost per unit Phase 3 uses for a recipe aliased `r` (spec 3.3.2): the latest
 * approved version, so later draft edits do not move released analyses. A product never
 * approved falls back to its current calculated costing, labelled 'draft' so nothing
 * reads as approved when it is not (spec 3.6.4). Adds the columns unit_cost, cost_source
 * ('approved', 'draft' or null when there is no usable cost) and cost_version.
 */
const COST_BASIS_JOIN = `LEFT JOIN LATERAL (
    SELECT v.snapshot->>'direct_cost_per_unit' AS cost, v.version_no FROM versions v
    WHERE v.entity = 'recipes' AND v.entity_id = r.id AND v.snapshot->>'direct_cost_per_unit' IS NOT NULL
    ORDER BY v.version_no DESC LIMIT 1) av ON true`;
const COST_BASIS_COLS = `COALESCE(av.cost, CASE WHEN NOT r.stale THEN r.direct_cost_per_unit::text END) AS unit_cost,
  CASE WHEN av.cost IS NOT NULL THEN 'approved' WHEN r.direct_cost_per_unit IS NOT NULL AND NOT r.stale THEN 'draft' END AS cost_source,
  av.version_no AS cost_version`;
export type CostSource = 'approved' | 'draft' | null;

/** What the analysis costs rest on, for the report and dashboard (spec 3.3.2, 3.6.4). */
function costBasisSummary(sources: CostSource[]) {
  const approved = sources.filter((s) => s === 'approved').length;
  const draft = sources.filter((s) => s === 'draft').length;
  const basis = draft === 0 ? 'approved' : approved === 0 ? 'draft' : 'mixed';
  const note =
    'Based on the current approved costing records, which may differ from the costs that applied when these sales were made.' +
    (draft > 0 ? ` ${draft} product${draft === 1 ? ' has' : 's have'} no approved costing yet, so ${draft === 1 ? 'its' : 'their'} draft costing is used and marked as draft.` : '');
  return { costBasis: basis as 'approved' | 'draft' | 'mixed', costBasisNote: note };
}

/**
 * An expense counts towards a month when it is dated in that month (monthly entries and
 * one-off costs), or when it recurs (daily, weekly, fortnightly, quarterly, annual) and
 * started in or before it. `e` is the expenses alias and
 * `p` the SQL expression for the month.
 */
export const expenseAppliesSql = (e: string, p: string) =>
  `((${e}.frequency IN ('monthly', 'one_off') AND ${e}.period = ${p}) OR (${e}.frequency NOT IN ('monthly', 'one_off') AND ${e}.period <= ${p}))`;

export type SalesLine = {
  productId: string;
  name: string;
  category: string | null;
  qty: Dec;
  revenue: Dec;
  /** Average realised selling price; null when nothing was sold (spec 3.9). */
  price: Dec | null;
  variableCost: Dec | null;
  /** Where variableCost comes from: the latest approved version, or the draft for a product never approved. */
  costSource: CostSource;
  /** The approved recipe version used, when costSource is 'approved' (spec 3.8). */
  costVersion: number | null;
  reviewed: boolean;
  /** Reviewed sales, a quantity above zero and a usable costing. */
  reliable: boolean;
};

/** `toPeriod` widens the single month to a from-to range (sales performance only; fix list L15). */
export type AnalysisFilter = { category?: string | null; productId?: string | null; toPeriod?: string | null };

/** Matched sales for a period joined to each product's approved direct cost per unit. */
export async function salesLines(q: Queryable, businessId: string, period: string, filter: AnalysisFilter = {}) {
  const rows = (
    await q.query(
      `SELECT s.product_id, r.name, r.category, sum(s.qty_sold)::text AS qty, sum(s.revenue)::text AS revenue,
              bool_and(s.reviewed) AS reviewed, ${COST_BASIS_COLS}
       FROM sales_summaries s JOIN recipes r ON r.id = s.product_id
       ${COST_BASIS_JOIN}
       WHERE s.business_id = $1 AND s.period BETWEEN $2 AND $5 AND s.matched AND s.voided_at IS NULL AND r.archived_at IS NULL
         AND ($3::text IS NULL OR r.category = $3) AND ($4::uuid IS NULL OR r.id = $4)
       GROUP BY s.product_id, r.name, r.category, r.direct_cost_per_unit, r.stale, av.cost, av.version_no
       ORDER BY lower(r.name)`,
      [businessId, period, filter.category ?? null, filter.productId ?? null, filter.toPeriod ?? period],
    )
  ).rows;
  const loose = (
    await q.query<{ n: number; qty: string; revenue: string }>(
      `SELECT count(*)::int AS n, COALESCE(sum(qty_sold), 0)::text AS qty, COALESCE(sum(revenue), 0)::text AS revenue
       FROM sales_summaries WHERE business_id = $1 AND period BETWEEN $2 AND $3 AND NOT matched AND voided_at IS NULL`,
      [businessId, period, filter.toPeriod ?? period],
    )
  ).rows[0]!;
  const unmatched = loose.n;
  const unmatchedTotals = { lines: loose.n, qty: new D(loose.qty), revenue: new D(loose.revenue) };
  const lines: SalesLine[] = rows.map((r) => {
    const qty = new D(r.qty);
    const revenue = new D(r.revenue);
    const costed = r.unit_cost !== null;
    return {
      productId: r.product_id,
      name: r.name,
      category: r.category,
      qty,
      revenue,
      price: qty.gt(0) ? revenue.div(qty) : null,
      variableCost: costed ? new D(r.unit_cost) : null,
      costSource: r.cost_source as CostSource,
      costVersion: r.cost_version ?? null,
      reviewed: !!r.reviewed,
      reliable: !!r.reviewed && qty.gt(0) && costed,
    };
  });
  return { lines, unmatched, unmatchedTotals };
}

/** Fixed operating costs that apply to a month, at their monthly equivalent (spec 3.4.3). */
export async function fixedCostsFor(q: Queryable, businessId: string, period: string): Promise<Dec> {
  const t = (
    await q.query<{ t: string }>(
      `SELECT COALESCE(sum(COALESCE(e.monthly_amount, e.amount)), 0)::text AS t FROM expenses e
       WHERE e.business_id = $1 AND e.cost_behaviour = 'fixed' AND e.archived_at IS NULL AND ${expenseAppliesSql('e', '$2')}`,
      [businessId, period],
    )
  ).rows[0]!.t;
  return new D(t);
}

// ── 3.2 Product sales performance ─────────────────────────────────────────
export async function salesPerformanceFor(q: Queryable, businessId: string, period: string, filter: AnalysisFilter = {}) {
  const { lines, unmatched, unmatchedTotals } = await salesLines(q, businessId, period, filter);
  const toPeriod = filter.toPeriod ?? period;
  // Sales nobody has matched to a product are still money taken: they count in the total and
  // sit on their own line, so the shares add up to what was sold (fix list L15). A category
  // or product filter leaves them out, because they belong to neither.
  const LOOSE = '__unmatched__';
  const withLoose = unmatched > 0 && !filter.category && !filter.productId;
  const r = salesPerformance([
    ...lines.map((l) => ({ id: l.productId, qtySold: l.qty, revenue: l.revenue })),
    ...(withLoose ? [{ id: LOOSE, qtySold: unmatchedTotals.qty, revenue: unmatchedTotals.revenue }] : []),
  ]);
  if (!r.ok) return { period, toPeriod, basis: 'actual' as const, available: false, reason: r.errors[0]?.message ?? 'Sales could not be analysed', items: [], unmatched: null, unmatchedSalesLines: unmatched };
  const looseRow = r.value.items.find((i) => i.id === LOOSE);
  r.value.items = r.value.items.filter((i) => i.id !== LOOSE);
  const items = r.value.items.map((i) => {
    const l = lines.find((x) => x.productId === i.id)!;
    return {
      productId: i.id, name: l.name, category: l.category, reviewed: l.reviewed,
      qtySold: i.qty.toString(), revenue: money(i.revenue), averagePrice: money(i.averagePrice), revenueSharePct: pct(i.revenueSharePct),
    };
  });
  const byQty = [...r.value.items].sort((a, b) => b.qty.cmp(a.qty));
  const byRevenue = [...r.value.items].sort((a, b) => b.revenue.cmp(a.revenue));
  const nameOf = (id: string | undefined) => (id ? { productId: id, name: lines.find((l) => l.productId === id)!.name } : null);
  const span = toPeriod === period ? 'this month' : 'these months';
  return {
    period,
    toPeriod,
    basis: 'actual' as const, // submitted sales, never projections (spec 3.2.5)
    available: lines.length > 0,
    reason: lines.length > 0 ? null : `No matched sales have been recorded for ${span}`,
    matchedRevenue: money(sumOf(lines.map((l) => l.revenue))),
    unmatched: looseRow
      ? { lines: unmatched, qtySold: looseRow.qty.toString(), revenue: money(looseRow.revenue), revenueSharePct: pct(looseRow.revenueSharePct) }
      : null,
    totalQty: r.value.totalQty.toString(),
    totalRevenue: money(r.value.totalRevenue),
    bestSellers: byQty.slice(0, 5).map((i) => i.id),
    highestRevenue: byRevenue.slice(0, 5).map((i) => i.id),
    lowestVolume: [...byQty].reverse().slice(0, 5).map((i) => i.id),
    bestSeller: nameOf(byQty[0]?.id),
    topRevenue: nameOf(byRevenue[0]?.id),
    items,
    unmatchedSalesLines: unmatched,
  };
}

// ── 3.3 Product profitability ─────────────────────────────────────────────
export async function contributionFor(q: Queryable, businessId: string, period: string, filter: AnalysisFilter = {}) {
  const { lines, unmatched } = await salesLines(q, businessId, period, filter);
  type Row = {
    productId: string; name: string; category: string | null; qtySold: string; revenue: string | null;
    averagePrice?: string | null; variableCost?: string | null; costSource?: CostSource; costVersion?: number | null; contributionPerUnit?: string | null;
    totalContribution?: string | null; contributionMarginPct?: string | null; warnings?: string[]; error?: string;
  };
  const calc = lines.map((l) => {
    const base: Row = { productId: l.productId, name: l.name, category: l.category, qtySold: l.qty.toString(), revenue: money(l.revenue) };
    if (!l.variableCost) return { row: { ...base, error: 'Product cost is not calculated' }, perUnit: null as Dec | null, total: null as Dec | null };
    if (!l.price) return { row: { ...base, error: 'No units sold, so there is no realised price' }, perUnit: null, total: null };
    const c = contribution(l.price, l.variableCost, l.qty); // §3.3.2
    if (!c.ok) return { row: { ...base, error: c.errors[0]?.message }, perUnit: null, total: null };
    return {
      perUnit: c.value.perUnit,
      total: c.value.total,
      row: {
        ...base,
        averagePrice: money(l.price), variableCost: money(l.variableCost), costSource: l.costSource, costVersion: l.costVersion,
        contributionPerUnit: money(c.value.perUnit), totalContribution: money(c.value.total),
        contributionMarginPct: pct(c.value.perUnit.div(l.price).times(100)),
        warnings: c.warnings?.map((w) => w.code) ?? [],
      },
    };
  });
  const ok = calc.filter((c) => c.perUnit !== null) as { row: Row; perUnit: Dec; total: Dec }[];
  const ids = (xs: typeof ok) => xs.map((x) => x.row.productId);
  return {
    period,
    // Spec 3.3.2: historical sales are analysed with today's approved costing, and say so.
    ...costBasisSummary(ok.map((c) => c.row.costSource ?? null)),
    measure: 'contribution' as const, // before allocated overhead; not net profit (spec 3.3.4)
    items: calc.map((c) => c.row),
    rankings: {
      highestTotalContribution: ids([...ok].sort((a, b) => b.total.cmp(a.total))),
      highestContributionPerUnit: ids([...ok].sort((a, b) => b.perUnit.cmp(a.perUnit))),
      lowestContributionPerUnit: ids([...ok].sort((a, b) => a.perUnit.cmp(b.perUnit))),
      highestSalesVolume: lines.slice().sort((a, b) => b.qty.cmp(a.qty)).map((l) => l.productId),
      highestRevenue: lines.slice().sort((a, b) => b.revenue.cmp(a.revenue)).map((l) => l.productId),
    },
    totalContribution: money(sumOf(ok.map((c) => c.total))),
    negativeContribution: ids(ok.filter((c) => c.perUnit.lte(0))),
    unmatchedSalesLines: unmatched,
  };
}

// ── 3.4 Break-even ────────────────────────────────────────────────────────
export type BreakEvenOptions = { productId?: string | null; price?: string; variableCost?: string; fixedCosts?: string };

export async function breakEvenFor(q: Queryable, businessId: string, period: string, opts: BreakEvenOptions = {}) {
  const recorded = await fixedCostsFor(q, businessId, period);
  const fixed = opts.fixedCosts !== undefined ? new D(opts.fixedCosts) : recorded;
  const sources: Record<string, string> = { fixedCosts: opts.fixedCosts !== undefined ? 'assumption' : 'expenses' };
  // Fix list M4: an expense nobody has classified as fixed or variable is in neither figure.
  // Break-even says so, and refuses to report "0 units" when that is the only reason for it.
  const u = (
    await q.query<{ n: number; t: string }>(
      `SELECT count(*)::int AS n, COALESCE(sum(COALESCE(e.monthly_amount, e.amount)), 0)::text AS t FROM expenses e
       WHERE e.business_id = $1 AND e.cost_behaviour = 'unclassified' AND e.archived_at IS NULL AND ${expenseAppliesSql('e', '$2')}`,
      [businessId, period])
  ).rows[0]!;
  const unclassifiedExpenses = { count: u.n, total: money(new D(u.t)) };
  const head = { period, fixedCosts: money(fixed), recordedFixedCosts: money(recorded), unclassifiedExpenses };
  if (u.n > 0 && opts.fixedCosts === undefined && recorded.isZero()) {
    return {
      ...head, scope: opts.productId ? 'product' : 'business', sources, code: 'UNCLASSIFIED_EXPENSES',
      error: `${u.n} expense${u.n === 1 ? '' : 's'} for this month (${unclassifiedExpenses.total} in total) ${u.n === 1 ? 'is' : 'are'} not yet classified as fixed or variable, and no fixed costs are recorded. Classify them under Overhead to calculate break-even.`,
    };
  }

  let price: Dec | null = null;
  let variable: Dec | null = null;
  let qtySold: Dec | null = null;
  let scope: Record<string, unknown>;

  if (opts.productId) {
    // Single product (spec 3.4.6: the initial release supports a selected product).
    const r = (
      await q.query(
        `SELECT r.id, r.name, ${COST_BASIS_COLS}, p.current_price, p.evaluated_price
         FROM recipes r LEFT JOIN pricing p ON p.recipe_id = r.id ${COST_BASIS_JOIN} WHERE r.id = $1 AND r.business_id = $2`,
        [opts.productId, businessId],
      )
    ).rows[0];
    if (!r) return { ...head, scope: 'product', error: 'Product not found' };
    const { lines } = await salesLines(q, businessId, period, { productId: opts.productId });
    const line = lines[0];
    qtySold = line ? line.qty : null;
    if (opts.price !== undefined) { price = new D(opts.price); sources.price = 'assumption'; }
    else if (line?.price) { price = line.price; sources.price = 'realised'; }
    else if (r.current_price !== null) { price = new D(r.current_price); sources.price = 'current'; }
    else if (r.evaluated_price !== null) { price = new D(r.evaluated_price); sources.price = 'assessed'; }
    if (opts.variableCost !== undefined) { variable = new D(opts.variableCost); sources.variableCost = 'assumption'; }
    else if (r.unit_cost !== null) { variable = new D(r.unit_cost); sources.variableCost = r.cost_source === 'approved' ? 'approved_costing' : 'draft_costing'; }
    scope = { scope: 'product', productId: r.id, name: r.name };
    if (!price) return { ...head, ...scope, sources, error: 'No selling price is recorded for this product' };
    if (!variable) return { ...head, ...scope, sources, error: 'This product has no calculated cost' };
  } else {
    // Whole business: sales-mix weighted average price and variable cost (needs sales for the month).
    const { lines } = await salesLines(q, businessId, period);
    const usable = lines.filter((l) => l.variableCost && l.qty.gt(0));
    const qty = sumOf(usable.map((l) => l.qty));
    scope = { scope: 'business' };
    if (qty.isZero() && (opts.price === undefined || opts.variableCost === undefined)) {
      return { ...head, ...scope, sources, error: 'No costed sales in this month' };
    }
    qtySold = qty.isZero() ? null : qty;
    if (opts.price !== undefined) { price = new D(opts.price); sources.price = 'assumption'; }
    else { price = sumOf(usable.map((l) => l.revenue)).div(qty); sources.price = 'realised'; }
    if (opts.variableCost !== undefined) { variable = new D(opts.variableCost); sources.variableCost = 'assumption'; }
    else {
      variable = sumOf(usable.map((l) => l.variableCost!.times(l.qty))).div(qty);
      const basis = costBasisSummary(usable.map((l) => l.costSource)).costBasis;
      sources.variableCost = basis === 'approved' ? 'approved_costing' : basis === 'draft' ? 'draft_costing' : 'approved_and_draft_costing';
    }
  }

  const r = breakEven(fixed, price, variable); // §3.4.4, §3.4.6
  if (!r.ok) return { ...head, ...scope, sources, error: r.errors[0]?.message };
  return {
    ...head,
    ...scope,
    sources,
    price: money(price),
    variableCost: money(variable),
    // kept for older clients of this endpoint
    averagePrice: money(price),
    averageVariableCost: money(variable),
    contributionPerUnit: money(r.value.contributionPerUnit),
    breakEvenQuantity: r.value.quantity?.toString() ?? null,
    breakEvenRevenue: money(r.value.revenue),
    // Same month for sales and fixed costs, so the comparison is like for like (spec 3.6.2 E).
    qtySold: qtySold?.toString() ?? null,
    warnings: [...(r.warnings?.map((w) => w.code) ?? []), ...(u.n > 0 ? ['UNCLASSIFIED_EXPENSES'] : [])],
  };
}

// ── 3.5 Menu engineering ──────────────────────────────────────────────────
export async function menuEngineeringFor(q: Queryable, businessId: string, period: string, filter: AnalysisFilter = {}) {
  const { lines } = await salesLines(q, businessId, period, filter);
  const r = menuEngineering( // §3.5.4: unreliable sales are skipped, not guessed
    lines.map((l) => ({
      id: l.productId,
      qtySold: l.qty,
      contributionPerUnit: l.variableCost && l.price ? l.price.minus(l.variableCost) : 0,
      salesReliable: l.reliable,
    })),
  );
  if (!r.ok) {
    const error = r.errors.map((e) => e.message).join('; ');
    return { period, error, available: false, reason: error, items: [], skipped: [], counts: { star: 0, plowhorse: 0, puzzle: 0, dog: 0 } };
  }
  const notes = (
    await q.query<{ product_id: string; observation: string; row_version: number }>(
      'SELECT product_id, observation, row_version FROM menu_observations WHERE business_id = $1 AND period = $2',
      [businessId, period],
    )
  ).rows;
  const line = (id: string) => lines.find((l) => l.productId === id)!;
  const items = r.value.items.map((i) => {
    const l = line(i.id);
    const perUnit = l.price!.minus(l.variableCost!);
    return {
      ...i,
      name: l.name,
      category: l.category,
      qtySold: l.qty.toString(),
      revenue: money(l.revenue),
      contributionPerUnit: money(perUnit),
      totalContribution: money(perUnit.times(l.qty)),
      costSource: l.costSource,
      costVersion: l.costVersion,
      observation: notes.find((n) => n.product_id === i.id)?.observation ?? null,
    };
  });
  const counts = { star: 0, plowhorse: 0, puzzle: 0, dog: 0 };
  for (const i of items) counts[i.class]++;
  const single = r.value.unavailable === 'not_enough_products' ? lines.find((l) => l.reliable) : undefined;
  const reason =
    r.value.unavailable === 'not_enough_products'
      ? `Not enough products to compare: only ${single?.name ?? 'one product'} has reviewed, costed sales this month, and menu engineering needs at least two`
      : r.value.unavailable === 'no_eligible_products' ? 'No reviewed, costed sales for this month' : null;
  return {
    period,
    available: reason === null,
    reason,
    // Documented rule (spec 3.5.4): high means at or above the average across eligible items.
    rule: 'Popularity is quantity sold against the average quantity; contribution is contribution per unit against the average. At or above the average counts as high.',
    averageQty: r.value.averageQty?.toFixed(2) ?? null,
    averageContribution: money(r.value.averageContribution),
    counts,
    items,
    skipped: r.value.skipped.map((id) => {
      const l = line(id);
      const reason = !l.reviewed ? 'Sales have not been reviewed' : !l.variableCost ? 'Product is not costed' : 'No units sold';
      return { id, name: l.name, reason };
    }),
  };
}

// ── 3.6 Business performance dashboard ────────────────────────────────────
export async function dashboardFor(q: Queryable, businessId: string, period: string, filter: AnalysisFilter = {}) {
  const products = (
    await q.query(
      `SELECT r.id, r.name, r.category, r.status, r.stale, ${COST_BASIS_COLS},
              p.id AS pricing_id, p.stale AS pricing_stale, p.suggested_price, p.current_price, p.proposed_price,
              p.evaluated_price, p.profitability_status, p.current_status
       FROM recipes r LEFT JOIN pricing p ON p.recipe_id = r.id
       ${COST_BASIS_JOIN}
       WHERE r.business_id = $1 AND r.archived_at IS NULL AND ($2::text IS NULL OR r.category = $2) AND ($3::uuid IS NULL OR r.id = $3)
       ORDER BY lower(r.name)`,
      [businessId, filter.category ?? null, filter.productId ?? null],
    )
  ).rows;
  const costed = products.filter((p) => p.unit_cost !== null);
  const priced = products.filter((p) => p.pricing_id && !p.pricing_stale && p.suggested_price !== null);
  const ref = (p: any) => ({ productId: p.id, name: p.name });
  const belowRecommended = priced
    .filter((p) => p.current_price !== null && new D(p.current_price).lt(p.suggested_price))
    .map((p) => ({ ...ref(p), currentPrice: money(new D(p.current_price)), suggestedPrice: money(new D(p.suggested_price)) }));
  const lowContribution = costed
    .filter((p) => p.current_price !== null && new D(p.current_price).minus(p.unit_cost).lte(0))
    .map(ref);

  const sales = await salesPerformanceFor(q, businessId, period, filter);
  const contrib = await contributionFor(q, businessId, period, filter);
  const menu = await menuEngineeringFor(q, businessId, period, filter);
  const be = await breakEvenFor(q, businessId, period, filter.productId ? { productId: filter.productId } : {});
  const named = (ids: string[]) => ids.map((id) => ({ productId: id, name: contrib.items.find((i) => i.productId === id)?.name ?? sales.items.find((i) => i.productId === id)?.name }));
  const margins = contrib.items.filter((i) => i.contributionMarginPct).map((i) => new D(i.contributionMarginPct!));
  const categories = (
    await q.query<{ category: string }>(`SELECT DISTINCT category FROM recipes WHERE business_id = $1 AND archived_at IS NULL AND category IS NOT NULL AND category <> '' ORDER BY 1`, [businessId])
  ).rows.map((r) => r.category);

  return {
    period,
    filter: { category: filter.category ?? null, productId: filter.productId ?? null },
    categories,
    // What each block is built from, so nothing reads as more certain than it is (spec 3.6.4).
    dataStatus: { sales: 'actual', costing: costBasisSummary(costed.map((p) => p.cost_source)).costBasis, breakEven: be && 'sources' in be ? be.sources : null },
    overview: {
      products: products.length,
      productsCosted: costed.length,
      productsWithApprovedPrices: priced.filter((p) => p.status === 'approved').length,
      totalRevenue: sales.available ? sales.totalRevenue : null,
    },
    costingPricing: {
      totalDirectCost: money(sumOf(costed.map((p) => new D(p.unit_cost)))),
      productsOnDraftCosting: costed.filter((p) => p.cost_source === 'draft').length,
      prices: priced.map((p) => ({
        ...ref(p),
        currentPrice: p.current_price === null ? null : money(new D(p.current_price)),
        suggestedPrice: money(new D(p.suggested_price)),
      })),
      belowRecommended,
      lowOrNegativeContribution: lowContribution,
    },
    sales: sales.available
      ? {
          available: true, totalRevenue: sales.totalRevenue, totalQty: sales.totalQty, bestSeller: sales.bestSeller,
          topRevenue: sales.topRevenue,
          // The slowest sellers, never repeating the best seller when the menu is short.
          lowestSelling: named((sales.lowestVolume ?? []).filter((id) => id !== sales.bestSeller?.productId)).slice(0, 2),
          unmatchedSalesLines: sales.unmatchedSalesLines,
        }
      : { available: false, reason: sales.reason, unmatchedSalesLines: sales.unmatchedSalesLines },
    profitability: contrib.rankings.highestTotalContribution.length
      ? {
          available: true,
          highestContribution: named(contrib.rankings.highestTotalContribution).slice(0, 2),
          lowestContribution: named([...contrib.rankings.highestTotalContribution].reverse().filter((id) => !contrib.rankings.highestTotalContribution.slice(0, 2).includes(id))).slice(0, 2),
          negativeContribution: named(contrib.negativeContribution),
          totalContribution: contrib.totalContribution,
          averageContributionMarginPct: margins.length ? pct(sumOf(margins).div(margins.length)) : null,
          note: contrib.costBasisNote,
        }
      : { available: false, reason: 'No costed sales for this month' },
    breakEven: be,
    menuEngineering: menu.available ? { available: true, counts: menu.counts, skipped: menu.skipped.length } : { available: false, reason: menu.reason, skipped: menu.skipped.length },
    // kept for older clients of this endpoint
    pricing: {
      products: products.filter((p) => p.pricing_id).length,
      loss_making: products.filter((p) => p.profitability_status === 'loss').length,
      at_cost: products.filter((p) => p.profitability_status === 'break_even').length,
      stale: products.filter((p) => p.pricing_id && p.pricing_stale).length,
    },
  };
}
