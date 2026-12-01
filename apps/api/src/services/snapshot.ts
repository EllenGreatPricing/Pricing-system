import { ENGINE_VERSION, competitorStats } from '@egf/engine';
import type { Queryable } from '../db/types';
import { approvedOverheadRate } from './recalculate';

/**
 * Builds the frozen content of a report: everything a reader needs to see and
 * explain the numbers later. Never includes internal notes.
 */
export async function buildCostingSnapshot(q: Queryable, businessId: string) {
  const business = (
    await q.query('SELECT id, business_name, client_name, reg_number FROM businesses WHERE id = $1', [businessId])
  ).rows[0];
  const recipes = (
    await q.query(
      `SELECT r.id, r.name, r.category, r.expected_output, r.expected_saleable_output, r.output_unit, r.portion_size,
              r.version_no, r.status, r.ingredient_cost, r.packaging_cost, r.labour_cost, r.other_cost,
              r.batch_direct_cost, r.direct_cost_per_unit, r.ingredient_cost_per_unit, r.stale, r.calc_errors,
              p.target_margin, p.suggested_price, p.rounded_price, p.current_price, p.proposed_price,
              p.evaluated_price_type, p.evaluated_price, p.overhead_rate, p.overhead_amount, p.total_cost, p.profit,
              p.actual_margin_pct, p.food_cost_pct, p.profitability_status, p.current_total_cost, p.current_profit,
              p.current_margin_pct, p.current_status, p.stale AS pricing_stale
       FROM recipes r LEFT JOIN pricing p ON p.recipe_id = r.id
       WHERE r.business_id = $1 ORDER BY r.name`,
      [businessId],
    )
  ).rows;
  const lines = (
    await q.query(
      `SELECT l.recipe_id, i.name AS ingredient, l.qty, l.unit, l.line_cost
       FROM recipe_lines l JOIN ingredients i ON i.id = l.ingredient_id WHERE l.business_id = $1 ORDER BY i.name`,
      [businessId],
    )
  ).rows;
  const competitors = (
    await q.query('SELECT recipe_id, price, include_in_average, comparable FROM competitors WHERE business_id = $1', [businessId])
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
      },
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    engineVersion: ENGINE_VERSION,
    business,
    overheadRate: await approvedOverheadRate(q, businessId),
    recipes: withDetail,
    warnings: withDetail.filter((r) => r.stale || r.pricing_stale).map((r) => `${r.name}: figures are not up to date`),
  };
}
