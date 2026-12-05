import { D, type Dec, type Num, type Result, abort, guard, num, ok } from './result';

export type Dimension = 'weight' | 'volume' | 'count';

/** Factor to the dimension's base unit (g, ml, pc). */
const UNITS: Record<string, { dim: Dimension; toBase: string }> = {
  mg: { dim: 'weight', toBase: '0.001' },
  g: { dim: 'weight', toBase: '1' },
  kg: { dim: 'weight', toBase: '1000' },
  oz: { dim: 'weight', toBase: '28.349523125' },
  lb: { dim: 'weight', toBase: '453.59237' },
  ml: { dim: 'volume', toBase: '1' },
  cl: { dim: 'volume', toBase: '10' },
  l: { dim: 'volume', toBase: '1000' },
  tsp: { dim: 'volume', toBase: '5' },
  tbsp: { dim: 'volume', toBase: '15' },
  cup: { dim: 'volume', toBase: '250' },
  pc: { dim: 'count', toBase: '1' },
  each: { dim: 'count', toBase: '1' },
  dozen: { dim: 'count', toBase: '12' },
};

const ALIASES: Record<string, string> = {
  gram: 'g', grams: 'g', gramme: 'g', grammes: 'g',
  kilogram: 'kg', kilograms: 'kg', kgs: 'kg',
  milligram: 'mg', milligrams: 'mg',
  ounce: 'oz', ounces: 'oz', lbs: 'lb', pound: 'lb', pounds: 'lb',
  litre: 'l', litres: 'l', liter: 'l', liters: 'l', ltr: 'l',
  millilitre: 'ml', millilitres: 'ml', milliliter: 'ml', milliliters: 'ml',
  centilitre: 'cl', centiliter: 'cl',
  teaspoon: 'tsp', teaspoons: 'tsp', tablespoon: 'tbsp', tablespoons: 'tbsp', cups: 'cup',
  piece: 'pc', pieces: 'pc', pcs: 'pc', unit: 'pc', units: 'pc', dozens: 'dozen',
  portion: 'pc', portions: 'pc', item: 'pc', items: 'pc',
};

function canonical(unit: string): string | null {
  if (typeof unit !== 'string') return null;
  const u = unit.trim().toLowerCase();
  const name = ALIASES[u] ?? u;
  return UNITS[name] ? name : null;
}

export function unitDimension(unit: string): Dimension | null {
  const c = canonical(unit);
  return c ? UNITS[c]!.dim : null;
}

function lookup(unit: string, field: string) {
  const c = canonical(unit);
  if (!c) abort('UNKNOWN_UNIT', `Unknown unit "${unit}"`, field);
  return UNITS[c]!;
}

/** Ratio (mul ÷ div) such that qty_in_from × mul ÷ div = qty_in_to. Kept as a pair so we multiply before dividing. */
function factor(from: string, to: string, density?: Num): { mul: Dec; div: Dec } {
  const f = lookup(from, 'from');
  const t = lookup(to, 'to');
  const fromBase = new D(f.toBase);
  const toBase = new D(t.toBase);
  if (f.dim === t.dim) return { mul: fromBase, div: toBase };
  const massVolume = (a: Dimension, b: Dimension) =>
    (a === 'weight' && b === 'volume') || (a === 'volume' && b === 'weight');
  if (!massVolume(f.dim, t.dim)) {
    abort('INCOMPATIBLE_UNITS', `Cannot convert ${f.dim} (${from}) to ${t.dim} (${to})`);
  }
  if (density === undefined || density === null) {
    abort('INCOMPATIBLE_UNITS', `Converting ${f.dim} to ${t.dim} needs a density (g per ml)`, 'density');
  }
  const rho = num(density, 'density', { min: 'positive' });
  // weight(g) = volume(ml) × rho
  return f.dim === 'volume'
    ? { mul: fromBase.times(rho), div: toBase }
    : { mul: fromBase, div: rho.times(toBase) };
}

export function convertUnit(qty: Num, from: string, to: string, densityGPerMl?: Num): Result<Dec> {
  return guard(() => {
    const q = num(qty, 'qty');
    const f = factor(from, to, densityGPerMl);
    return ok(q.times(f.mul).div(f.div));
  });
}

/** Convert a cost per `from` unit into a cost per `to` unit (₦2,600 per L → ₦2.60 per ml). */
export function convertUnitCost(costPerFromUnit: Num, from: string, to: string, densityGPerMl?: Num): Result<Dec> {
  return guard(() => {
    const c = num(costPerFromUnit, 'cost', { min: 'zero' });
    const f = factor(from, to, densityGPerMl);
    return ok(c.times(f.div).div(f.mul));
  });
}
