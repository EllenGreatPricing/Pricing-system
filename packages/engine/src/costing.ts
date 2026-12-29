import { D, type Dec, type Num, type Result, abort, guard, num, ok, sum } from './result';
import { convertUnit, unitDimension } from './units';

/** §2.1.5 Price ÷ (packs × qty per pack). */
export function costPerStandardUnit(price: Num, packs: Num, qtyPerPack: Num): Result<Dec> {
  return guard(() => {
    const p = num(price, 'price', { min: 'zero' });
    const n = num(packs, 'packs', { min: 'positive' });
    const q = num(qtyPerPack, 'qtyPerPack', { min: 'positive' });
    return ok(p.div(n.times(q)));
  });
}

/** §2.1.6 Yield % = usable ÷ purchased × 100; loss % = 100 − yield. */
export function yieldMetrics(purchased: Num, usable: Num): Result<{ yieldPct: Dec; lossPct: Dec }> {
  return guard(() => {
    const p = num(purchased, 'purchased', { min: 'positive' });
    const u = num(usable, 'usable', { min: 'zero' });
    if (u.gt(p)) abort('USABLE_EXCEEDS_PURCHASED', 'Usable quantity cannot exceed purchased quantity', 'usable');
    const yieldPct = u.div(p).times(100);
    return ok({ yieldPct, lossPct: new D(100).minus(yieldPct) });
  });
}

/** §2.1.6 Price ÷ usable quantity. Loss is absorbed here once and never charged again. */
export function usableUnitCost(price: Num, usableQty: Num): Result<Dec> {
  return guard(() => {
    const p = num(price, 'price', { min: 'zero' });
    const u = num(usableQty, 'usableQty', { min: 'positive' });
    return ok(p.div(u));
  });
}

/** §2.2.5 Quantity × cost per unit. */
export function ingredientCost(recipeQty: Num, unitCost: Num): Result<Dec> {
  return guard(() => {
    const q = num(recipeQty, 'recipeQty', { min: 'zero' });
    const c = num(unitCost, 'unitCost', { min: 'zero' });
    return ok(q.times(c));
  });
}

/** §2.2.6 Proportional scaling. */
export function scaleRecipe(
  lines: { id: string; qty: Num }[],
  originalOutput: Num,
  newOutput: Num,
): Result<{ factor: Dec; lines: { id: string; qty: Dec }[] }> {
  return guard(() => {
    const o = num(originalOutput, 'originalOutput', { min: 'positive' });
    const n = num(newOutput, 'newOutput', { min: 'positive' });
    const factor = n.div(o);
    return ok({
      factor,
      lines: lines.map((l) => ({ id: l.id, qty: num(l.qty, `lines.${l.id}.qty`, { min: 'zero' }).times(factor) })),
    });
  });
}

/** Batch scaling factor = new production batch size ÷ original recipe batch size, both in the recipe's batch unit. */
export function batchScaleFactor(originalBatch: Num, newBatch: Num): Result<Dec> {
  return guard(() => ok(num(newBatch, 'newBatch', { min: 'positive' }).div(num(originalBatch, 'originalBatch', { min: 'positive' }))));
}

export type Measure = { qty: Num; unit: string };

/** Portions a batch would give if nothing were lost: 20 kg at 500 g a portion is 40. Refused where the two units do not convert. */
export function theoreticalPortions(output: Measure, portion: Measure): Result<Dec> {
  return guard(() => {
    const size = num(portion.qty, 'portion', { min: 'positive' });
    const made = convertUnit(num(output.qty, 'output', { min: 'positive' }), output.unit, portion.unit);
    return made.ok ? ok(made.value.div(size)) : made;
  });
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isMeasure = (u: string) => unitDimension(u) === 'weight' || unitDimension(u) === 'volume';

/**
 * The most a batch could give for sale, in the unit it is sold in: the production output itself
 * where both are counted alike, or the portions it divides into. Null where nothing links the
 * two units (2 trays, sold as slices), so there is nothing to check a saleable figure against.
 */
export function mostSaleable(output: Measure, saleableUnit: string, portion?: Measure | null): Dec | null {
  if (sameName(output.unit, saleableUnit)) return new D(String(output.qty));
  if (portion && !isMeasure(saleableUnit)) {
    const p = theoreticalPortions(output, portion);
    if (p.ok) return p.value;
  }
  const same = convertUnit(output.qty, output.unit, saleableUnit);
  return same.ok ? same.value : null;
}

/** §2.2.8 Uses saleable output, not produced output. */
export function costPerSaleableUnit(batchCost: Num, saleableOutput: Num): Result<Dec> {
  return guard(() => {
    const c = num(batchCost, 'batchCost', { min: 'zero' });
    const s = num(saleableOutput, 'saleableOutput', { min: 'positive' });
    return ok(c.div(s));
  });
}

export type DirectCostInput = {
  ingredients: Num[];
  packaging: Num[];
  labour: { key: string; amount: Num }[];
  other: Num[];
};

export type DirectCostBreakdown = { ingredients: Dec; packaging: Dec; labour: Dec; other: Dec; total: Dec };

/** §2.3 Sum of direct costs. Labour is counted once only. */
export function totalDirectCost(input: DirectCostInput): Result<DirectCostBreakdown> {
  return guard(() => {
    const seen = new Set<string>();
    for (const l of input.labour) {
      if (seen.has(l.key)) abort('DUPLICATE_LABOUR', `Labour item "${l.key}" is counted more than once`, 'labour');
      seen.add(l.key);
    }
    const ingredients = sum(input.ingredients.map((v, i) => num(v, `ingredients.${i}`, { min: 'zero' })));
    const packaging = sum(input.packaging.map((v, i) => num(v, `packaging.${i}`, { min: 'zero' })));
    const labour = sum(input.labour.map((l) => num(l.amount, `labour.${l.key}`, { min: 'zero' })));
    const other = sum(input.other.map((v, i) => num(v, `other.${i}`, { min: 'zero' })));
    return ok({ ingredients, packaging, labour, other, total: ingredients.plus(packaging).plus(labour).plus(other) });
  });
}

/** 'monthly' is an amount for its own month only; 'every_month' recurs from its month onwards. */
export type ExpenseFrequency = 'daily' | 'weekly' | 'fortnightly' | 'monthly' | 'every_month' | 'quarterly' | 'annual' | 'one_off';

/**
 * §2.4.2 Monthly equivalent: annual ÷ 12, quarterly ÷ 3, weekly × 52 ÷ 12,
 * fortnightly × 26 ÷ 12, daily × 365 ÷ 12. A one-off cost counts in full in its own month.
 */
export function monthlyEquivalent(amount: Num, frequency: ExpenseFrequency): Result<Dec> {
  return guard(() => {
    const a = num(amount, 'amount', { min: 'zero' });
    switch (frequency) {
      case 'monthly':
      case 'every_month':
      case 'one_off':
        return ok(a);
      case 'daily':
        return ok(a.times(365).div(12));
      case 'fortnightly':
        return ok(a.times(26).div(12));
      case 'annual':
        return ok(a.div(12));
      case 'quarterly':
        return ok(a.div(3));
      case 'weekly':
        return ok(a.times(52).div(12));
      default:
        return abort('UNKNOWN_FREQUENCY', `Unknown frequency "${String(frequency)}"`, 'frequency');
    }
  });
}
