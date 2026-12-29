import {
  D,
  actualMargin,
  convertUnit,
  convertUnitCost,
  costPerSaleableUnit,
  costPerStandardUnit,
  costPercent,
  foodCostPercent,
  ingredientCost,
  marginStatus,
  priceBreakdown,
  profitability,
  roundMoney,
  roundPrice,
  suggestedPrice,
  totalDirectCost,
  usableUnitCost,
  yieldMetrics,
  type Dec,
  type EngineError,
  type Result,
} from '@egf/engine';
import type { Queryable } from '../db/types';
import { audit } from '../lib/audit';
import { ownUnitsOf, type PackLevel } from '../lib/ingredient-costing';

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
  const out = await recalculateChain(q, businessId, changed);
  if (out.length) await auditRecalculation(q, businessId, changed, out);
  return out;
}

const TRIGGER_TABLE = { ingredient: 'ingredients', recipe: 'recipes', pricing: 'recipes', overhead_rate: 'overhead_rates' } as const;

/**
 * Fix list M12: one audit entry per recalculation, naming what set it off and every record
 * it recalculated. Written by whoever made the change, in the same transaction.
 */
async function auditRecalculation(q: Queryable, businessId: string, changed: Changed, out: RecalculatedOutput[]) {
  const ctx = (await q.query<{ role: string; actor: string }>(`SELECT current_setting('app.role', true) AS role, current_setting('app.actor_id', true) AS actor`)).rows[0]!;
  const actorType = ['super_admin', 'admin', 'consultant'].includes(ctx.role) ? 'staff' : ctx.role === 'client' ? 'client' : ctx.role === 'onboarding' ? 'onboarding' : 'system';
  const entityId = changed.entity === 'ingredient' || changed.entity === 'recipe' ? changed.id : changed.entity === 'pricing' ? changed.recipeId : null;
  await audit(q, {
    actorType, actorId: ctx.actor || null, businessId, action: 'recalculate', entity: TRIGGER_TABLE[changed.entity], entityId,
    after: {
      trigger: changed.entity,
      affected: out.map((o) => ({ entity: o.entity, id: o.id, ok: o.ok, ...(o.errors?.length ? { errors: o.errors.map((e) => e.code) } : {}) })),
    },
  });
}

async function recalculateChain(q: Queryable, businessId: string, changed: Changed): Promise<RecalculatedOutput[]> {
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
    // Costed recipes from before pricing rows were created automatically get theirs now (fix list L8).
    await q.query(
      `INSERT INTO pricing (business_id, recipe_id) SELECT business_id, id FROM recipes
       WHERE business_id = $1 AND direct_cost_per_unit IS NOT NULL AND archived_at IS NULL ON CONFLICT (recipe_id) DO NOTHING`, [businessId]);
    recipeIds = (await q.query<{ recipe_id: string }>('SELECT recipe_id FROM pricing WHERE business_id = $1', [businessId])).rows.map((r) => r.recipe_id);
    pricingOnly = true;
  }

  if (recipeIds.length === 0) return out;
  if (!pricingOnly) await q.query('UPDATE recipes SET stale = true WHERE id = ANY($1::uuid[])', [recipeIds]);
  await q.query('UPDATE pricing SET stale = true WHERE recipe_id = ANY($1::uuid[])', [recipeIds]);

  const rate = await approvedOverheadRate(q, businessId);
  for (const rid of recipeIds) {
    if (!pricingOnly) {
      const costed = await recalcRecipe(q, rid);
      out.push(costed);
      // Fix list L8: a recipe gets its suggested price as soon as it has a cost, at the default
      // 20% target margin (the column default), without waiting for someone to save one.
      if (costed.ok) await q.query('INSERT INTO pricing (business_id, recipe_id) VALUES ($1, $2) ON CONFLICT (recipe_id) DO NOTHING', [businessId, rid]);
    }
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

type IngredientRow = {
  price: string; pack_count: string; qty_per_pack: string; purchase_unit: string; standard_unit: string;
  density_g_per_ml: string | null; costing_method: string; usable_qty: string | null; yield_pct: string | null;
  custom_unit: string | null; custom_unit_qty: string | null; custom_unit_content: string | null;
  bought_unit: string | null; pack_levels: PackLevel[]; piece_qty: string | null; piece_unit: string | null;
  yield_original_qty: string | null; yield_usable_qty: string | null;
};

/**
 * An ingredient's unit costs at full precision, straight from its price and quantities.
 * Recipes cost their lines from this, never from the rounded figure stored for display:
 * with a small standard unit (mg) the stored six decimals would lose money (spec 2.10.5).
 */
function ingredientCosts(ing: IngredientRow) {
  const density = ing.density_g_per_ml ?? undefined;
  const custom = ownUnitsOf(ing);
  // Price per purchase unit (e.g. per litre, or per carton), then per standard unit (e.g. per ml). §2.1.5
  const perPurchaseUnit = must(costPerStandardUnit(ing.price, ing.pack_count, ing.qty_per_pack), 'pack cost');
  const perStandard = must(convertUnitCost(perPurchaseUnit, ing.purchase_unit, ing.standard_unit, density, custom), 'unit conversion');
  const purchasedStd = must(
    convertUnit(new D(ing.pack_count).times(ing.qty_per_pack), ing.purchase_unit, ing.standard_unit, density, custom),
    'unit conversion',
  );
  // §2.1.8 The method chosen on the record decides which cost recipes use.
  let usable = perStandard;
  let yieldPct: Dec | null = ing.yield_pct === null ? null : new D(ing.yield_pct);
  let usableStd: Dec | null = null;
  // A weighed yield is a proportion: 8 usable out of 10 applies to whatever quantity was bought this time.
  const weighed = ing.yield_original_qty !== null && ing.yield_usable_qty !== null && ing.costing_method !== 'standard';
  if (weighed) {
    yieldPct = must(yieldMetrics(ing.yield_original_qty!, ing.yield_usable_qty!), 'yield').yieldPct;
    usableStd = purchasedStd.times(ing.yield_usable_qty!).div(ing.yield_original_qty!);
    usable = must(usableUnitCost(ing.price, usableStd), 'usable cost');
  } else if (ing.costing_method === 'direct_usable') {
    if (ing.usable_qty === null) {
      throw new CalcError([{ code: 'MISSING_YIELD', message: 'Enter the usable quantity for direct usable costing', field: 'usable_qty' }]);
    }
    // Yield % = usable ÷ purchased × 100; refuses a usable quantity above what was bought. §2.1.6
    yieldPct = must(yieldMetrics(purchasedStd, ing.usable_qty), 'yield').yieldPct;
    usableStd = new D(ing.usable_qty);
    usable = must(usableUnitCost(ing.price, usableStd), 'usable cost');
  } else if (ing.costing_method === 'yield_adjusted') {
    // §2.1.6: a weighed usable quantity gives the yield, so it need not be typed in as well.
    if (yieldPct === null && ing.usable_qty !== null) yieldPct = must(yieldMetrics(purchasedStd, ing.usable_qty), 'yield').yieldPct;
    if (yieldPct === null) {
      throw new CalcError([{ code: 'MISSING_YIELD', message: 'Enter the yield percentage for yield-adjusted costing', field: 'yield_pct' }]);
    }
    if (yieldPct.lte(0) || yieldPct.gt(100)) {
      throw new CalcError([{ code: 'INVALID_YIELD', message: 'Yield must be above 0% and no more than 100%', field: 'yield_pct' }]);
    }
    // Price ÷ usable quantity; the trimming loss is inside this cost and is never charged again. §2.1.6
    usableStd = purchasedStd.times(yieldPct).div(100);
    usable = must(usableUnitCost(ing.price, usableStd), 'yield');
  }
  return { perStandard, usable, purchasedStd, usableStd, yieldPct };
}

async function recalcIngredient(q: Queryable, id: string): Promise<RecalculatedOutput> {
  const ing = (await q.query('SELECT * FROM ingredients WHERE id = $1', [id])).rows[0];
  if (!ing) return { entity: 'ingredients', id, ok: false, errors: [{ code: 'NOT_FOUND', message: 'Ingredient not found' }] };
  try {
    const { perStandard, usable, purchasedStd, usableStd, yieldPct } = ingredientCosts(ing);
    const lossPct = yieldPct === null ? null : new D(100).minus(yieldPct);
    await q.query(
      `UPDATE ingredients SET cost_per_standard_unit = $2, usable_unit_cost = $3, purchased_std_qty = $4, yield_pct = $5, loss_pct = $6, usable_std_qty = $7,
         calc_errors = NULL, stale = false, calculated_at = now() WHERE id = $1`,
      [id, qty(perStandard), qty(usable), qty(purchasedStd), yieldPct === null ? null : yieldPct.toFixed(6), lossPct === null ? null : lossPct.toFixed(6), usableStd === null ? null : qty(usableStd)],
    );
    return { entity: 'ingredients', id, ok: true };
  } catch (err) {
    if (!(err instanceof CalcError)) throw err;
    await q.query('UPDATE ingredients SET cost_per_standard_unit = NULL, usable_unit_cost = NULL, purchased_std_qty = NULL, usable_std_qty = NULL, calc_errors = $2 WHERE id = $1', [id, JSON.stringify(err.errors)]);
    return { entity: 'ingredients', id, ok: false, errors: err.errors };
  }
}

/** One line of a recipe, costed from its ingredient record, or the reason it cannot be. */
export type LineCosting = {
  id: string; ingredientId: string; name: string; qty: string; unit: string; standardUnit: string;
  /** Effective cost of one standard unit, and of one of the unit this line is measured in. */
  unitCost: Dec | null; perLineUnit: Dec | null; cost: Dec | null;
  yieldPct: string | null; yieldMethod: string | null; error: EngineError | null;
};

/** Every line of a recipe at full precision, in the order it was entered (§2.2.5). Reads only. */
export async function costLines(q: Queryable, recipeId: string): Promise<LineCosting[]> {
  const rows = (
    await q.query(
      `SELECT l.id, l.ingredient_id, l.qty, l.unit, i.name, i.standard_unit, i.usable_unit_cost, i.density_g_per_ml,
              i.price, i.pack_count, i.qty_per_pack, i.purchase_unit, i.costing_method, i.usable_qty, i.yield_pct, i.yield_method,
              i.custom_unit, i.custom_unit_qty, i.custom_unit_content, i.bought_unit, i.pack_levels, i.piece_qty, i.piece_unit,
              i.yield_original_qty, i.yield_usable_qty
       FROM recipe_lines l JOIN ingredients i ON i.id = l.ingredient_id WHERE l.recipe_id = $1 ORDER BY l.position NULLS LAST, i.name, l.id`,
      [recipeId],
    )
  ).rows;
  return rows.map((l) => {
    const line = {
      id: l.id, ingredientId: l.ingredient_id, name: l.name, qty: l.qty, unit: l.unit, standardUnit: l.standard_unit,
      yieldPct: l.costing_method === 'standard' ? null : l.yield_pct, yieldMethod: l.costing_method === 'standard' ? null : l.yield_method,
    };
    const failed = (unitCost: Dec | null, error: EngineError): LineCosting => ({ ...line, unitCost, perLineUnit: null, cost: null, error });
    const uncosted = { code: 'INGREDIENT_NOT_COSTED', message: `${l.name} has no calculated cost`, field: l.id };
    if (l.usable_unit_cost === null) return failed(null, uncosted);
    // Full precision from the ingredient's own price and quantities, not the stored six-decimal figure (§2.10.5).
    let unitCost: Dec;
    try {
      unitCost = ingredientCosts(l).usable;
    } catch (err) {
      if (!(err instanceof CalcError)) throw err;
      return failed(null, uncosted);
    }
    try {
      const inStd = must(convertUnit(l.qty, l.unit, l.standard_unit, l.density_g_per_ml ?? undefined, ownUnitsOf(l)), l.name);
      const cost = must(ingredientCost(inStd, unitCost), l.name); // §2.2.5
      return { ...line, unitCost, perLineUnit: cost.div(l.qty), cost, error: null };
    } catch (err) {
      if (!(err instanceof CalcError)) throw err;
      return failed(unitCost, { ...err.errors[0]!, field: l.id });
    }
  });
}

/**
 * Packaging, labour and other direct costs of one batch. A line that points at a shared packaging
 * item is costed from that item's purchase, at full precision (§2.3.3).
 */
export async function costDirectItems(q: Queryable, recipeId: string) {
  const rows = (
    await q.query(
      `SELECT d.id, d.kind, d.description, d.qty, d.unit_cost, k.price AS item_price, k.pack_count AS item_packs, k.units_per_pack AS item_units
       FROM direct_cost_items d LEFT JOIN packaging_items k ON k.id = d.packaging_item_id WHERE d.recipe_id = $1 ORDER BY d.kind, d.description, d.id`, [recipeId])
  ).rows;
  return rows.map((i) => {
    const unitCost: Dec = i.item_price !== null ? must(costPerStandardUnit(i.item_price, i.item_packs, i.item_units), 'packaging') : new D(i.unit_cost);
    return { id: i.id as string, kind: i.kind as 'packaging' | 'labour' | 'other', description: i.description as string, qty: i.qty as string, unitCost, amount: unitCost.times(i.qty), linked: i.item_price !== null };
  });
}

async function recalcRecipe(q: Queryable, id: string): Promise<RecalculatedOutput> {
  const recipe = (await q.query('SELECT * FROM recipes WHERE id = $1', [id])).rows[0];
  if (!recipe) return { entity: 'recipes', id, ok: false, errors: [{ code: 'NOT_FOUND', message: 'Recipe not found' }] };
  try {
    const lines = await costLines(q, id);
    if (lines.length === 0) {
      // Spec 2.10.4: no misleading figure. A product with no ingredients has no cost yet, not a cost of zero.
      throw new CalcError([{ code: 'NO_INGREDIENTS', message: 'Add at least one ingredient to cost this recipe', field: 'lines' }]);
    }
    // A line that cannot be costed keeps no earlier figure, and every such line is named, not only the first.
    for (const l of lines) await q.query('UPDATE recipe_lines SET line_cost = $2 WHERE id = $1', [l.id, l.cost === null ? null : money(l.cost)]);
    const bad = lines.flatMap((l) => (l.error ? [l.error] : []));
    if (bad.length) throw new CalcError(bad);
    const lineCosts = lines.map((l) => l.cost!);
    const items = await costDirectItems(q, id);
    const direct = must(
      totalDirectCost({
        ingredients: lineCosts,
        packaging: items.filter((i) => i.kind === 'packaging').map((i) => i.amount),
        labour: items.filter((i) => i.kind === 'labour').map((i) => ({ key: i.id, amount: i.amount })),
        other: items.filter((i) => i.kind === 'other').map((i) => i.amount),
      }),
    );
    // Per saleable unit, not per produced unit. §2.2.8
    const perUnit = must(costPerSaleableUnit(direct.total, recipe.expected_saleable_output));
    const ingPerUnit = must(costPerSaleableUnit(direct.ingredients, recipe.expected_saleable_output));
    const packPerUnit = must(costPerSaleableUnit(direct.packaging, recipe.expected_saleable_output));
    // §2.9.5 An approved costing whose figures move is flagged for review; the approved snapshot stays in `versions`.
    const moved = recipe.status === 'approved' && recipe.direct_cost_per_unit !== null && money(perUnit) !== String(recipe.direct_cost_per_unit);
    await q.query(
      `UPDATE recipes SET ingredient_cost = $2, packaging_cost = $3, labour_cost = $4, other_cost = $5,
         batch_direct_cost = $6, direct_cost_per_unit = $7, ingredient_cost_per_unit = $8, packaging_cost_per_unit = $9,
         changed_since_approval = changed_since_approval OR $10,
         calc_errors = NULL, stale = false, calculated_at = now() WHERE id = $1`,
      [id, money(direct.ingredients), money(direct.packaging), money(direct.labour), money(direct.other),
       money(direct.total), money(perUnit), money(ingPerUnit), money(packPerUnit), moved],
    );
    return { entity: 'recipes', id, ok: true };
  } catch (err) {
    if (!(err instanceof CalcError)) throw err;
    await q.query(
      `UPDATE recipes SET calc_errors = $2, direct_cost_per_unit = NULL, ingredient_cost_per_unit = NULL, batch_direct_cost = NULL,
         ingredient_cost = NULL, packaging_cost = NULL, labour_cost = NULL, other_cost = NULL, packaging_cost_per_unit = NULL WHERE id = $1`,
      [id, JSON.stringify(err.errors)],
    );
    return { entity: 'recipes', id, ok: false, errors: err.errors };
  }
}

async function recalcPricing(q: Queryable, recipeId: string, rate: string | null): Promise<RecalculatedOutput | null> {
  const p = (await q.query('SELECT * FROM pricing WHERE recipe_id = $1', [recipeId])).rows[0];
  if (!p) return null;
  const r = (await q.query('SELECT direct_cost_per_unit, ingredient_cost_per_unit, packaging_cost_per_unit, expected_saleable_output, stale, status FROM recipes WHERE id = $1', [recipeId])).rows[0];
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
    // §2.8.6 Each cost as a share of the evaluated price; §2.8.7 margin against target.
    const packPct = must(costPercent(r.packaging_cost_per_unit ?? 0, evaluated));
    const overheadPct = must(costPercent(b.overhead, evaluated));
    const directPct = must(costPercent(direct, evaluated));
    const totalPct = must(costPercent(totalCost, evaluated));
    const target = must(marginStatus(margin, p.target_margin));
    if (r.status === 'approved' && p.suggested_price !== null && money(suggested) !== String(p.suggested_price)) {
      await q.query('UPDATE recipes SET changed_since_approval = true WHERE id = $1', [recipeId]);
    }
    // Fix list M5: the same full breakdown at each price, so they can be read side by side
    // whichever one is being assessed. Nothing here changes the assessed price.
    const assess = (price: Dec | string | null) => {
      if (price === null || !new D(price).gt(0)) return null;
      const pb = must(priceBreakdown(price, direct, rate), 'price breakdown');
      const total = new D(direct).plus(pb.overhead);
      const m = must(actualMargin(price, total));
      return {
        price: money(new D(price)), overhead: money(pb.overhead), totalCost: money(total), profit: money(pb.profit),
        marginPct: m.toFixed(4), foodCostPct: must(foodCostPercent(r.ingredient_cost_per_unit, price)).toFixed(4),
        packagingCostPct: must(costPercent(r.packaging_cost_per_unit ?? 0, price)).toFixed(4),
        overheadPct: must(costPercent(pb.overhead, price)).toFixed(4),
        directCostPct: must(costPercent(direct, price)).toFixed(4),
        totalCostPct: must(costPercent(total, price)).toFixed(4),
        status: must(profitability(price, total)).status, marginStatus: must(marginStatus(m, p.target_margin)),
      };
    };
    const assessments = {
      suggested: assess(roundMoney(suggested, 2)), rounded: assess(rounded),
      current: assess(p.current_price), proposed: assess(p.proposed_price),
    };
    // Fix list M13: per-unit figures times the saleable output (§2.5.5).
    const output = new D(r.expected_saleable_output);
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
         current_margin_pct = $15, current_status = $16, packaging_cost_pct = $17, overhead_pct = $18, direct_cost_pct = $19,
         total_cost_pct = $20, margin_status = $21, price_assessments = $22, overhead_per_batch = $23, total_cost_per_batch = $24,
         calc_errors = NULL, stale = false, calculated_at = now() WHERE id = $1`,
      [p.id, money(suggested), money(new D(rounded)), money(new D(evaluated)), rate, money(b.overhead), money(totalCost),
       money(b.profit), margin.toFixed(4), food.toFixed(4), status.status, ...current,
       packPct.toFixed(4), overheadPct.toFixed(4), directPct.toFixed(4), totalPct.toFixed(4), target,
       JSON.stringify(assessments), money(b.overhead.times(output)), money(totalCost.times(output))],
    );
    return { entity: 'pricing', id: p.id, ok: true };
  } catch (err) {
    if (!(err instanceof CalcError)) throw err;
    // An approved costing that had a price and now has none has moved (§2.9.5).
    if (p.suggested_price !== null) await q.query(`UPDATE recipes SET changed_since_approval = true WHERE id = $1 AND status = 'approved'`, [recipeId]);
    // Fix list L9: no earlier figure is left standing beside the error.
    await q.query(
      `UPDATE pricing SET calc_errors = $2, suggested_price = NULL, rounded_price = NULL, evaluated_price = NULL, overhead_rate = NULL,
         overhead_amount = NULL, total_cost = NULL, profit = NULL, actual_margin_pct = NULL, food_cost_pct = NULL, profitability_status = NULL,
         current_overhead_amount = NULL, current_total_cost = NULL, current_profit = NULL, current_margin_pct = NULL, current_status = NULL,
         packaging_cost_pct = NULL, overhead_pct = NULL, direct_cost_pct = NULL, total_cost_pct = NULL, margin_status = NULL,
         price_assessments = NULL, overhead_per_batch = NULL, total_cost_per_batch = NULL WHERE id = $1`,
      [p.id, JSON.stringify(err.errors)]);
    return { entity: 'pricing', id: p.id, ok: false, errors: err.errors };
  }
}
