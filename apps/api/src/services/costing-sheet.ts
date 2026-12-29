/**
 * The Product Costing Sheet: everything known about what one product costs, worked out from the
 * recipe as it stands and the ingredient records as they are now, at full precision. The recipe
 * costing screen, its live preview and the sheet itself all read this one function, so they
 * cannot disagree. The ingredient cost here is one part of the product's cost: packaging, labour,
 * other direct costs and overhead are carried beside it and never folded into it.
 */
import { D, batchScaleFactor, convertUnit, foodCostPercent, mostSaleable, theoreticalPortions, type Dec } from '@egf/engine';
import type { Queryable } from '../db/types';
import { notFound } from '../errors';
import { costDirectItems, costLines } from './recalculate';

type RecipeRow = Record<string, any>;
const money = (d: Dec | null) => (d === null ? null : d.toFixed(4));
const quantity = (d: Dec | null) => (d === null ? null : d.toFixed(6));
const sum = (v: Dec[]) => v.reduce((t, x) => t.plus(x), new D(0));

/** Why a saleable output cannot be right for what the batch produces, or null when nothing is wrong with it. */
export function outputProblem(r: RecipeRow): string | null {
  const portion = r.portion_qty ? { qty: r.portion_qty, unit: r.portion_unit } : null;
  const most = mostSaleable({ qty: r.expected_output, unit: r.production_unit }, r.output_unit, portion);
  if (most === null || new D(r.expected_saleable_output).lte(most)) return null;
  return r.production_unit.trim().toLowerCase() === r.output_unit.trim().toLowerCase()
    ? 'Saleable output cannot exceed produced output'
    : `Saleable output cannot exceed produced output: ${new D(r.expected_output)} ${r.production_unit} gives at most ${most.toDecimalPlaces(2, D.ROUND_DOWN)} ${portion && !convertUnit(1, r.production_unit, r.output_unit).ok ? `at ${new D(portion.qty)} ${portion.unit} each` : r.output_unit}`;
}

/**
 * `known` marks the outputs a draft has not given yet, so nothing is worked out from them.
 * `approved` adds the latest approved version beside today's figures (staff only).
 */
export async function costingSheet(q: Queryable, recipeId: string, opts: { approved?: boolean; known?: { output: boolean; saleable: boolean } } = {}) {
  const r = (await q.query<RecipeRow>(
    `SELECT r.*, b.business_name, p.current_price, p.overhead_rate, p.overhead_amount, p.total_cost, p.calc_errors AS pricing_errors
     FROM recipes r JOIN businesses b ON b.id = r.business_id LEFT JOIN pricing p ON p.recipe_id = r.id WHERE r.id = $1`, [recipeId])).rows[0];
  if (!r) throw notFound('Recipe');
  const known = opts.known ?? { output: true, saleable: true };
  const lines = await costLines(q, recipeId);
  const items = await costDirectItems(q, recipeId);

  // No total that leaves a line out: it would read as cheaper than the product is.
  const complete = lines.length > 0 && lines.every((l) => l.cost !== null);
  const ingredients = complete ? sum(lines.map((l) => l.cost!)) : null;
  const kind = (k: string) => sum(items.filter((i) => i.kind === k).map((i) => i.amount));
  const other = sum(items.map((i) => i.amount));
  const problem = known.output && known.saleable ? outputProblem(r) : null;
  const saleable = known.saleable && !problem ? new D(r.expected_saleable_output) : null;
  const perUnit = (v: Dec | null) => (v === null || saleable === null ? null : v.div(saleable));
  const ingredientPerUnit = perUnit(ingredients);

  const portion = r.portion_qty ? { qty: r.portion_qty as string, unit: r.portion_unit as string } : null;
  const theoretical = known.output && portion ? theoreticalPortions({ qty: r.expected_output, unit: r.production_unit }, portion) : null;
  // Sold by weight or volume: the cost of one kilogram says little about a 500 g serving, so give that too.
  const portionOfUnit = portion && !['portion', 'portions'].includes(r.output_unit) ? convertUnit(portion.qty, portion.unit, r.output_unit) : null;

  const scale = r.batch_size && r.production_batch_size ? batchScaleFactor(r.batch_size, r.production_batch_size) : null;
  const factor = scale?.ok ? scale.value : null;
  const times = (v: Dec | null) => (factor === null || v === null ? null : v.times(factor));

  const price = r.current_price === null ? null : new D(r.current_price);
  const share = price && ingredientPerUnit && price.gt(0) ? foodCostPercent(ingredientPerUnit, price) : null;

  const v = opts.approved
    ? (await q.query<{ version_no: number; approved_at: string; snapshot: any }>(
        `SELECT version_no, approved_at, snapshot FROM versions WHERE entity = 'recipes' AND entity_id = $1 ORDER BY version_no DESC LIMIT 1`, [recipeId])).rows[0]
    : undefined;

  return {
    product: {
      id: r.id, name: r.name, business: { id: r.business_id, name: r.business_name }, category: r.category, description: r.description, notes: r.notes,
      currentSellingPrice: r.current_price as string | null,
    },
    recipe: {
      status: r.status, versionNo: r.version_no, changedSinceApproval: r.changed_since_approval, updatedAt: r.updated_at,
      batchSize: r.batch_size as string | null, batchUnit: r.batch_unit as string | null,
      productionBatchSize: r.production_batch_size as string | null, scalingFactor: factor?.toDecimalPlaces(10).toString() ?? null,
    },
    ingredients: lines.map((l) => ({
      id: l.id, ingredientId: l.ingredientId, name: l.name, qty: l.qty, unit: l.unit,
      // Per standard unit as the ingredient record has it, and the same cost in the unit this recipe measures in.
      standardUnit: l.standardUnit, effectiveUnitCost: quantity(l.unitCost), costPerRecipeUnit: quantity(l.perLineUnit),
      yieldPct: l.yieldPct, yieldMethod: l.yieldMethod, cost: money(l.cost), error: l.error?.message ?? null,
      scaledQty: quantity(times(new D(l.qty))), scaledCost: money(times(l.cost)),
    })),
    output: {
      production: known.output ? { qty: r.expected_output as string, unit: r.production_unit as string } : null,
      saleable: known.saleable ? { qty: r.expected_saleable_output as string, unit: r.output_unit as string } : null,
      unit: r.output_unit as string,
      portion, portionText: r.portion_size as string | null,
      theoreticalPortions: theoretical?.ok ? quantity(theoretical.value) : null,
      problem,
    },
    ingredientCost: {
      batch: money(ingredients), perSaleableUnit: money(ingredientPerUnit),
      perPortion: portionOfUnit?.ok && ingredientPerUnit ? money(ingredientPerUnit.times(portionOfUnit.value)) : null,
    },
    /** The batch being planned: the same recipe, every quantity times the scaling factor. */
    scaled: factor === null ? null : {
      ingredientCost: money(times(ingredients)), otherDirectCost: money(times(other)), directCost: money(times(ingredients === null ? null : ingredients.plus(other))),
      production: known.output ? quantity(times(new D(r.expected_output))) : null, saleable: known.saleable ? quantity(times(new D(r.expected_saleable_output))) : null,
      directCosts: items.map((i) => ({ kind: i.kind, description: i.description, qty: quantity(times(new D(i.qty))), cost: money(times(i.amount)) })),
    },
    currentPriceCheck: price && ingredientPerUnit
      ? { price: r.current_price as string, afterIngredients: money(price.minus(ingredientPerUnit)), ingredientPct: share?.ok ? share.value.toFixed(4) : null } : null,
    // What the later parts of the costing add to the ingredient cost.
    otherCosts: {
      items: items.map((i) => ({ id: i.id, kind: i.kind, description: i.description, qty: i.qty, unitCost: money(i.unitCost), cost: money(i.amount), fromPackagingList: i.linked })),
      perUnit: { packaging: money(perUnit(kind('packaging'))), labour: money(perUnit(kind('labour'))), other: money(perUnit(kind('other'))) },
      packaging: money(kind('packaging')), labour: money(kind('labour')), other: money(kind('other')),
      batchDirectCost: money(ingredients === null ? null : ingredients.plus(other)), directCostPerUnit: money(perUnit(ingredients === null ? null : ingredients.plus(other))),
      overheadRate: r.overhead_rate as string | null, overheadPerUnit: r.overhead_amount as string | null, totalCostPerUnit: r.total_cost as string | null,
    },
    approved: v ? {
      versionNo: v.version_no, approvedAt: v.approved_at,
      ingredientCost: (v.snapshot.ingredient_cost ?? null) as string | null, ingredientCostPerUnit: (v.snapshot.ingredient_cost_per_unit ?? null) as string | null,
      directCostPerUnit: (v.snapshot.direct_cost_per_unit ?? null) as string | null,
      ingredients: ((v.snapshot.lines ?? []) as any[]).map((l) => ({ ingredientId: l.ingredient_id, name: l.ingredient_name, qty: l.qty, unit: l.unit, unitCost: l.ingredient_unit_cost ?? null, standardUnit: l.ingredient_unit ?? null, cost: l.line_cost })),
    } : null,
    errors: r.calc_errors as { code: string; message: string }[] | null,
  };
}
export type CostingSheet = Awaited<ReturnType<typeof costingSheet>>;
