import {
  D,
  actualMargin,
  convertUnit,
  convertUnitCost,
  costPerSaleableUnit,
  costPerStandardUnit,
  foodCostPercent,
  ingredientCost,
  priceBreakdown,
  profitability,
  roundMoney,
  roundPrice,
  suggestedPrice,
  totalDirectCost,
  usableUnitCost,
  type Dec,
  type EngineError,
  type Result,
} from '@egf/engine';
import type { Queryable } from '../db/types';

export type Changed =
  | { entity: 'ingredient'; id: string }
  | { entity: 'recipe'; id: string }
  | { entity: 'pricing'; recipeId: string }
  | { entity: 'overhead_rate' };

export type RecalculatedOutput = { entity: 'ingredients' | 'recipes' | 'pricing'; id: string; ok: boolean; errors?: EngineError[] };

const money = (d: Dec) => d.toFixed(4);
const qty = (d: Dec) => d.toFixed(6);

class CalcError extends Error {
  constructor(public errors: EngineError[]) {
    super(errors.map((e) => e.message).join('; '));
  }
}
function must<T>(r: Result<T>, context?: string): T {
  if (r.ok) return r.value;
  throw new CalcError(r.errors.map((e) => (context ? { ...e, message: `${context}: ${e.message}` } : e)));
}

/**
 * Recalculation, in dependency order:
 * ingredient → recipe lines → recipe cost → direct cost → total cost → pricing → profitability.
 * Runs synchronously inside the caller's transaction (the affected chain is small),
 * marks downstream rows stale first, and returns what changed for the UI's
 * "recalculated" markers (spec 1.5). A row that cannot be calculated stays stale
 * with its errors recorded, rather than holding a wrong number.
 */
export async function recalculate(q: Queryable, businessId: string, changed: Changed): Promise<RecalculatedOutput[]> {
  const out: RecalculatedOutput[] = [];
  let recipeIds: string[] = [];
  let pricingOnly = false;

  if (changed.entity === 'ingredient') {
    await q.query('UPDATE ingredients SET stale = true WHERE id = $1', [changed.id]);
    out.push(await recalcIngredient(q, changed.id));
    recipeIds = (await q.query<{ recipe_id: string }>('SELECT DISTINCT recipe_id FROM recipe_lines WHERE ingredient_id = $1', [changed.id])).rows.map((r) => r.recipe_id);
  } else if (changed.entity === 'recipe') {
    recipeIds = [changed.id];
  } else if (changed.entity === 'pricing') {
    recipeIds = [changed.recipeId];
    pricingOnly = true;
  } else {
    recipeIds = (await q.query<{ recipe_id: string }>('SELECT recipe_id FROM pricing WHERE business_id = $1', [businessId])).rows.map((r) => r.recipe_id);
    pricingOnly = true;
  }

  if (recipeIds.length === 0) return out;
  if (!pricingOnly) await q.query('UPDATE recipes SET stale = true WHERE id = ANY($1::uuid[])', [recipeIds]);
  await q.query('UPDATE pricing SET stale = true WHERE recipe_id = ANY($1::uuid[])', [recipeIds]);

  const rate = await approvedOverheadRate(q, businessId);
  for (const rid of recipeIds) {
    if (!pricingOnly) out.push(await recalcRecipe(q, rid));
    const p = await recalcPricing(q, rid, rate);
    if (p) out.push(p);
  }
  return out;
}

export async function approvedOverheadRate(q: Queryable, businessId: string): Promise<string | null> {
  const r = (
    await q.query<{ rate: string }>(
      'SELECT rate FROM overhead_rates WHERE business_id = $1 AND approved ORDER BY approved_at DESC LIMIT 1',
      [businessId],
    )
  ).rows[0];
  return r?.rate ?? null;
}

async function recalcIngredient(q: Queryable, id: string): Promise<RecalculatedOutput> {
  const ing = (await q.query('SELECT * FROM ingredients WHERE id = $1', [id])).rows[0];
  if (!ing) return { entity: 'ingredients', id, ok: false, errors: [{ code: 'NOT_FOUND', message: 'Ingredient not found' }] };
  try {
    const density = ing.density_g_per_ml ?? undefined;
    // Price per purchase unit (e.g. per litre), then per standard unit (e.g. per ml). §2.1.5
    const perPurchaseUnit = must(costPerStandardUnit(ing.price, ing.pack_count, ing.qty_per_pack), 'pack cost');
    const perStandard = must(convertUnitCost(perPurchaseUnit, ing.purchase_unit, ing.standard_unit, density), 'unit conversion');
    // Usable cost: price ÷ usable quantity; trimming loss is not charged again. §2.1.6
    let usable = perStandard;
    if (ing.usable_qty !== null) {
      usable = must(usableUnitCost(ing.price, ing.usable_qty), 'usable cost');
    } else if (ing.yield_pct !== null) {
      const purchasedStd = must(
        convertUnit(new D(ing.pack_count).times(ing.qty_per_pack), ing.purchase_unit, ing.standard_unit, density),
        'unit conversion',
      );
      usable = must(usableUnitCost(ing.price, purchasedStd.times(ing.yield_pct).div(100)), 'yield');
    }
    await q.query(
      `UPDATE ingredients SET cost_per_standard_unit = $2, usable_unit_cost = $3, stale = false, calculated_at = now() WHERE id = $1`,
      [id, qty(perStandard), qty(usable)],
    );
    return { entity: 'ingredients', id, ok: true };
  } catch (err) {
    if (!(err instanceof CalcError)) throw err;
    await q.query('UPDATE ingredients SET cost_per_standard_unit = NULL, usable_unit_cost = NULL WHERE id = $1', [id]);
    return { entity: 'ingredients', id, ok: false, errors: err.errors };
  }
}

async function recalcRecipe(q: Queryable, id: string): Promise<RecalculatedOutput> {
  const recipe = (await q.query('SELECT * FROM recipes WHERE id = $1', [id])).rows[0];
  if (!recipe) return { entity: 'recipes', id, ok: false, errors: [{ code: 'NOT_FOUND', message: 'Recipe not found' }] };
  try {
    const lines = (
      await q.query(
        `SELECT l.id, l.qty, l.unit, i.name, i.standard_unit, i.usable_unit_cost, i.density_g_per_ml, i.stale
         FROM recipe_lines l JOIN ingredients i ON i.id = l.ingredient_id WHERE l.recipe_id = $1`,
        [id],
      )
    ).rows;
    const lineCosts: Dec[] = [];
    for (const l of lines) {
      if (l.usable_unit_cost === null) {
        throw new CalcError([{ code: 'INGREDIENT_NOT_COSTED', message: `${l.name} has no calculated cost`, field: l.id }]);
      }
      const inStd = must(convertUnit(l.qty, l.unit, l.standard_unit, l.density_g_per_ml ?? undefined), l.name);
      const cost = must(ingredientCost(inStd, l.usable_unit_cost), l.name); // §2.2.5
      lineCosts.push(cost);
      await q.query('UPDATE recipe_lines SET line_cost = $2 WHERE id = $1', [l.id, money(cost)]);
    }
    const items = (await q.query('SELECT id, kind, qty, unit_cost FROM direct_cost_items WHERE recipe_id = $1', [id])).rows;
    const amount = (i: any) => new D(i.qty).times(i.unit_cost);
    const direct = must(
      totalDirectCost({
        ingredients: lineCosts,
        packaging: items.filter((i) => i.kind === 'packaging').map(amount),
        labour: items.filter((i) => i.kind === 'labour').map((i) => ({ key: i.id, amount: amount(i) })),
        other: items.filter((i) => i.kind === 'other').map(amount),
      }),
    );
    // Per saleable unit, not per produced unit. §2.2.8
    const perUnit = must(costPerSaleableUnit(direct.total, recipe.expected_saleable_output));
    const ingPerUnit = must(costPerSaleableUnit(direct.ingredients, recipe.expected_saleable_output));
    await q.query(
      `UPDATE recipes SET ingredient_cost = $2, packaging_cost = $3, labour_cost = $4, other_cost = $5,
         batch_direct_cost = $6, direct_cost_per_unit = $7, ingredient_cost_per_unit = $8,
         calc_errors = NULL, stale = false, calculated_at = now() WHERE id = $1`,
      [id, money(direct.ingredients), money(direct.packaging), money(direct.labour), money(direct.other),
       money(direct.total), money(perUnit), money(ingPerUnit)],
    );
    return { entity: 'recipes', id, ok: true };
  } catch (err) {
    if (!(err instanceof CalcError)) throw err;
    await q.query(
      `UPDATE recipes SET calc_errors = $2, direct_cost_per_unit = NULL, ingredient_cost_per_unit = NULL, batch_direct_cost = NULL WHERE id = $1`,
      [id, JSON.stringify(err.errors)],
    );
    return { entity: 'recipes', id, ok: false, errors: err.errors };
  }
}

async function recalcPricing(q: Queryable, recipeId: string, rate: string | null): Promise<RecalculatedOutput | null> {
  const p = (await q.query('SELECT * FROM pricing WHERE recipe_id = $1', [recipeId])).rows[0];
  if (!p) return null;
  const r = (await q.query('SELECT direct_cost_per_unit, ingredient_cost_per_unit, stale FROM recipes WHERE id = $1', [recipeId])).rows[0];
  try {
    if (!r || r.direct_cost_per_unit === null || r.stale) {
      throw new CalcError([{ code: 'RECIPE_NOT_COSTED', message: 'The recipe cost must be calculated first' }]);
    }
    if (rate === null) {
      throw new CalcError([{ code: 'NO_APPROVED_OVERHEAD_RATE', message: 'Approve an overhead recovery rate before pricing' }]);
    }
    const direct = r.direct_cost_per_unit;
    const suggested = must(suggestedPrice(direct, rate, p.target_margin), 'suggested price'); // §2.6.3
    const rounded = p.rounding_step !== null ? must(roundPrice(suggested, p.rounding_step, p.rounding_mode)) : roundMoney(suggested, 2);
    const evaluated =
      { current: p.current_price, proposed: p.proposed_price, suggested: roundMoney(suggested, 2), rounded }[
        p.evaluated_price_type as 'current' | 'proposed' | 'suggested' | 'rounded'
      ];
    if (evaluated === null || evaluated === undefined) {
      throw new CalcError([{ code: 'NO_EVALUATED_PRICE', message: `No ${p.evaluated_price_type} price has been entered`, field: 'evaluated_price_type' }]);
    }
    // Overhead is a share of the price, shown as a breakdown, never added on top again. §2.4.7, §2.6.4
    const b = must(priceBreakdown(evaluated, direct, rate), 'price breakdown');
    const totalCost = new D(direct).plus(b.overhead);
    const margin = must(actualMargin(evaluated, totalCost)); // §2.8.4
    const food = must(foodCostPercent(r.ingredient_cost_per_unit, evaluated)); // §2.8.5, diagnostic only
    const status = must(profitability(evaluated, totalCost)); // §2.8.7
    // The same verdict at today's selling price, when one is recorded.
    let current: (string | null)[] = [null, null, null, null, null];
    if (p.current_price !== null && new D(p.current_price).gt(0)) {
      const cb = must(priceBreakdown(p.current_price, direct, rate), 'current price breakdown');
      const cTotal = new D(direct).plus(cb.overhead);
      current = [
        money(cb.overhead), money(cTotal), money(cb.profit),
        must(actualMargin(p.current_price, cTotal)).toFixed(4),
        must(profitability(p.current_price, cTotal)).status,
      ];
    }
    await q.query(
      `UPDATE pricing SET suggested_price = $2, rounded_price = $3, evaluated_price = $4, overhead_rate = $5,
         overhead_amount = $6, total_cost = $7, profit = $8, actual_margin_pct = $9, food_cost_pct = $10,
         profitability_status = $11, current_overhead_amount = $12, current_total_cost = $13, current_profit = $14,
         current_margin_pct = $15, current_status = $16, calc_errors = NULL, stale = false, calculated_at = now() WHERE id = $1`,
      [p.id, money(suggested), money(new D(rounded)), money(new D(evaluated)), rate, money(b.overhead), money(totalCost),
       money(b.profit), margin.toFixed(4), food.toFixed(4), status.status, ...current],
    );
    return { entity: 'pricing', id: p.id, ok: true };
  } catch (err) {
    if (!(err instanceof CalcError)) throw err;
    await q.query('UPDATE pricing SET calc_errors = $2 WHERE id = $1', [p.id, JSON.stringify(err.errors)]);
    return { entity: 'pricing', id: p.id, ok: false, errors: err.errors };
  }
}
