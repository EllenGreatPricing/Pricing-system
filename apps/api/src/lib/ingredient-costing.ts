/**
 * Ingredient costing: how a purchase, its packaging, a weighed yield and the price history are
 * stored. The arithmetic itself is the engine's (services/recalculate.ts); this file only turns
 * what a person enters into the columns that arithmetic reads, and back into units.
 */
import { D, convertUnit, unitDimension, type CustomUnit } from '@egf/engine';
import type { Queryable } from '../db/types';
import { badRequest } from '../errors';
import { INGREDIENT_CATEGORIES } from './onboarding-forms';

export type PackLevel = { qty: string; unit: string };
/** 1 carton holding 4 containers of 5 litres: { qty: 1, unit: carton, contains: [4 container, 5 l] }. */
export type Purchase = { qty: string; unit: string; contains: PackLevel[] };

type UnitColumns = {
  bought_unit?: string | null; pack_levels?: PackLevel[] | null;
  custom_unit?: string | null; custom_unit_qty?: unknown; custom_unit_content?: string | null;
  piece_qty?: unknown; piece_unit?: string | null;
};

export const sameUnit = (a: string, b: string | null | undefined) => !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
const builtIn = (u: string) => unitDimension(u) !== null;
const tidy = (u: string) => u.trim().toLowerCase();

/** The names, beside the built-in units, that this ingredient can be measured in: its pack at every level. */
export function packUnitsOf(i: UnitColumns): CustomUnit[] {
  const out: CustomUnit[] = [];
  // The recorded pack unit comes first: recipe lines have always read a name through it.
  if (i.custom_unit) out.push({ name: i.custom_unit, qty: i.custom_unit_qty as string, unit: i.custom_unit_content! });
  const levels = i.pack_levels ?? [];
  if (i.bought_unit && levels.length) {
    const content = levels[levels.length - 1]!.unit;
    [i.bought_unit, ...levels.slice(0, -1).map((l) => l.unit)].forEach((name, k) => {
      if (builtIn(name) || out.some((u) => sameUnit(u.name, name))) return;
      out.push({ name, qty: levels.slice(k).reduce((t, l) => t.times(l.qty), new D(1)), unit: content });
    });
  }
  return out;
}

/** Everything the engine may convert this ingredient through: its pack units, and what one piece weighs or holds. */
export function ownUnitsOf(i: UnitColumns): CustomUnit[] {
  const units = packUnitsOf(i);
  if (i.piece_unit) units.push({ name: 'pc', qty: i.piece_qty as string, unit: i.piece_unit });
  return units;
}

/** A set category in its own spelling; anything else is what the consultant wrote for "Other". */
export const tidyCategory = (v: string) => INGREDIENT_CATEGORIES.find((c) => c.toLowerCase() === v.trim().toLowerCase()) ?? v.trim();

const PACK_NAME = /^[A-Za-z][A-Za-z0-9 -]{0,19}$/;

/** The columns a purchase is stored in, or a refusal that says which part of it is wrong. */
export function purchaseColumns(p: Purchase): Record<string, unknown> {
  const bad = (message: string): never => { throw badRequest(message, { purchase: message }); };
  const unit = tidy(p.unit);
  const contains = p.contains.map((l) => ({ qty: new D(l.qty).toFixed(), unit: tidy(l.unit) }));
  if (builtIn(unit)) {
    if (contains.length) bad(`${p.unit} is already a measured unit, so it has no pack size`);
    return { purchase_qty: p.qty, bought_unit: unit, pack_levels: [], pack_count: '1', qty_per_pack: p.qty, purchase_unit: unit };
  }
  if (!contains.length) bad(`Say what one ${unit} holds`);
  const last = contains[contains.length - 1]!;
  const names = [unit, ...contains.slice(0, -1).map((l) => l.unit)];
  for (const n of names) {
    if (builtIn(n)) bad(`"${n}" is a measured unit, so it can only be the last step of the packaging`);
    if (!PACK_NAME.test(n)) bad(`"${n}" is not a usable pack name. Use a short name such as tin, bag or carton`);
  }
  if (new Set(names).size !== names.length) bad('Each step of the packaging needs its own name');
  if (!builtIn(last.unit)) bad(`Say what one ${last.unit} holds, down to a weight, a volume or a number of pieces`);
  const packCount = contains.slice(0, -1).reduce((t, l) => t.times(l.qty), new D(p.qty));
  const holds = contains.reduce((t, l) => t.times(l.qty), new D(1));
  // The columns keep six decimals. Refuse, rather than round, a purchase that would not fit exactly.
  if ([packCount, holds, new D(last.qty)].some((d) => d.decimalPlaces() > 6)) bad('Use fewer decimal places in the quantities');
  return {
    purchase_qty: p.qty, bought_unit: unit, pack_levels: contains, pack_count: packCount.toFixed(), qty_per_pack: last.qty, purchase_unit: last.unit,
    custom_unit: unit, custom_unit_qty: holds.toFixed(), custom_unit_content: last.unit,
  };
}

/**
 * The purchase behind a record written the earlier way (so many packs of a quantity): the CSV
 * import, the onboarding hand-over and older callers. Migration 027 applies the same rules.
 */
export function purchaseFromPacks(r: Record<string, any>): Record<string, unknown> {
  const count = new D(r.pack_count ?? 1);
  const per = new D(r.qty_per_pack);
  const level = (qty: InstanceType<typeof D>, unit: string) => [{ qty: qty.toFixed(), unit: tidy(unit) }];
  if (r.custom_unit && sameUnit(r.purchase_unit, r.custom_unit)) {
    return { bought_unit: tidy(r.custom_unit), purchase_qty: count.times(per).toFixed(), pack_levels: level(new D(r.custom_unit_qty), r.custom_unit_content) };
  }
  if (r.custom_unit && sameUnit(r.purchase_unit, r.custom_unit_content) && per.eq(r.custom_unit_qty)) {
    return { bought_unit: tidy(r.custom_unit), purchase_qty: count.toFixed(), pack_levels: level(per, r.purchase_unit) };
  }
  if (count.eq(1)) return { bought_unit: tidy(r.purchase_unit), purchase_qty: per.toFixed(), pack_levels: [] };
  return { bought_unit: sameUnit('pack', r.custom_unit) ? 'case' : 'pack', purchase_qty: count.toFixed(), pack_levels: level(per, r.purchase_unit) };
}

/** What one piece weighs or holds has to be a weight or a volume, and both halves are needed. */
export function checkPiece(i: { piece_qty?: unknown; piece_unit?: string | null }) {
  const has = (v: unknown) => v !== null && v !== undefined;
  if (has(i.piece_qty) !== has(i.piece_unit)) throw badRequest('Say how much one piece weighs or holds, and the unit', { pieceQty: 'Give the quantity and the unit' });
  if (i.piece_unit && !['weight', 'volume'].includes(unitDimension(i.piece_unit) ?? '')) throw badRequest('What one piece holds must be a weight or a volume', { pieceUnit: 'Choose a weight or a volume' });
}

/**
 * A usable quantity recorded for one purchase, restated as a proportion of that purchase, so it
 * still holds when the next purchase is a different size or the standard unit changes.
 */
export const yieldTestFrom = (cur: Record<string, any>) => ({
  yield_original_qty: cur.purchased_std_qty, yield_usable_qty: cur.usable_qty, yield_unit: cur.standard_unit, usable_qty: null,
});

const COSTING_COLUMNS = ['price', 'purchase_qty', 'bought_unit', 'pack_levels', 'purchased_std_qty', 'standard_unit', 'yield_pct', 'yield_method', 'usable_unit_cost'] as const;

/**
 * One entry in the ingredient's price history for each change to what it costs: the price, the
 * purchase or the yield, with the figures before and after. Call it after recalculating. The
 * table takes no updates or deletes, so an entry stays as it was written.
 */
export async function recordCosting(q: Queryable, id: string, actor: string | null, effectiveFrom: string | null, before?: Record<string, any>) {
  const now = (await q.query<Record<string, any>>('SELECT * FROM ingredients WHERE id = $1', [id])).rows[0]!;
  if (before && COSTING_COLUMNS.every((c) => JSON.stringify(before[c]) === JSON.stringify(now[c]))) return;
  await q.query(
    `INSERT INTO ingredient_prices (business_id, ingredient_id, price, effective_from, created_by, purchase_qty, bought_unit, pack_levels, purchased_std_qty,
       yield_pct, yield_method, unit_cost, standard_unit, previous_price, previous_unit_cost, previous_standard_unit)
     VALUES ($1, $2, $3, COALESCE($4::date, current_date), $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [now.business_id, id, now.price, effectiveFrom, actor, now.purchase_qty, now.bought_unit, JSON.stringify(now.pack_levels), now.purchased_std_qty,
      now.yield_pct, now.yield_method, now.usable_unit_cost, now.standard_unit, before?.price ?? null, before?.usable_unit_cost ?? null, before?.standard_unit ?? null]);
}

/** Whether a quantity in `unit` can be costed from this ingredient's standard unit. */
export const canMeasure = (i: UnitColumns & { standard_unit: string; density_g_per_ml?: unknown }, unit: string, qty: string | number = 1) =>
  convertUnit(qty, unit, i.standard_unit, (i.density_g_per_ml as string | null) ?? undefined, ownUnitsOf(i)).ok;
