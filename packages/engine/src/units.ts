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

/**
 * A unit that belongs to one ingredient (spec 2.1.3): a pack such as a tin, bag, carton,
 * bottle or sachet, or any other name the business buys or measures in. One of it holds
 * `qty` of `unit`, which must be a built-in unit: 1 carton = 20 l, 1 tin = 400 g, 1 tin = 1 pc.
 */
export type CustomUnit = { name: string; qty: Num; unit: string };

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether a custom unit can be used: a name that is not a built-in unit, a positive quantity and a built-in content unit. */
export function validateCustomUnit(custom: CustomUnit): Result<true> {
  return guard(() => {
    if (typeof custom.name !== 'string' || custom.name.trim() === '') abort('INVALID_CUSTOM_UNIT', 'Give the unit a name', 'name');
    if (canonical(custom.name)) abort('INVALID_CUSTOM_UNIT', `"${custom.name}" is already a standard unit`, 'name');
    if (!canonical(custom.unit)) abort('UNKNOWN_UNIT', `Unknown unit "${custom.unit}"`, 'unit');
    num(custom.qty, 'qty', { min: 'positive' });
    return ok(true as const);
  });
}

/**
 * The units that belong to one ingredient. Several when it is packed in levels: 1 carton = 20 l
 * and 1 container = 5 l. An entry named "pc" says what one piece weighs or holds (1 pc = 50 g):
 * the only way a count is ever turned into a weight or a volume.
 */
export type OwnUnits = CustomUnit | readonly CustomUnit[] | null;
const listOf = (own?: OwnUnits): readonly CustomUnit[] => (!own ? [] : Array.isArray(own) ? own : [own as CustomUnit]);

type Side = { dim: Dimension; base: Dec };

/** A built-in unit, or one of the ingredient's own units resolved to its content, in the dimension's base unit. */
function lookup(unit: string, field: string, own?: OwnUnits): Side {
  const c = canonical(unit);
  if (c) return { dim: UNITS[c]!.dim, base: new D(UNITS[c]!.toBase) };
  const custom = typeof unit === 'string' ? listOf(own).find((u) => sameName(unit, u.name)) : undefined;
  if (custom) {
    const content = canonical(custom.unit);
    if (!content) abort('UNKNOWN_UNIT', `Unknown unit "${custom.unit}"`, field);
    return { dim: UNITS[content]!.dim, base: new D(UNITS[content]!.toBase).times(num(custom.qty, 'customUnit.qty', { min: 'positive' })) };
  }
  return abort('UNKNOWN_UNIT', `Unknown unit "${unit}"`, field);
}

/** A count as the weight or volume those pieces come to, where the ingredient says what one piece holds. */
function throughPiece(side: Side, own?: OwnUnits): Side {
  const piece = side.dim === 'count' ? listOf(own).find((u) => canonical(u.name) === 'pc') : undefined;
  if (!piece) return side;
  const one = lookup(piece.unit, 'piece');
  return { dim: one.dim, base: side.base.times(num(piece.qty, 'piece.qty', { min: 'positive' })).times(one.base) };
}

/** Ratio (mul ÷ div) such that qty_in_from × mul ÷ div = qty_in_to. Kept as a pair so we multiply before dividing. */
function factor(from: string, to: string, density?: Num, own?: OwnUnits): { mul: Dec; div: Dec } {
  let f = lookup(from, 'from', own);
  let t = lookup(to, 'to', own);
  if (f.dim !== t.dim) {
    f = throughPiece(f, own);
    t = throughPiece(t, own);
  }
  if (f.dim === t.dim) return { mul: f.base, div: t.base };
  if (f.dim === 'count' || t.dim === 'count') {
    abort('INCOMPATIBLE_UNITS', `Cannot convert ${f.dim} (${from}) to ${t.dim} (${to})`);
  }
  if (density === undefined || density === null) {
    abort('INCOMPATIBLE_UNITS', `Converting ${f.dim} to ${t.dim} needs a density (g per ml)`, 'density');
  }
  const rho = num(density, 'density', { min: 'positive' });
  // weight(g) = volume(ml) × rho
  return f.dim === 'volume' ? { mul: f.base.times(rho), div: t.base } : { mul: f.base, div: rho.times(t.base) };
}

export function convertUnit(qty: Num, from: string, to: string, densityGPerMl?: Num, own?: OwnUnits): Result<Dec> {
  return guard(() => {
    const q = num(qty, 'qty');
    const f = factor(from, to, densityGPerMl, own);
    return ok(q.times(f.mul).div(f.div));
  });
}

/** Convert a cost per `from` unit into a cost per `to` unit (₦2,600 per L → ₦2.60 per ml). */
export function convertUnitCost(costPerFromUnit: Num, from: string, to: string, densityGPerMl?: Num, own?: OwnUnits): Result<Dec> {
  return guard(() => {
    const c = num(costPerFromUnit, 'cost', { min: 'zero' });
    const f = factor(from, to, densityGPerMl, own);
    return ok(c.times(f.div).div(f.mul));
  });
}
