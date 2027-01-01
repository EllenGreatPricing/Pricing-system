import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest, RouteHandlerMethod } from 'fastify';
import { D, ENGINE_VERSION, batchScaleFactor, type Dec, type ExpenseFrequency, competitorStats, costPerStandardUnit, monthlyEquivalent, overheadRecoveryRate, priceComparison, unitDimension, validateCustomUnit } from '@egf/engine';
import type { AppDeps } from '../app';
import { route as guardRoute, type Access } from '../guard';
import type { ClientRight } from '../lib/rights';
import type { Queryable } from '../db/types';
import { audit } from '../lib/audit';
import { parseCsv } from '../lib/csv';
import { patchRow } from '../lib/rows';
import { decimal, isoDate, nonNegative, paging, parse, period, positive, rowVersion, uuid } from '../lib/validate';
import { expenseAppliesSql } from '../services/analysis';
import { costDirectItems, costLines, recalculate } from '../services/recalculate';
import { costingSheet, outputProblem } from '../services/costing-sheet';
import { AppError, badRequest, conflict, forbidden, notFound } from '../errors';
import { canMeasure, checkPiece, ownUnitsOf, packUnitsOf, purchaseColumns, purchaseFromPacks, recordCosting, sameUnit, tidyCategory, yieldTestFrom, type Purchase } from '../lib/ingredient-costing';
import { PRODUCT_CATEGORIES } from '../lib/onboarding-forms';
import { flagRatesFor, rateInputsDrifted } from '../services/overhead';
import { labourCheck, looksLikeLabour, recipesWithLabour } from '../services/labour';

// ── Shared ─────────────────────────────────────────────────────────────
const unit = z.string().min(1).max(20).refine((u) => unitDimension(u) !== null, 'Unknown unit');
/** A built-in unit or the ingredient's own pack unit; which one is checked against the ingredient. */
const anyUnit = z.string().trim().min(1).max(20);
const customUnitName = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9 -]{0,19}$/, 'Use a short name such as tin, bag or carton');
const customUnitOf = (i: { custom_unit?: string | null; custom_unit_qty?: unknown; custom_unit_content?: string | null }) =>
  i.custom_unit ? { name: i.custom_unit, qty: i.custom_unit_qty as string, unit: i.custom_unit_content as string } : null;
const rate = decimal.refine((v) => Number(v) >= 0 && Number(v) < 1, 'Use a fraction between 0 and 1 (0.2 = 20%)');
const isClient = (req: FastifyRequest) => req.actor.kind === 'client';
/** Lists show live records; `?retired=true` shows the retired ones instead, for restoring. */
const retired = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');
const refuseRetired = (row: { archived_at?: unknown }) => {
  if (row.archived_at) throw conflict('This record is retired. Restore it before changing it.', 'RETIRED');
};

/**
 * Every route in this file that changes something needs the "Edit costing and pricing" right,
 * which the Super Admin sets per role (lib/rights.ts). A route that names its own right, or
 * says `right: undefined` because it only works something out (a preview), is left as declared.
 */
const route: typeof guardRoute = (app, method, url, access, handler) =>
  guardRoute(app, method, url, method === 'GET' || 'right' in access ? access : { ...access, right: 'costing.edit' }, handler);
/** Whether a record is tied to an entry of the client's onboarding, which is then where it is changed. */
const FROM_ONBOARDING = (alias: string, table: string) =>
  `EXISTS (SELECT 1 FROM onboarding_sync os WHERE os.target_table = '${table}' AND os.target_id = ${alias}.id AND os.removed_at IS NULL AND os.applied) AS from_onboarding`;
/** Marks a POST that saves nothing, so it needs no editing right. */
const READ_ONLY = { right: undefined } as const;

/**
 * Registers the staff route under /v1/businesses/:id and (optionally) the client twin under /v1/me.
 * `client` may name the right a client needs for it; `read` marks a POST that saves nothing.
 */
function scoped(app: FastifyInstance, method: 'GET' | 'POST' | 'PUT', path: string, opts: { client: boolean | ClientRight; roles?: Access['roles']; read?: boolean }, handler: RouteHandlerMethod) {
  route(app, method, `/v1/businesses/:id${path}`, { auth: 'staff', roles: opts.roles, business: { param: 'id' }, ...(opts.read ? READ_ONLY : {}) }, handler);
  if (opts.client) route(app, method, `/v1/me${path}`, { auth: 'client', ...(typeof opts.client === 'string' ? { clientRight: opts.client } : {}) }, handler);
}

/** Entity route open to staff (assignment-checked) and clients (RLS-scoped to their own tenant). */
const entity = (table: string, client: boolean | ClientRight = true): Access => ({
  auth: client ? 'staff_or_client' : 'staff',
  business: { param: 'id', entity: table },
  ...(typeof client === 'string' ? { clientRight: client } : {}),
});

// ── Ingredients ────────────────────────────────────────────────────────
/** Spec 2.1.8. Left out, the method follows the data: usable quantity, then yield %, then standard. */
const COSTING_METHODS = ['standard', 'yield_adjusted', 'direct_usable'] as const;
const yieldPercent = decimal.refine((v) => Number(v) > 0 && Number(v) <= 100, 'Yield must be above 0 and no more than 100');
const ingredientFields = {
  name: z.string().min(1).max(200),
  category: z.string().max(100).transform(tidyCategory).nullable().optional(),
  purchaseQty: nonNegative.nullable().optional(),
  purchaseUnit: anyUnit,
  // Spec 2.1.3: the ingredient's own pack unit (tin, bag, carton...) and what one of it holds.
  customUnit: customUnitName.nullable().optional(),
  customUnitQty: positive.nullable().optional(),
  customUnitContent: unit.nullable().optional(),
  packCount: positive.default('1'),
  qtyPerPack: positive,
  standardUnit: unit,
  price: nonNegative,
  usableQty: positive.nullable().optional(),
  yieldPct: yieldPercent.nullable().optional(),
  yieldMethod: z.enum(['measured', 'estimated']).nullable().optional(),
  // What one piece weighs or holds, for this ingredient only: nothing else turns a count into a weight.
  pieceQty: positive.nullable().optional(),
  pieceUnit: unit.nullable().optional(),
  densityGPerMl: positive.nullable().optional(),
  // A weighed yield: usable out of original, in one unit.
  yieldTest: z.object({ originalQty: positive, usableQty: positive, unit })
    .refine((y) => new D(y.usableQty).lte(y.originalQty), { message: 'Usable quantity cannot exceed the original quantity', path: ['usableQty'] }).nullable().optional(),
  costingMethod: z.enum(COSTING_METHODS).optional(),
  priceDate: isoDate.nullable().optional(),
  supplier: z.string().max(200).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  // Onboarding: the client could not give a yield, so the team still has to decide one. Only ever cleared here.
  yieldReview: z.null().optional(),
};
const inferMethod = (r: { usable_qty?: unknown; yield_usable_qty?: unknown; yield_pct?: unknown }) =>
  (r.usable_qty ?? r.yield_usable_qty ?? null) !== null ? 'direct_usable' : r.yield_pct !== null && r.yield_pct !== undefined ? 'yield_adjusted' : 'standard';
const ingredientCreate = z.object(ingredientFields);
/** The purchase as it was made: 1 carton holding 4 containers of 5 litres. Replaces the pack fields above. */
const purchase = z.object({
  qty: positive, unit: anyUnit, contains: z.array(z.object({ qty: positive, unit: anyUnit })).max(5).default([]),
});
const ingredientCreateByPurchase = ingredientCreate.omit({ purchaseQty: true, purchaseUnit: true, packCount: true, qtyPerPack: true }).extend({ purchase });
const ingredientPatch = ingredientCreate.partial().extend({ purchase: purchase.optional(), rowVersion });
const parseCreate = (body: unknown) => (body && typeof body === 'object' && 'purchase' in body ? parse(ingredientCreateByPurchase, body) : parse(ingredientCreate, body));
const COLUMN: Record<string, string> = {
  name: 'name', category: 'category', purchaseQty: 'purchase_qty', purchaseUnit: 'purchase_unit', packCount: 'pack_count',
  qtyPerPack: 'qty_per_pack', standardUnit: 'standard_unit', price: 'price', usableQty: 'usable_qty', yieldPct: 'yield_pct',
  yieldMethod: 'yield_method', densityGPerMl: 'density_g_per_ml', costingMethod: 'costing_method', priceDate: 'price_date',
  supplier: 'supplier', notes: 'notes', yieldReview: 'yield_review',
  customUnit: 'custom_unit', customUnitQty: 'custom_unit_qty', customUnitContent: 'custom_unit_content', pieceQty: 'piece_qty', pieceUnit: 'piece_unit',
};
const INGREDIENT_COLUMNS = [...Object.values(COLUMN), 'bought_unit', 'pack_levels', 'yield_original_qty', 'yield_usable_qty', 'yield_unit'];

/** Checks an ingredient's units as they will be stored: the pack unit is complete and usable, and every unit is known. */
function checkIngredientUnits(i: { purchase_unit: string; standard_unit: string; custom_unit?: string | null; custom_unit_qty?: unknown; custom_unit_content?: string | null; piece_qty?: unknown; piece_unit?: string | null }) {
  checkPiece(i);
  const parts = [i.custom_unit, i.custom_unit_qty, i.custom_unit_content].filter((v) => v !== null && v !== undefined);
  if (parts.length !== 0 && parts.length !== 3) {
    throw badRequest('A pack unit needs a name, a quantity and a unit', { customUnit: 'Give the name, how much one holds, and the unit' });
  }
  const custom = customUnitOf(i);
  if (custom) {
    const v = validateCustomUnit(custom);
    if (!v.ok) throw badRequest(v.errors[0]!.message, { [v.errors[0]!.field === 'unit' ? 'customUnitContent' : v.errors[0]!.field === 'qty' ? 'customUnitQty' : 'customUnit']: v.errors[0]!.message });
  }
  if (unitDimension(i.purchase_unit) === null && !sameUnit(i.purchase_unit, i.custom_unit)) {
    throw badRequest(`Unknown unit "${i.purchase_unit}". Add it as this ingredient's pack unit to use it.`, { purchaseUnit: 'Unknown unit' });
  }
}
/** Fields a client may change on an ingredient (spec: permitted fields only). */
const CLIENT_INGREDIENT_FIELDS = ['price', 'price_date', 'supplier', 'pack_count', 'qty_per_pack', 'purchase_qty'];
const toColumns = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([k, v]) => COLUMN[k] && v !== undefined).map(([k, v]) => [COLUMN[k]!, v]));

type IngredientCreate = z.input<typeof ingredientCreate> | z.input<typeof ingredientCreateByPurchase>;
type Recalculated = Awaited<ReturnType<typeof recalculate>>;

/** The live ingredient already holding this name (spacing and capitals aside), if there is one. */
async function sameNamed(q: Queryable, businessId: string, name: string, exceptId: string | null = null) {
  return (await q.query<{ id: string; name: string }>(
    `SELECT id, name FROM ingredients WHERE business_id = $1 AND archived_at IS NULL AND id IS DISTINCT FROM $3::uuid
       AND regexp_replace(lower(trim(name)), '\\s+', ' ', 'g') = regexp_replace(lower(trim($2::text)), '\\s+', ' ', 'g') LIMIT 1`, [businessId, name, exceptId])).rows[0] ?? null;
}
const duplicateName = (d: { id: string; name: string }) => new AppError(409, 'DUPLICATE_NAME',
  `${d.name} is already in this ingredient list. Update that record instead of adding a second one.`, { name: 'Already in the list' }, { ingredientId: d.id });

/** Adds an ingredient, costs it, and opens its price history. */
export async function insertIngredient(q: Queryable, businessId: string, actor: string | null, body: IngredientCreate): Promise<{ row: any; recalculated: Recalculated }> {
  const base = toColumns(body);
  Object.assign(base, 'purchase' in body && body.purchase ? purchaseColumns(body.purchase as Purchase) : purchaseFromPacks(base));
  Object.assign(base, yieldColumns(body));
  const costingMethod = body.costingMethod ?? (base.costing_method as string | undefined) ?? inferMethod(base);
  const cols: Record<string, unknown> = { ...base, costing_method: costingMethod, business_id: businessId, created_by: actor };
  checkIngredientUnits(cols as Parameters<typeof checkIngredientUnits>[0]);
  const keys = Object.keys(cols);
  const id = (
    await q.query<{ id: string }>(`INSERT INTO ingredients (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      Object.values(cols).map((v) => (Array.isArray(v) ? JSON.stringify(v) : v)))
  ).rows[0]!.id;
  const recalculated = await recalculate(q, businessId, { entity: 'ingredient', id });
  await recordCosting(q, id, actor, body.priceDate ?? null);
  return { row: (await q.query('SELECT * FROM ingredients WHERE id = $1', [id])).rows[0], recalculated };
}

/** A weighed yield as columns: usable out of original. Null clears one; leaving it out changes nothing. */
function yieldColumns(body: { yieldTest?: { originalQty: unknown; usableQty: unknown; unit: string } | null; yieldMethod?: string | null }): Record<string, unknown> {
  if (body.yieldTest === undefined) return {};
  if (body.yieldTest === null) return { yield_original_qty: null, yield_usable_qty: null, yield_unit: null };
  return {
    yield_original_qty: body.yieldTest.originalQty, yield_usable_qty: body.yieldTest.usableQty, yield_unit: body.yieldTest.unit,
    yield_method: body.yieldMethod ?? 'measured', costing_method: 'direct_usable', usable_qty: null, yield_pct: null, yield_review: null,
  };
}

type IngredientPatch = z.infer<typeof ingredientPatch>;

/** Changes an ingredient, recalculates every recipe that uses it, and adds to its price history. */
async function updateIngredient(q: Queryable, req: FastifyRequest, id: string, body: IngredientPatch, today: string) {
  const actor = req.auditActor().actorId;
  const changes = toColumns(body);
  const cur = (await q.query('SELECT * FROM ingredients WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!cur) throw notFound('Ingredient');
  refuseRetired(cur);
  if (isClient(req)) {
    const blocked = Object.keys(changes).filter((c) => !CLIENT_INGREDIENT_FIELDS.includes(c));
    if (body.yieldTest !== undefined) blocked.push('yield');
    // A client records new prices, quantities and pack sizes; which packs it comes in stays with the consultant.
    const names = (unit: string, levels: { unit: string }[]) => JSON.stringify([unit, ...levels.map((l) => l.unit)].map((u) => u.trim().toLowerCase()));
    if (body.purchase && names(body.purchase.unit, body.purchase.contains) !== names(cur.bought_unit, cur.pack_levels)) blocked.push('purchase unit');
    if (blocked.length) throw forbidden(`You can't change these fields: ${blocked.join(', ')}`);
  }
  if (body.name !== undefined && body.name.trim().toLowerCase() !== cur.name.trim().toLowerCase()) {
    const twin = await sameNamed(q, cur.business_id, body.name, id);
    if (twin) throw duplicateName(twin);
  }

  // The purchase, written either way, always ends in the same set of columns.
  const packs = ['pack_count', 'qty_per_pack', 'purchase_unit', 'custom_unit', 'custom_unit_qty', 'custom_unit_content'];
  const differs = (c: string) => c in changes && !sameValue(changes[c], cur[c]);
  if (body.purchase) {
    const bought = purchaseColumns(body.purchase);
    // No longer bought by the pack: the pack's own name goes with it, unless another is given.
    const packed = packUnitsOf({ bought_unit: cur.bought_unit, pack_levels: cur.pack_levels }).some((u) => sameUnit(u.name, cur.custom_unit));
    if (!('custom_unit' in bought) && !('custom_unit' in changes) && packed) Object.assign(changes, { custom_unit: null, custom_unit_qty: null, custom_unit_content: null });
    Object.assign(changes, bought);
  } else if (packs.some(differs)) {
    const merged = { ...cur, ...changes };
    checkIngredientUnits(merged);
    Object.assign(changes, purchaseFromPacks(merged));
  } else {
    delete changes.purchase_qty; // Worked out from the purchase; on its own it says nothing.
  }

  // Recording a yield settles the question onboarding left open.
  if (changes.yield_pct != null || changes.usable_qty != null) changes.yield_review = null;
  // A yield given as a figure replaces one that was weighed, and the other way round.
  if (body.yieldTest === undefined && ('usable_qty' in changes || 'yield_pct' in changes)) Object.assign(changes, yieldColumns({ yieldTest: null }));
  // Clearing a weighed yield clears the percentage that was worked out from it.
  if (body.yieldTest === null && cur.yield_original_qty !== null && changes.yield_pct === undefined) changes.yield_pct = null;
  Object.assign(changes, yieldColumns(body));
  const yieldEdited = body.yieldTest !== undefined || 'usable_qty' in changes || 'yield_pct' in changes;
  // A usable quantity recorded against the old purchase carries over as a proportion of it.
  const purchaseMoved = ['pack_count', 'qty_per_pack', 'purchase_unit', 'standard_unit', 'density_g_per_ml', 'piece_qty', 'piece_unit'].some(differs)
    || ('pack_levels' in changes && JSON.stringify(changes.pack_levels) !== JSON.stringify(cur.pack_levels));
  if (purchaseMoved && !yieldEdited && cur.usable_qty !== null && cur.purchased_std_qty !== null) {
    // Under yield-adjusted costing the percentage already is that proportion.
    Object.assign(changes, cur.costing_method === 'yield_adjusted' ? { usable_qty: null } : yieldTestFrom(cur));
  }
  if (body.costingMethod !== undefined) changes.costing_method = body.costingMethod;
  else if (yieldEdited) changes.costing_method = inferMethod({ ...cur, ...changes });
  checkIngredientUnits({ ...cur, ...changes });
  // A new price or purchase that comes without a date was made today, not on the last purchase's date.
  if ((differs('price') || purchaseMoved) && changes.price_date === undefined) changes.price_date = today;

  const { before, after } = await patchRow(q, 'ingredients', id, body.rowVersion, changes, INGREDIENT_COLUMNS);
  const kept = ownUnitsOf(after).map((u) => u.name.toLowerCase());
  const gone = ownUnitsOf(before).map((u) => u.name.toLowerCase()).filter((n) => n !== 'pc' && !kept.includes(n));
  if (gone.length) {
    const used = (await q.query<{ name: string; unit: string }>(
      `SELECT DISTINCT r.name, l.unit FROM recipe_lines l JOIN recipes r ON r.id = l.recipe_id WHERE l.ingredient_id = $1 AND lower(l.unit) = ANY($2::text[]) ORDER BY 1 LIMIT 5`,
      [id, gone])).rows;
    if (used.length) throw conflict(`Recipes still measure this ingredient in "${used[0]!.unit}": ${[...new Set(used.map((u) => u.name))].join(', ')}. Change those lines first.`, 'UNIT_IN_USE');
  }
  const recalculated = await recalculate(q, cur.business_id, { entity: 'ingredient', id });
  await recordCosting(q, id, actor, differs('price') || purchaseMoved ? (changes.price_date as string) : today, before);
  await audit(q, { ...req.auditActor(), businessId: cur.business_id, action: 'ingredient.update', entity: 'ingredients', entityId: id, before, after });
  return { ingredient: (await q.query('SELECT * FROM ingredients WHERE id = $1', [id])).rows[0], recalculated };
}
/**
 * An ingredient's onboarding entry changed: its name, category, purchase and price are written
 * onto the record as any other edit is, so recipes are recalculated and the price history gains
 * a row. What the team set for costing (yield, density, what one piece weighs) is left alone.
 */
export async function updateIngredientFromOnboarding(
  q: Queryable, actor: { actorType: 'staff' | 'client' | 'onboarding' | 'anonymous'; actorId: string | null; ip?: string }, id: string,
  input: { name: string; category: string | null; purchaseUnit: string; packCount: string; qtyPerPack: string; standardUnit: string; price: string; customUnit?: string; customUnitQty?: string; customUnitContent?: string; supplier?: string | null },
  today: string,
) {
  const cur = (await q.query<{ row_version: number }>('SELECT row_version FROM ingredients WHERE id = $1', [id])).rows[0];
  if (!cur) throw notFound('Ingredient');
  const body = parse(ingredientPatch, {
    name: input.name, category: input.category, purchaseUnit: input.purchaseUnit, packCount: input.packCount, qtyPerPack: input.qtyPerPack, standardUnit: input.standardUnit,
    price: input.price, customUnit: input.customUnit ?? null, customUnitQty: input.customUnitQty ?? null, customUnitContent: input.customUnitContent ?? null,
    ...(input.supplier ? { supplier: input.supplier } : {}), rowVersion: cur.row_version,
  });
  const as = { actor: { kind: 'staff' }, auditActor: () => ({ ip: '', ...actor }) } as unknown as FastifyRequest;
  return updateIngredient(q, as, id, body, today);
}

/** The same value once numbers are read as numbers: "10" and "10.000000". */
const sameValue = (a: unknown, b: unknown) => {
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  const n = /^-?\d+(\.\d+)?$/;
  return n.test(String(a)) && n.test(String(b)) ? new D(String(a)).eq(String(b)) : String(a) === String(b);
};

/** The live recipes that use an ingredient, a row per line: what a change to it recalculates. */
const LINKED_RECIPES = `SELECT r.id, r.name, r.status, r.changed_since_approval, r.stale, r.calc_errors, r.direct_cost_per_unit, r.output_unit,
    l.qty, l.unit, l.line_cost, (SELECT max(v.version_no) FROM versions v WHERE v.entity = 'recipes' AND v.entity_id = r.id) AS approved_version
  FROM recipe_lines l JOIN recipes r ON r.id = l.recipe_id WHERE l.ingredient_id = $1 AND r.archived_at IS NULL ORDER BY lower(r.name), l.created_at`;

export function costingRoutes(app: FastifyInstance, deps: AppDeps) {
  /** Today's date where the business is, as YYYY-MM-DD. */
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: deps.config.APP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  retireRoutes(app);
  packagingRoutes(app);
  scoped(app, 'GET', '/ingredients', { client: true }, async (req) => {
    const f = parse(z.object({ limit: z.coerce.number().int().min(1).max(5000).default(5000), offset: z.coerce.number().int().min(0).default(0), search: z.string().max(100).optional(), category: z.string().max(100).optional(), retired }), req.query);
    return req.tx(async (q) => {
      const like = f.search ? `%${f.search}%` : null;
      const items = (await q.query(
        `SELECT i.*, ${FROM_ONBOARDING('i', 'ingredients')}, (SELECT max(p.created_at) FROM ingredient_prices p WHERE p.ingredient_id = i.id) AS last_costed_at
         FROM ingredients i WHERE i.business_id = $1 AND ($4::text IS NULL OR i.name ILIKE $4) AND (i.archived_at IS NOT NULL) = $5
           AND ($6::text IS NULL OR lower(i.category) = lower($6)) ORDER BY lower(i.name) LIMIT $2 OFFSET $3`,
        [req.businessId, f.limit, f.offset, like, f.retired, f.category ?? null])).rows;
      const total = (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM ingredients WHERE business_id = $1 AND ($2::text IS NULL OR name ILIKE $2) AND (archived_at IS NOT NULL) = $3 AND ($4::text IS NULL OR lower(category) = lower($4))', [req.businessId, like, f.retired, f.category ?? null])).rows[0]!.n;
      return { items, total, limit: f.limit, offset: f.offset };
    });
  });

  scoped(app, 'POST', '/ingredients', { client: 'client.ingredients' }, async (req, reply) => {
    const body = parseCreate(req.body);
    const result = await req.tx(async (q) => {
      const twin = await sameNamed(q, req.businessId!, body.name);
      if (twin) throw duplicateName(twin);
      const { row, recalculated } = await insertIngredient(q, req.businessId!, req.auditActor().actorId, body);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'ingredient.create', entity: 'ingredients', entityId: row.id, after: row });
      return { ingredient: row, recalculated };
    });
    return reply.code(201).send(result);
  });

  /**
   * What an ingredient would cost, and what that would do to the recipes using it, before it is
   * saved. The change is made exactly as a save makes it and then rolled back, so the figures
   * are the API's own and nothing is kept (no price history, no audit entry).
   */
  class PreviewIngredient { constructor(public result: unknown) {} }
  scoped(app, 'POST', '/ingredients/preview', { client: true, read: true }, async (req) => {
    const { id, ...raw } = parse(z.object({ id: uuid.optional() }).passthrough(), req.body);
    try {
      await req.tx(async (q) => {
        const costs = async () => (id ? (await q.query(LINKED_RECIPES, [id])).rows : []);
        const before = await costs();
        let row: any;
        if (id) {
          const cur = (await q.query('SELECT row_version FROM ingredients WHERE id = $1 AND business_id = $2', [id, req.businessId])).rows[0];
          if (!cur) throw notFound('Ingredient');
          row = (await updateIngredient(q, req, id, parse(ingredientPatch, { ...raw, rowVersion: cur.row_version }), today())).ingredient;
        } else {
          row = (await insertIngredient(q, req.businessId!, req.auditActor().actorId, parseCreate({ ...raw, name: 'preview' }))).row;
        }
        const after = await costs();
        const keep = ['purchased_std_qty', 'standard_unit', 'cost_per_standard_unit', 'usable_std_qty', 'yield_pct', 'loss_pct', 'usable_unit_cost', 'calc_errors'];
        throw new PreviewIngredient({
          ingredient: Object.fromEntries(keep.map((k) => [k, row[k]])),
          recipes: [...new Map(after.map((r) => [r.id, r])).values()].map((r) => ({
            id: r.id, name: r.name, status: r.status, outputUnit: r.output_unit,
            before: before.find((x) => x.id === r.id)?.direct_cost_per_unit ?? null, after: r.direct_cost_per_unit, errors: r.calc_errors,
          })),
        });
      });
    } catch (e) {
      if (e instanceof PreviewIngredient) return e.result;
      throw e;
    }
    throw new Error('preview did not finish');
  });

  // The whole costing of one ingredient: the record, the recipes that depend on it and its price history.
  route(app, 'GET', '/v1/ingredients/:id', entity('ingredients'), async (req) => {
    const id = (req.params as { id: string }).id;
    return req.tx(async (q) => {
      const ingredient = (await q.query(`SELECT i.*, ${FROM_ONBOARDING('i', 'ingredients')} FROM ingredients i WHERE i.id = $1`, [id])).rows[0];
      if (!ingredient) throw notFound('Ingredient');
      return { ingredient, recipes: (await q.query(LINKED_RECIPES, [id])).rows, history: await priceHistory(q, id) };
    });
  });

  route(app, 'PATCH', '/v1/ingredients/:id', entity('ingredients', 'client.ingredients'), async (req) => {
    const body = parse(ingredientPatch, req.body);
    return req.tx((q) => updateIngredient(q, req, (req.params as { id: string }).id, body, today()));
  });

  const priceHistory = async (q: Queryable, id: string) => (await q.query(
    `SELECT id, price, effective_from, created_at, purchase_qty, bought_unit, pack_levels, purchased_std_qty, yield_pct, yield_method, unit_cost, standard_unit,
            previous_price, previous_unit_cost, previous_standard_unit
     FROM ingredient_prices WHERE ingredient_id = $1 ORDER BY created_at DESC, effective_from DESC`, [id])).rows;
  route(app, 'GET', '/v1/ingredients/:id/prices', entity('ingredients'), async (req) =>
    req.tx(async (q) => ({ items: await priceHistory(q, (req.params as { id: string }).id) })),
  );

  // CSV import: all rows valid, or nothing is written. (Excel: export the sheet as CSV.)
  scoped(app, 'POST', '/ingredients/import', { client: 'client.ingredients' }, async (req, reply) => {
    if (typeof req.body !== 'string') throw badRequest('Send the file as text/csv');
    const { rows } = parseCsv(req.body);
    if (rows.length === 0) throw badRequest('The file has no rows');
    if (rows.length > 2000) throw badRequest('Import at most 2,000 rows at a time');
    const errors: { row: number; fields: Record<string, string> }[] = [];
    // One record per ingredient: a name already in the list, or twice in the file, is refused.
    const plainName = (n: string) => n.trim().toLowerCase().replace(/\s+/g, ' ');
    const taken = new Map((await req.tx((q) => q.query<{ name: string }>('SELECT name FROM ingredients WHERE business_id = $1 AND archived_at IS NULL', [req.businessId]))).rows
      .map((x) => [plainName(x.name), 'Already in the ingredient list. Update that record instead']));
    const parsed = rows.map((r, i) => {
      const blank = (v?: string) => (v === undefined || v === '' ? undefined : v);
      const res = ingredientCreate.safeParse({
        name: r.name, category: blank(r.category), purchaseQty: blank(r.purchase_qty), purchaseUnit: r.purchase_unit,
        packCount: blank(r.pack_count), qtyPerPack: r.qty_per_pack, standardUnit: r.standard_unit, price: r.price,
        usableQty: blank(r.usable_qty), yieldPct: blank(r.yield_pct), yieldMethod: blank(r.yield_method),
        densityGPerMl: blank(r.density_g_per_ml), priceDate: blank(r.price_date), supplier: blank(r.supplier),
        costingMethod: blank(r.costing_method), notes: blank(r.notes),
        customUnit: blank(r.custom_unit), customUnitQty: blank(r.custom_unit_qty), customUnitContent: blank(r.custom_unit_content),
      });
      if (res.success) {
        try {
          checkIngredientUnits({ purchase_unit: res.data.purchaseUnit, standard_unit: res.data.standardUnit, custom_unit: res.data.customUnit, custom_unit_qty: res.data.customUnitQty, custom_unit_content: res.data.customUnitContent });
        } catch (err) {
          errors.push({ row: i + 2, fields: (err as { fields?: Record<string, string> }).fields ?? { purchaseUnit: 'Unknown unit' } });
          return null;
        }
      }
      if (res.success) {
        const name = plainName(res.data.name);
        if (taken.has(name)) errors.push({ row: i + 2, fields: { name: taken.get(name)! } });
        taken.set(name, `Also on row ${i + 2}`);
      }
      if (!res.success) errors.push({ row: i + 2, fields: Object.fromEntries(res.error.issues.map((x) => [x.path.join('.'), x.message])) });
      return res.success ? res.data : null;
    });
    if (errors.length) return reply.code(400).send({ code: 'IMPORT_INVALID', message: `${errors.length} row(s) have errors; nothing was imported`, rows: errors });
    const result = await req.tx(async (q) => {
      const recalculated = [];
      for (const body of parsed) {
        recalculated.push(...(await insertIngredient(q, req.businessId!, req.auditActor().actorId, body!)).recalculated);
      }
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'ingredient.import', entity: 'ingredients', after: { count: parsed.length } });
      return { imported: parsed.length, recalculated };
    });
    return reply.code(201).send(result);
  });

  scoped(app, 'GET', '/ingredients/duplicates', { client: true }, async (req) =>
    req.tx(async (q) => ({
      groups: (
        await q.query(
          `SELECT regexp_replace(lower(trim(name)), '\\s+', ' ', 'g') AS normalized, array_agg(id) AS ids, array_agg(name) AS names
           FROM ingredients WHERE business_id = $1 AND archived_at IS NULL GROUP BY 1 HAVING count(*) > 1 ORDER BY 1`,
          [req.businessId],
        )
      ).rows,
    })),
  );

  // ── Recipes ──────────────────────────────────────────────────────────
  const lineSchema = z.object({ ingredientId: uuid, qty: positive, unit: anyUnit });
  const costItem = z.object({
    kind: z.enum(['packaging', 'labour', 'other']),
    description: z.string().min(1).max(200),
    qty: nonNegative.default('1'),
    // Either the cost of one unit, or what was bought (spec 2.3.3): price ÷ quantity gives the unit cost.
    unitCost: nonNegative.optional(),
    purchaseQty: positive.nullable().optional(),
    purchasePrice: nonNegative.nullable().optional(),
    // Packaging can point at the business's shared packaging record instead (fix list M7).
    packagingItemId: uuid.nullable().optional(),
  }).refine((i) => i.packagingItemId || i.unitCost !== undefined || (i.purchaseQty && i.purchasePrice), { message: 'Enter a unit cost, or the quantity bought and the price paid', path: ['unitCost'] })
    .refine((i) => !i.packagingItemId || i.kind === 'packaging', { message: 'Only packaging lines can use a packaging item', path: ['packagingItemId'] });
  const unitName = z.string().trim().min(1).max(30);
  const recipeFields = {
    name: z.string().min(1).max(200),
    // A set category in its own spelling, or whatever the consultant wrote for "Other".
    category: z.string().max(100).transform((v) => PRODUCT_CATEGORIES.find((c) => c.toLowerCase() === v.trim().toLowerCase()) ?? v.trim()).nullable().optional(),
    // The batch the recipe is written for, what it produces, and what can be sold of it: three quantities, each in its own unit.
    batchSize: positive.optional(),
    batchUnit: unitName.nullable().optional(),
    productionUnit: unitName.optional(),
    // The batch now being planned, in batchUnit. It scales quantities and batch cost and leaves the recipe alone.
    productionBatchSize: positive.nullable().optional(),
    portionQty: positive.nullable().optional(),
    portionUnit: unit.nullable().optional(),
    // Kept on the pricing record, where onboarding puts it and where the suggested price never touches it.
    currentPrice: positive.nullable().optional(),
    description: z.string().max(2000).nullable().optional(),
    preparation: z.string().max(10000).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    expectedOutput: positive,
    expectedSaleableOutput: positive,
    outputUnit: unitName.optional(),
    portionSize: z.string().max(100).nullable().optional(),
    lines: z.array(lineSchema).max(200),
    directCosts: z.array(costItem).max(100).default([]),
  };
  const recipeCreate = z.object(recipeFields);
  const R_COLUMN: Record<string, string> = {
    name: 'name', category: 'category', batchSize: 'batch_size', expectedOutput: 'expected_output',
    expectedSaleableOutput: 'expected_saleable_output', outputUnit: 'output_unit', portionSize: 'portion_size',
    description: 'description', preparation: 'preparation', notes: 'notes', batchUnit: 'batch_unit', productionUnit: 'production_unit',
    productionBatchSize: 'production_batch_size', portionQty: 'portion_qty', portionUnit: 'portion_unit',
  };
  /** Changing only these leaves an approved costing as it is: they do not move what a unit costs. */
  const PLANNING = ['currentPrice', 'productionBatchSize'];

  function checkOutputs(row: Record<string, any>) {
    const problem = outputProblem(row);
    if (problem) throw badRequest(problem, { expectedSaleableOutput: 'Too high' });
  }

  /** A recipe exists once in a business: a second one under the same name is refused, not added. */
  async function refuseSameName(q: Queryable, businessId: string, name: string, exceptId: string | null = null) {
    const d = (await q.query<{ id: string; name: string }>(
      `SELECT id, name FROM recipes WHERE business_id = $1 AND archived_at IS NULL AND id IS DISTINCT FROM $3::uuid
         AND regexp_replace(lower(trim(name)), '\\s+', ' ', 'g') = regexp_replace(lower(trim($2::text)), '\\s+', ' ', 'g') LIMIT 1`, [businessId, name, exceptId])).rows[0];
    if (d) throw new AppError(409, 'DUPLICATE_NAME', `A recipe called "${d.name}" already exists. Open that one, or choose another name.`, { name: 'Already in use' }, { recipeId: d.id });
  }

  /** Today's selling price, on the pricing record. The suggested price is worked out beside it and never replaces it. */
  async function setCurrentPrice(q: Queryable, req: FastifyRequest, recipeId: string, price: string | null) {
    const before = (await q.query('SELECT id, current_price FROM pricing WHERE recipe_id = $1', [recipeId])).rows[0] ?? null;
    if (before ? (before.current_price === null ? price === null : price !== null && new D(before.current_price).eq(price)) : price === null) return;
    const actor = req.auditActor().actorId;
    const after = (await q.query(
      `INSERT INTO pricing (business_id, recipe_id, current_price, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (recipe_id) DO UPDATE SET current_price = EXCLUDED.current_price, created_by = COALESCE(pricing.created_by, EXCLUDED.created_by)
       RETURNING id, current_price`, [req.businessId, recipeId, price, actor])).rows[0];
    await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'pricing.update', entity: 'pricing', entityId: after.id, before, after });
  }
  /** Setting a price is a right of its own for a client, apart from editing the dish. */
  const refusePrice = (req: FastifyRequest, b: { currentPrice?: string | null }) => {
    if (b.currentPrice !== undefined && req.actor.kind === 'client' && !req.actor.rights.has('client.pricing')) throw forbidden("You can't change selling prices");
  };

  async function writeLines(q: Queryable, recipeId: string, lines: z.infer<typeof lineSchema>[], actor: string | null, businessId: string) {
    const ids = [...new Set(lines.map((l) => l.ingredientId))];
    // Foreign keys bypass RLS, so check explicitly that every ingredient is this tenant's.
    const found = (await q.query('SELECT * FROM ingredients WHERE id = ANY($1::uuid[]) AND business_id = $2 AND archived_at IS NULL', [ids, businessId])).rows;
    if (found.length !== ids.length) throw badRequest('One or more ingredients were not found or have been retired', { lines: 'Unknown or retired ingredient' });
    for (const l of lines) {
      const ing = found.find((f) => f.id === l.ingredientId)!;
      // A line may use a built-in unit or that ingredient's own pack unit (spec 2.1.3).
      if (unitDimension(l.unit) === null && !packUnitsOf(ing).some((u) => sameUnit(l.unit, u.name))) {
        throw badRequest(`"${l.unit}" is not a unit ${ing.name} can be measured in`, { lines: `Unknown unit "${l.unit}" for ${ing.name}` });
      }
    }
    await q.query('DELETE FROM recipe_lines WHERE recipe_id = $1', [recipeId]);
    for (const [position, l] of lines.entries()) {
      await q.query('INSERT INTO recipe_lines (business_id, recipe_id, ingredient_id, qty, unit, created_by, position) VALUES ($1, $2, $3, $4, $5, $6, $7)', [businessId, recipeId, l.ingredientId, l.qty, l.unit, actor, position]);
    }
  }

  async function writeCosts(q: Queryable, recipeId: string, items: z.infer<typeof costItem>[], actor: string | null, businessId: string) {
    await q.query('DELETE FROM direct_cost_items WHERE recipe_id = $1', [recipeId]);
    const packIds = [...new Set(items.map((i) => i.packagingItemId).filter((x): x is string => !!x))];
    const packs = packIds.length
      ? (await q.query<{ id: string; cost_per_unit: string }>('SELECT id, cost_per_unit FROM packaging_items WHERE id = ANY($1::uuid[]) AND business_id = $2 AND archived_at IS NULL', [packIds, businessId])).rows
      : [];
    if (packs.length !== packIds.length) throw badRequest('One or more packaging items were not found or have been retired', { directCosts: 'Unknown or retired packaging item' });
    for (const i of items) {
      let unitCost = i.unitCost;
      const pack = packs.find((p) => p.id === i.packagingItemId);
      if (pack) {
        await q.query(
          'INSERT INTO direct_cost_items (business_id, recipe_id, kind, description, qty, unit_cost, packaging_item_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [businessId, recipeId, i.kind, i.description, i.qty, new D(pack.cost_per_unit).toFixed(4), pack.id, actor]);
        continue;
      }
      if (i.purchaseQty && i.purchasePrice) {
        // Cost per unit = total purchase price ÷ units purchased (spec 2.3.3).
        const r = costPerStandardUnit(i.purchasePrice, 1, i.purchaseQty);
        if (!r.ok) throw badRequest(r.errors.map((e) => e.message).join('; '), { directCosts: i.description });
        unitCost = r.value.toFixed(4);
      }
      await q.query(
        'INSERT INTO direct_cost_items (business_id, recipe_id, kind, description, qty, unit_cost, purchase_qty, purchase_price, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [businessId, recipeId, i.kind, i.description, i.qty, unitCost, i.purchaseQty ?? null, i.purchasePrice ?? null, actor],
      );
    }
  }

  /**
   * A new draft recipe with the same lines and costs, every quantity times `factor` (1 for a
   * plain copy). Pricing is not copied: the new recipe is priced on its own.
   */
  async function copyRecipe(q: Queryable, req: FastifyRequest, src: any, name: string, factor: Dec) {
    const times = (v: unknown) => (v === null || v === undefined ? null : factor.times(String(v)).toFixed(6));
    const actor = req.auditActor().actorId;
    const copy = (
      await q.query(
        `INSERT INTO recipes (business_id, name, category, description, preparation, notes, batch_size, expected_output, expected_saleable_output, output_unit, portion_size, created_by,
           batch_unit, production_unit, portion_qty, portion_unit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
        [req.businessId, name, src.category, src.description, src.preparation, src.notes, times(src.batch_size),
         times(src.expected_output), times(src.expected_saleable_output), src.output_unit, src.portion_size, actor,
         src.batch_unit, src.production_unit, src.portion_qty, src.portion_unit],
      )
    ).rows[0];
    await q.query(
      `INSERT INTO recipe_lines (business_id, recipe_id, ingredient_id, qty, unit, created_by, position)
       SELECT business_id, $2, ingredient_id, qty * $4::numeric, unit, $3, position FROM recipe_lines WHERE recipe_id = $1`,
      [src.id, copy.id, actor, factor.toString()],
    );
    await q.query(
      `INSERT INTO direct_cost_items (business_id, recipe_id, kind, description, qty, unit_cost, purchase_qty, purchase_price, packaging_item_id, created_by)
       SELECT business_id, $2, kind, description, qty * $4::numeric, unit_cost, purchase_qty, purchase_price, packaging_item_id, $3 FROM direct_cost_items WHERE recipe_id = $1`,
      [src.id, copy.id, actor, factor.toString()],
    );
    const recalculated = await recalculate(q, req.businessId!, { entity: 'recipe', id: copy.id });
    return { recipe: await loadRecipe(q, copy.id), recalculated };
  }

  /** The approved rate prices are built on, with the M6 flag. Null until a rate is approved. */
  async function rateInUse(q: Queryable, businessId: string) {
    const r = (await q.query('SELECT id, rate, method, assessment_period, total_overhead, total_revenue, approved_at, inputs_changed_at FROM overhead_rates WHERE business_id = $1 AND approved ORDER BY approved_at DESC LIMIT 1', [businessId])).rows[0];
    if (!r) return null;
    const inputsChanged = r.inputs_changed_at !== null || (await rateInputsDrifted(q, businessId, r));
    return { id: r.id, rate: r.rate, assessmentPeriod: r.assessment_period, approvedAt: r.approved_at, inputsChanged, inputsChangedAt: r.inputs_changed_at };
  }

  async function loadRecipe(q: Queryable, id: string) {
    const recipe = (await q.query(`SELECT r.*, ${FROM_ONBOARDING('r', 'recipes')} FROM recipes r WHERE r.id = $1`, [id])).rows[0];
    if (!recipe) throw notFound('Recipe');
    const lines = (await q.query(`SELECT l.*, i.name AS ingredient_name, i.usable_unit_cost AS ingredient_unit_cost, i.standard_unit AS ingredient_unit FROM recipe_lines l JOIN ingredients i ON i.id = l.ingredient_id WHERE l.recipe_id = $1 ORDER BY l.position NULLS LAST, i.name, l.id`, [id])).rows;
    const directCosts = (await q.query('SELECT * FROM direct_cost_items WHERE recipe_id = $1 ORDER BY kind, description', [id])).rows;
    const pricing = (await q.query('SELECT * FROM pricing WHERE recipe_id = $1', [id])).rows[0] ?? null;
    return { ...recipe, lines, directCosts, pricing, overheadRate: await rateInUse(q, recipe.business_id) };
  }

  scoped(app, 'GET', '/recipes', { client: true }, async (req) => {
    const f = parse(z.object({ retired }), req.query);
    return req.tx(async (q) => ({
      // The approved overhead rate these prices use, and whether its inputs have changed since (spec 2.9.4).
      overheadRate: await rateInUse(q, req.businessId!),
      // Pricing joined in so list screens don't need one request per recipe.
      items: (
        await q.query(
          `SELECT r.*, ${FROM_ONBOARDING('r', 'recipes')}, b.business_name, (SELECT count(*)::int FROM recipe_lines l WHERE l.recipe_id = r.id) AS ingredient_count, CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object(
             'id', p.id, 'row_version', p.row_version, 'stale', p.stale, 'calc_errors', p.calc_errors,
             'evaluated_price_type', p.evaluated_price_type, 'profitability_status', p.profitability_status,
             -- money and rates as text, like every other endpoint (JSON numbers would lose exactness)
             'target_margin', p.target_margin::text, 'suggested_price', p.suggested_price::text,
             'rounded_price', p.rounded_price::text, 'current_price', p.current_price::text,
             'proposed_price', p.proposed_price::text, 'evaluated_price', p.evaluated_price::text,
             'overhead_rate', p.overhead_rate::text, 'overhead_amount', p.overhead_amount::text,
             'total_cost', p.total_cost::text, 'profit', p.profit::text,
             'actual_margin_pct', p.actual_margin_pct::text, 'food_cost_pct', p.food_cost_pct::text,
             'current_overhead_amount', p.current_overhead_amount::text, 'current_total_cost', p.current_total_cost::text,
             'current_profit', p.current_profit::text, 'current_margin_pct', p.current_margin_pct::text,
             'current_status', p.current_status, 'price_assessments', p.price_assessments,
             'overhead_per_batch', p.overhead_per_batch::text, 'total_cost_per_batch', p.total_cost_per_batch::text) END AS pricing
           FROM recipes r JOIN businesses b ON b.id = r.business_id LEFT JOIN pricing p ON p.recipe_id = r.id
           WHERE r.business_id = $1 AND (r.archived_at IS NOT NULL) = $2 ORDER BY lower(r.name)`,
          [req.businessId, f.retired],
        )
      ).rows,
    }));
  });

  // Clients edit recipes but do not create them (matrix: "own, edit only").
  scoped(app, 'POST', '/recipes', { client: false }, async (req, reply) => {
    const body = parse(recipeCreate, req.body);
    const result = await req.tx(async (q) => {
      await refuseSameName(q, req.businessId!, body.name);
      const cols: Record<string, unknown> = { ...newRecipeColumns(body), business_id: req.businessId, created_by: req.auditActor().actorId };
      const keys = Object.keys(cols);
      const r = (await q.query(`INSERT INTO recipes (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(cols))).rows[0];
      checkOutputs(cols);
      await writeLines(q, r.id, body.lines, req.auditActor().actorId, req.businessId!);
      await writeCosts(q, r.id, body.directCosts, req.auditActor().actorId, req.businessId!);
      if (body.currentPrice) await setCurrentPrice(q, req, r.id, body.currentPrice);
      const recalculated = await recalculate(q, req.businessId!, { entity: 'recipe', id: r.id });
      const recipe = await loadRecipe(q, r.id);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'recipe.create', entity: 'recipes', entityId: r.id, after: recipe });
      return { recipe, recalculated };
    });
    return reply.code(201).send(result);
  });
  /**
   * Spec 2.2.5: each line's cost and the batch total while a recipe is being built, before it is
   * saved. The draft is written and costed exactly as a save would, then rolled back, so the
   * figures are the API's own and nothing is kept (no recipe, no audit entry, no version).
   */
  class PreviewDone { constructor(public result: unknown) {} }
  const previewSchema = z.object({
    // Left out while they are still to be entered: the ingredient lines are costed without them.
    expectedOutput: positive.optional(),
    expectedSaleableOutput: positive.optional(),
    batchSize: recipeFields.batchSize, batchUnit: recipeFields.batchUnit, productionUnit: recipeFields.productionUnit, outputUnit: recipeFields.outputUnit,
    productionBatchSize: recipeFields.productionBatchSize, portionQty: recipeFields.portionQty, portionUnit: recipeFields.portionUnit, currentPrice: recipeFields.currentPrice,
    lines: z.array(lineSchema).max(200),
    directCosts: z.array(costItem).max(100).default([]),
  });
  scoped(app, 'POST', '/recipes/preview', { client: true, read: true }, async (req) => {
    const body = parse(previewSchema, req.body);
    try {
      await req.tx(async (q) => {
        const actor = req.auditActor().actorId;
        const cols: Record<string, unknown> = {
          ...newRecipeColumns({ ...body, expectedOutput: body.expectedOutput ?? '1', expectedSaleableOutput: body.expectedSaleableOutput ?? '1' }),
          name: `preview ${randomUUID()}`, business_id: req.businessId, created_by: actor,
        };
        const keys = Object.keys(cols);
        const r = (await q.query(`INSERT INTO recipes (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(cols))).rows[0];
        await writeLines(q, r.id, body.lines, actor, req.businessId!);
        await writeCosts(q, r.id, body.directCosts, actor, req.businessId!);
        if (body.currentPrice) await q.query('INSERT INTO pricing (business_id, recipe_id, current_price) VALUES ($1, $2, $3)', [req.businessId, r.id, body.currentPrice]);
        await recalculate(q, req.businessId!, { entity: 'recipe', id: r.id });
        const sheet = await costingSheet(q, r.id, { known: { output: body.expectedOutput !== undefined, saleable: body.expectedSaleableOutput !== undefined } });
        const rec = (await q.query(`SELECT batch_direct_cost, direct_cost_per_unit, calc_errors FROM recipes WHERE id = $1`, [r.id])).rows[0];
        const packIds = body.directCosts.map((c) => c.packagingItemId).filter((x): x is string => !!x);
        const packs = packIds.length
          ? (await q.query<{ id: string; cost_per_unit: string }>('SELECT id, cost_per_unit::text FROM packaging_items WHERE id = ANY($1::uuid[])', [packIds])).rows
          : [];
        throw new PreviewDone({
          sheet,
          lineCosts: sheet.ingredients.map((l) => l.cost),
          // Quantity × the unit cost a save stores for the line (see writeLines).
          directCosts: body.directCosts.map((c) => {
            const pack = packs.find((p) => p.id === c.packagingItemId);
            const each = pack ? new D(pack.cost_per_unit).toFixed(4)
              : c.purchaseQty && c.purchasePrice ? new D(c.purchasePrice).div(c.purchaseQty).toFixed(4)
              : c.unitCost;
            return each === undefined ? null : new D(c.qty).times(each).toFixed(4);
          }),
          batchDirectCost: rec.batch_direct_cost,
          directCostPerUnit: rec.direct_cost_per_unit,
          errors: rec.calc_errors,
        });
      });
    } catch (e) {
      if (e instanceof PreviewDone) return e.result;
      throw e;
    }
    throw new Error('preview did not finish');
  });
  /** A new recipe's columns. What is not given follows the output, as it always has: one unit throughout, and the output as the batch. */
  function newRecipeColumns(o: Record<string, unknown>): Record<string, unknown> {
    const c = recipeColumns(o);
    c.output_unit ??= 'portion';
    c.production_unit ??= c.output_unit;
    if (c.batch_size === undefined) Object.assign(c, { batch_size: c.expected_output, batch_unit: c.production_unit });
    return c;
  }
  /** The columns for what was sent, with the portion's words kept in step with its measure. */
  function recipeColumns(o: Record<string, unknown>): Record<string, unknown> {
    const c = toRecipeColumns(o);
    if ((c.portion_qty === undefined) !== (c.portion_unit === undefined) || (c.portion_qty === null) !== (c.portion_unit === null)) {
      throw badRequest('Give the portion size as a quantity and a unit', { portionQty: 'Give the quantity and the unit' });
    }
    if (c.portion_qty !== undefined && c.portion_size === undefined) {
      c.portion_size = c.portion_qty === null ? null : `${new D(c.portion_qty as string)} ${c.portion_unit === 'l' ? 'L' : c.portion_unit}`;
    }
    return c;
  }
  const toRecipeColumns = (o: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(o).filter(([k, v]) => R_COLUMN[k] && v !== undefined).map(([k, v]) => [R_COLUMN[k]!, v]));

  route(app, 'GET', '/v1/recipes/:id', entity('recipes'), async (req) =>
    req.tx(async (q) => {
      const id = (req.params as { id: string }).id;
      const { labour_check_by, labour_check_at, labour_check_note, labour_check_fingerprint, ...r } = await loadRecipe(q, id);
      // Spec 2.3.4: staff see whether this costing may count labour twice. An internal check, not for the client.
      if (isClient(req)) return r;
      const { fingerprint, ...check } = await labourCheck(q, id);
      return { ...r, labourCheck: check };
    }));

  /** The product costing sheet: what the recipe costs now, and beside it the version last approved (staff). */
  route(app, 'GET', '/v1/recipes/:id/costing-sheet', entity('recipes'), async (req) =>
    req.tx((q) => costingSheet(q, (req.params as { id: string }).id, { approved: !isClient(req) })));

  route(app, 'PATCH', '/v1/recipes/:id', entity('recipes', 'client.recipes'), async (req) => {
    const id = (req.params as { id: string }).id;
    const body = parse(z.object(recipeFields).partial().extend({ directCosts: z.array(costItem).max(100).optional(), rowVersion }), req.body);
    refusePrice(req, body);
    return req.tx(async (q) => {
      const actor = req.auditActor().actorId;
      const { before, after } = await patchRow(q, 'recipes', id, body.rowVersion, recipeColumns(body), Object.values(R_COLUMN));
      refuseRetired(before);
      if (body.name !== undefined && body.name !== before.name) await refuseSameName(q, req.businessId!, body.name, id);
      if (['expectedOutput', 'expectedSaleableOutput', 'productionUnit', 'outputUnit', 'portionQty'].some((k) => k in body)) checkOutputs(after);
      if (body.lines) await writeLines(q, id, body.lines, actor, req.businessId!);
      if (body.directCosts) await writeCosts(q, id, body.directCosts, actor, req.businessId!);
      if (body.currentPrice !== undefined) await setCurrentPrice(q, req, id, body.currentPrice);
      // Editing an approved recipe starts a new draft version; the approved one stays in `versions`.
      if (after.status === 'approved' && Object.keys(body).some((k) => k !== 'rowVersion' && !PLANNING.includes(k))) {
        await q.query(`UPDATE recipes SET status = 'draft', version_no = version_no + 1, changed_since_approval = false WHERE id = $1`, [id]);
      }
      const recalculated = await recalculate(q, req.businessId!, { entity: 'recipe', id });
      const recipe = await loadRecipe(q, id);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'recipe.update', entity: 'recipes', entityId: id, before, after: recipe });
      return { recipe, recalculated };
    });
  });

  // Spec 2.2.6. The preview never changes the saved recipe; saving makes a new recipe at the
  // new size (below), so an approved costing is never rewritten by scaling.
  // New batch size ÷ original batch size, or the same thing asked for by what the batch produces.
  const scaleFields = { newBatchSize: positive.optional(), newOutput: positive.optional() };
  const oneSize = (b: { newBatchSize?: string; newOutput?: string }) => (b.newBatchSize === undefined) !== (b.newOutput === undefined);
  const ONE_SIZE = { message: 'Give the new batch size', path: ['newBatchSize'] };
  function scaleBy(r: Record<string, any>, b: { newBatchSize?: string; newOutput?: string }): Dec {
    const f = b.newBatchSize !== undefined ? batchScaleFactor(r.batch_size ?? r.expected_output, b.newBatchSize) : batchScaleFactor(r.expected_output, b.newOutput!);
    if (!f.ok) throw badRequest(f.errors.map((e) => e.message).join('; '));
    return f.value;
  }
  route(app, 'POST', '/v1/recipes/:id/scale', { ...entity('recipes'), clientGate: 'read', ...READ_ONLY }, async (req) => {
    const id = (req.params as { id: string }).id;
    const body = parse(z.object(scaleFields).refine(oneSize, ONE_SIZE), req.body);
    return req.tx(async (q) => {
      const r = await loadRecipe(q, id);
      const factor = scaleBy(r, body);
      const lines = await costLines(q, id);
      const items = await costDirectItems(q, id);
      // Totals only when the recipe is fully costed: a total that leaves a line out would read as cheaper than it is.
      const complete = !r.stale && !r.calc_errors && r.batch_direct_cost !== null && lines.every((l) => l.cost !== null);
      const total = (v: Dec[]) => (complete ? v.reduce((t, x) => t.plus(x), new D(0)).times(factor).toFixed(4) : null);
      const kind = (k: string) => items.filter((i) => i.kind === k).map((i) => i.amount);
      const ingredients = lines.flatMap((l) => (l.cost ? [l.cost] : []));
      return {
        factor: factor.toString(),
        originalBatchSize: r.batch_size, newBatchSize: factor.times(r.batch_size ?? r.expected_output).toFixed(6), batchUnit: r.batch_unit,
        originalOutput: r.expected_output, newOutput: body.newOutput ?? factor.times(r.expected_output).toFixed(6), productionUnit: r.production_unit,
        saleableOutput: factor.times(r.expected_saleable_output).toFixed(6), outputUnit: r.output_unit,
        lines: lines.map((l) => ({ ingredientId: l.ingredientId, ingredient: l.name, unit: l.unit, qty: factor.times(l.qty).toFixed(6), lineCost: l.cost === null ? null : l.cost.times(factor).toFixed(4) })),
        directCosts: items.map((d) => ({ kind: d.kind, description: d.description, qty: factor.times(d.qty).toFixed(6) })),
        ingredientCost: total(ingredients), packagingCost: total(kind('packaging')), labourCost: total(kind('labour')), otherCost: total(kind('other')),
        batchDirectCost: total([...ingredients, ...items.map((i) => i.amount)]),
        // Per unit it is the same as the saved recipe.
        directCostPerUnit: complete ? r.direct_cost_per_unit : null,
        incomplete: complete ? null : 'Some lines have no cost yet, so the batch total cannot be shown. Fix the recipe’s cost first.',
      };
    });
  });

  route(app, 'POST', '/v1/recipes/:id/scale/save', entity('recipes', false), async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const b = parse(z.object({ ...scaleFields, name: z.string().trim().min(1).max(200).optional() }).refine(oneSize, ONE_SIZE), req.body);
    const result = await req.tx(async (q) => {
      const src = await loadRecipe(q, id);
      const factor = scaleBy(src, b);
      const size = b.newBatchSize !== undefined ? `${new D(b.newBatchSize)} ${src.batch_unit ?? ''}` : `${new D(b.newOutput!)} ${src.production_unit}`;
      const name = b.name ?? `${src.name} (batch of ${size.trim()})`.slice(0, 200);
      await refuseSameName(q, req.businessId!, name);
      const recipe = await copyRecipe(q, req, src, name, factor);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'recipe.scale_save', entity: 'recipes', entityId: recipe.recipe.id,
        after: { from: id, name, factor: factor.toString(), newBatchSize: b.newBatchSize, newOutput: b.newOutput } });
      return recipe;
    });
    return reply.code(201).send(result);
  });

  route(app, 'POST', '/v1/recipes/:id/approve', { ...entity('recipes', false), right: 'recipes.approve' }, async (req) => {
    const id = (req.params as { id: string }).id;
    // Spec 2.3.4: when direct labour may also be in overhead, approval needs the consultant's word that it is not.
    const body = parse(z.object({
      confirmLabourNotInOverhead: z.literal(true).optional(),
      labourNote: z.string().trim().min(10, 'Say briefly why the labour is not counted twice').max(1000).optional(),
    }), req.body ?? {});
    return req.tx(async (q) => {
      const r = await loadRecipe(q, id);
      refuseRetired(r);
      if (r.stale || r.calc_errors) throw conflict('Resolve calculation errors before approving this costing', 'NOT_CALCULATED');
      if (r.status === 'approved' && !r.changed_since_approval) throw conflict('This version is already approved', 'INVALID_TRANSITION');
      const labour = await labourCheck(q, id);
      if (labour.status === 'warning') {
        if (!body.confirmLabourNotInOverhead) {
          throw new AppError(409, 'LABOUR_DOUBLE_COUNT', labour.message!, undefined, {
            recipeLabour: labour.recipeLabour, overheadLabour: labour.overheadLabour,
          });
        }
        if (!body.labourNote) throw badRequest('Say briefly why the labour is not counted twice', { labourNote: 'Required' });
        await q.query(
          'UPDATE recipes SET labour_check_by = $2, labour_check_at = now(), labour_check_note = $3, labour_check_fingerprint = $4 WHERE id = $1',
          [id, req.auditActor().actorId, body.labourNote, labour.fingerprint]);
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'recipe.labour_confirm', entity: 'recipes', entityId: id,
          after: { note: body.labourNote, recipeLabour: labour.recipeLabour.map((l) => l.description), overheadLabour: labour.overheadLabour.map((e) => e.description) } });
      }
      if (r.status === 'approved') {
        // Figures moved under an approved costing (an ingredient price or the overhead rate changed):
        // approving again records them as the next version.
        r.version_no = (await q.query(`UPDATE recipes SET version_no = version_no + 1 WHERE id = $1 RETURNING version_no`, [id])).rows[0].version_no;
      }
      const v = (
        await q.query(
          `INSERT INTO versions (business_id, entity, entity_id, version_no, snapshot, engine_version, approved_by)
           VALUES ($1, 'recipes', $2, $3, $4, $5, $6) RETURNING id, version_no, approved_at`,
          [req.businessId, id, r.version_no, JSON.stringify(r), ENGINE_VERSION, req.auditActor().actorId],
        )
      ).rows[0];
      await q.query(`UPDATE recipes SET status = 'approved', changed_since_approval = false WHERE id = $1`, [id]);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'recipe.approve', entity: 'recipes', entityId: id, after: { versionId: v.id, version_no: v.version_no } });
      return { version: v };
    });
  });

  // Copy a recipe with its lines and direct costs as a new draft (spec 2.2.9).
  route(app, 'POST', '/v1/recipes/:id/duplicate', entity('recipes', false), async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const { name } = parse(z.object({ name: z.string().min(1).max(200).optional() }), req.body);
    const result = await req.tx(async (q) => {
      const src = await loadRecipe(q, id);
      if (name) await refuseSameName(q, req.businessId!, name);
      const taken = new Set((await q.query<{ name: string }>('SELECT lower(name) AS name FROM recipes WHERE business_id = $1 AND archived_at IS NULL', [req.businessId])).rows.map((r) => r.name));
      let copyName = `${src.name.slice(0, 180)} (copy)`;
      for (let n = 2; taken.has(copyName.toLowerCase()); n++) copyName = `${src.name.slice(0, 180)} (copy ${n})`;
      const out = await copyRecipe(q, req, src, name ?? copyName, new D(1));
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'recipe.duplicate', entity: 'recipes', entityId: out.recipe.id, after: { from: id, name: out.recipe.name } });
      return out;
    });
    return reply.code(201).send(result);
  });

  route(app, 'GET', '/v1/recipes/:id/versions', entity('recipes', false), async (req) =>
    req.tx(async (q) => ({
      items: (await q.query(`SELECT id, version_no, engine_version, approved_by, approved_at, snapshot FROM versions WHERE entity = 'recipes' AND entity_id = $1 ORDER BY version_no DESC`, [(req.params as { id: string }).id])).rows,
    })),
  );

  route(app, 'GET', '/v1/recipes/:id/cost', entity('recipes'), async (req) => {
    const id = (req.params as { id: string }).id;
    return req.tx(async (q) => {
      let r = await loadRecipe(q, id);
      let recalculated: Awaited<ReturnType<typeof recalculate>> = [];
      if (r.stale || r.pricing?.stale) {
        recalculated = await recalculate(q, req.businessId!, { entity: 'recipe', id });
        r = await loadRecipe(q, id);
      }
      return {
        recipeId: id,
        direct: {
          ingredients: r.ingredient_cost, packaging: r.packaging_cost, labour: r.labour_cost, other: r.other_cost,
          batchTotal: r.batch_direct_cost, perSaleableUnit: r.direct_cost_per_unit,
        },
        overhead: r.pricing ? { rate: r.pricing.overhead_rate, perUnit: r.pricing.overhead_amount } : null,
        total: r.pricing?.total_cost ?? null,
        errors: r.calc_errors ?? r.pricing?.calc_errors ?? null,
        stale: r.stale,
        recalculated,
      };
    });
  });

  // ── Overhead ─────────────────────────────────────────────────────────
  const monthly = (amount: unknown, frequency: ExpenseFrequency) => {
    const r = monthlyEquivalent(amount as string, frequency);
    if (!r.ok) throw badRequest(r.errors.map((e) => e.message).join('; '), { amount: 'Invalid amount' });
    return r.value.toFixed(4);
  };
  const expenseSchema = z.object({
    description: z.string().min(1).max(200),
    category: z.string().max(100).nullable().optional(),
    amount: nonNegative,
    period,
    // Daily, weekly, fortnightly, quarterly and annual costs recur from `period` onwards at their monthly
    // equivalent (spec 2.4.2). A monthly entry or a one-off counts in its own month only.
    frequency: z.enum(['daily', 'weekly', 'fortnightly', 'monthly', 'every_month', 'quarterly', 'annual', 'one_off']).default('monthly'),
    notes: z.string().max(2000).nullable().optional(),
    classification: z.enum(['overhead', 'direct']),
    costBehaviour: z.enum(['fixed', 'variable', 'unclassified']).default('unclassified'),
  });

  /** Spec 2.3.4: an overhead expense that looks like staff costs, saved while recipes carry direct labour. */
  async function labourWarning(q: Queryable, businessId: string, e: { classification: string; description: string; category: string | null }) {
    if (e.classification !== 'overhead' || !looksLikeLabour(e)) return null;
    const recipes = await recipesWithLabour(q, businessId);
    if (recipes.length === 0) return null;
    return {
      recipes,
      message: `This looks like a staff cost, and ${recipes.length === 1 ? 'a recipe includes' : `${recipes.length} recipes include`} direct labour. ` +
        'Make sure the same wages are not counted in both. Affected costings must be confirmed before they are approved again.',
    };
  }

  scoped(app, 'GET', '/expenses', { client: false }, async (req) => {
    const f = parse(z.object({ retired }), req.query);
    return req.tx(async (q) => ({ items: (await q.query(`SELECT e.*, ${FROM_ONBOARDING('e', 'expenses')} FROM expenses e WHERE e.business_id = $1 AND (e.archived_at IS NOT NULL) = $2 ORDER BY e.period DESC, e.description`, [req.businessId, f.retired])).rows }));
  });

  scoped(app, 'POST', '/expenses', { client: false }, async (req, reply) => {
    const b = parse(expenseSchema, req.body);
    const row = await req.tx(async (q) => {
      const e = (
        await q.query(
          `INSERT INTO expenses (business_id, description, category, amount, period, classification, cost_behaviour, created_by, frequency, monthly_amount, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
          [req.businessId, b.description, b.category ?? null, b.amount, b.period, b.classification, b.costBehaviour, req.auditActor().actorId,
           b.frequency, monthly(b.amount, b.frequency), b.notes ?? null],
        )
      ).rows[0];
      const flagged = e.classification === 'overhead' ? await flagRatesFor(q, req.businessId!, [e.period], e.frequency) : [];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'expense.create', entity: 'expenses', entityId: e.id, after: e });
      return { ...e, overheadRateInputsChanged: flagged.length > 0, labourWarning: await labourWarning(q, req.businessId!, e) };
    });
    return reply.code(201).send(row);
  });

  route(app, 'PATCH', '/v1/expenses/:id', entity('expenses', false), async (req) => {
    const id = (req.params as { id: string }).id;
    const b = parse(expenseSchema.partial().extend({ rowVersion }), req.body);
    return req.tx(async (q) => {
      const current = (await q.query('SELECT amount, frequency, archived_at FROM expenses WHERE id = $1', [id])).rows[0];
      if (!current) throw notFound('Expense');
      refuseRetired(current);
      const monthlyAmount = b.amount !== undefined || b.frequency !== undefined ? monthly(b.amount ?? current.amount, b.frequency ?? current.frequency) : undefined;
      const { before, after } = await patchRow(q, 'expenses', id, b.rowVersion,
        { description: b.description, category: b.category, amount: b.amount, period: b.period, classification: b.classification, cost_behaviour: b.costBehaviour,
          frequency: b.frequency, monthly_amount: monthlyAmount, notes: b.notes },
        ['description', 'category', 'amount', 'period', 'classification', 'cost_behaviour', 'frequency', 'monthly_amount', 'notes']);
      // Only a change that moves the overhead total matters to the rate; a note or a category does not.
      const moved = ['amount', 'monthly_amount', 'period', 'frequency', 'classification'].some((k) => String(before[k]) !== String(after[k]));
      const flagged = moved && (before.classification === 'overhead' || after.classification === 'overhead')
        ? await flagRatesFor(q, req.businessId!, [before.period, after.period], [before.frequency, after.frequency].find((f) => f !== 'monthly') ?? 'monthly')
        : [];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'expense.update', entity: 'expenses', entityId: id, before, after });
      return { ...after, overheadRateInputsChanged: flagged.length > 0, labourWarning: await labourWarning(q, req.businessId!, after) };
    });
  });

  scoped(app, 'GET', '/revenue', { client: false }, async (req) =>
    req.tx(async (q) => ({ items: (await q.query('SELECT * FROM revenue_periods WHERE business_id = $1 ORDER BY period', [req.businessId])).rows })),
  );

  route(app, 'PUT', '/v1/businesses/:id/revenue/:period', { auth: 'staff', business: { param: 'id' } }, async (req) => {
    const p = parse(z.object({ period }), { period: (req.params as { period: string }).period }).period;
    const { revenue } = parse(z.object({ revenue: nonNegative }), req.body);
    return req.tx(async (q) => {
      const before = (await q.query('SELECT revenue FROM revenue_periods WHERE business_id = $1 AND period = $2', [req.businessId, p])).rows[0] ?? null;
      const row = (
        await q.query(
          `INSERT INTO revenue_periods (business_id, period, revenue, created_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (business_id, period) DO UPDATE SET revenue = EXCLUDED.revenue RETURNING *`,
          [req.businessId, p, revenue, req.auditActor().actorId],
        )
      ).rows[0];
      const flagged = !before || String(before.revenue) !== String(row.revenue) ? await flagRatesFor(q, req.businessId!, [p]) : [];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'revenue.set', entity: 'revenue_periods', entityId: row.id, before, after: row });
      return { ...row, overheadRateInputsChanged: flagged.length > 0 };
    });
  });

  scoped(app, 'GET', '/overhead-rates', { client: false }, async (req) =>
    req.tx(async (q) => {
      const items = (await q.query('SELECT * FROM overhead_rates WHERE business_id = $1 ORDER BY created_at DESC', [req.businessId])).rows;
      // Each rate says whether its months still add up to what it was calculated from.
      for (const r of items) r.inputs_changed = r.inputs_changed_at !== null || (await rateInputsDrifted(q, req.businessId!, r));
      return { items };
    }),
  );

  // What the client expects, from onboarding: projected monthly figures and projected expenses.
  // Read on their own and labelled as projections; no total here includes an actual expense.
  scoped(app, 'GET', '/projections', { client: false }, async (req) =>
    req.tx(async (q) => {
      const figures = (await q.query('SELECT * FROM projected_figures WHERE business_id = $1 AND archived_at IS NULL ORDER BY period', [req.businessId])).rows;
      const expenses = (await q.query('SELECT * FROM projected_expenses WHERE business_id = $1 AND archived_at IS NULL ORDER BY period, description', [req.businessId])).rows;
      const monthly = expenses.reduce((sum, e) => sum.plus(e.monthly_amount ?? 0), new D(0));
      return { basis: 'projected' as const, figures, expenses, expensesMonthlyTotal: monthly.toFixed(4), expensesNotConverted: expenses.filter((e) => e.monthly_amount === null).length };
    }));

  const rateNotes = {
    assumptions: z.string().max(2000).nullable().optional(),
    effectiveFrom: isoDate.nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  };
  const historicalBody = z.object({ method: z.literal('historical').default('historical'), fromPeriod: period, toPeriod: period, ...rateNotes });
  // Start-ups without reliable records: one projected month of overhead and of revenue (spec 2.4.5).
  const projectedBody = z.object({ method: z.literal('projected'), projectedOverhead: nonNegative, projectedRevenue: positive, ...rateNotes });

  scoped(app, 'POST', '/overhead-rate/calculate', { client: false }, async (req, reply) => {
    const isProjected = (req.body as { method?: string } | null)?.method === 'projected' && (req.body as any).projectedRevenue !== undefined;
    const b = isProjected ? parse(projectedBody, req.body) : parse(historicalBody.extend({ method: z.enum(['historical', 'projected']).default('historical') }), req.body);
    if ('toPeriod' in b && b.toPeriod < b.fromPeriod) throw badRequest('toPeriod must not be before fromPeriod', { toPeriod: 'Before fromPeriod' });
    const result = await req.tx(async (q) => {
      let months: { period: string; overhead: string; revenue: string | null }[];
      let label: string;
      if ('projectedRevenue' in b) {
        months = [{ period: 'projected', overhead: b.projectedOverhead, revenue: b.projectedRevenue }];
        label = 'projected month';
      } else {
        months = (
          await q.query<{ period: string; overhead: string; revenue: string | null }>(
            `SELECT r.period, r.revenue,
                    COALESCE((SELECT sum(COALESCE(e.monthly_amount, e.amount)) FROM expenses e
                              WHERE e.business_id = r.business_id AND e.classification = 'overhead' AND e.archived_at IS NULL AND ${expenseAppliesSql('e', 'r.period')}), 0)::text AS overhead
             FROM revenue_periods r WHERE r.business_id = $1 AND r.period BETWEEN $2 AND $3 ORDER BY r.period`,
            [req.businessId, b.fromPeriod, b.toPeriod],
          )
        ).rows;
        const expected = monthsBetween(b.fromPeriod, b.toPeriod);
        const missing = expected.filter((m) => !months.some((x) => x.period === m));
        if (missing.length) throw badRequest(`Revenue is missing for ${missing.join(', ')}`, { revenue: 'Missing months' });
        label = `${b.fromPeriod}..${b.toPeriod}`;
      }
      // Sum of overhead ÷ sum of revenue. Never the average of monthly percentages (§2.4.4).
      const r = overheadRecoveryRate(months.map((m) => ({ overhead: m.overhead, revenue: m.revenue! })));
      if (!r.ok) throw badRequest(r.errors.map((e) => e.message).join('; '));
      if (r.value.rate.gte(1)) throw badRequest('Overhead is equal to or above revenue, so no price could recover it. Check the figures.', { rate: '100% or more' });
      const row = (
        await q.query(
          `INSERT INTO overhead_rates (business_id, method, assessment_period, total_overhead, total_revenue, rate, created_by, assumptions, effective_from, notes, source)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
          [req.businessId, b.method, label, r.value.totalOverhead.toFixed(4), r.value.totalRevenue.toFixed(4), r.value.rate.toFixed(6), req.auditActor().actorId,
           b.assumptions ?? null, b.effectiveFrom ?? null, b.notes ?? null, JSON.stringify({ months })],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'overhead_rate.calculate', entity: 'overhead_rates', entityId: row.id, after: row });
      return { overheadRate: row, months };
    });
    return reply.code(201).send(result);
  });

  scoped(app, 'POST', '/overhead-rate/approve', { client: false }, async (req) => {
    const { overheadRateId } = parse(z.object({ overheadRateId: uuid }), req.body);
    return req.tx(async (q) => {
      const pending = (await q.query('SELECT * FROM overhead_rates WHERE id = $1 AND business_id = $2 AND NOT approved FOR UPDATE', [overheadRateId, req.businessId])).rows[0];
      if (!pending) throw notFound('Unapproved overhead rate');
      // A figure changed between calculating and approving: approving would put an out-of-date rate in use.
      if (await rateInputsDrifted(q, req.businessId!, pending)) {
        throw conflict(`An expense or a month’s revenue in ${pending.assessment_period.replace('..', ' to ')} changed after this rate was calculated. Calculate it again, then approve.`, 'RATE_INPUTS_CHANGED');
      }
      const row = (
        await q.query(
          `UPDATE overhead_rates SET approved = true, approved_by = $3, approved_at = now()
           WHERE id = $1 AND business_id = $2 AND NOT approved RETURNING *`,
          [overheadRateId, req.businessId, req.auditActor().actorId],
        )
      ).rows[0];
      const recalculated = await recalculate(q, req.businessId!, { entity: 'overhead_rate' });
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'overhead_rate.approve', entity: 'overhead_rates', entityId: row.id, after: row });
      return { overheadRate: row, recalculated };
    });
  });

  // ── Pricing ──────────────────────────────────────────────────────────
  route(app, 'GET', '/v1/recipes/:id/pricing', entity('recipes'), async (req) =>
    req.tx(async (q) => {
      const p = (await q.query('SELECT * FROM pricing WHERE recipe_id = $1', [(req.params as { id: string }).id])).rows[0];
      if (!p) throw notFound('Pricing');
      return p;
    }),
  );

  route(app, 'PUT', '/v1/recipes/:id/pricing', entity('recipes', 'client.pricing'), async (req) => {
    const recipeId = (req.params as { id: string }).id;
    const b = parse(
      z.object({
        rowVersion: rowVersion.optional(),
        targetMargin: rate.optional(),
        roundingStep: positive.nullable().optional(),
        roundingMode: z.enum(['up', 'nearest', 'down']).optional(),
        currentPrice: positive.nullable().optional(),
        proposedPrice: positive.nullable().optional(),
        evaluatedPriceType: z.enum(['current', 'proposed', 'suggested', 'rounded']).optional(),
      }),
      req.body,
    );
    const changes: Record<string, unknown> = {
      target_margin: b.targetMargin, rounding_step: b.roundingStep, rounding_mode: b.roundingMode,
      current_price: b.currentPrice, proposed_price: b.proposedPrice, evaluated_price_type: b.evaluatedPriceType,
    };
    if (isClient(req)) {
      const blocked = Object.entries(changes).filter(([k, v]) => v !== undefined && !['current_price', 'proposed_price'].includes(k)).map(([k]) => k);
      if (blocked.length) throw forbidden(`You can't change these fields: ${blocked.join(', ')}`);
    }
    return req.tx(async (q) => {
      const recipe = (await q.query('SELECT id, archived_at FROM recipes WHERE id = $1', [recipeId])).rows[0];
      if (!recipe) throw notFound('Recipe');
      refuseRetired(recipe);
      const existing = (await q.query('SELECT id, row_version, created_by FROM pricing WHERE recipe_id = $1 FOR UPDATE', [recipeId])).rows[0];
      let before = null;
      if (existing) {
        // The row made automatically at first costing (fix list L8) holds nothing anyone typed,
        // so the first save needs no version; every later one does.
        const first = existing.created_by === null && b.rowVersion === undefined;
        if (first) await q.query('UPDATE pricing SET created_by = $2 WHERE id = $1', [existing.id, req.auditActor().actorId]);
        else if (b.rowVersion === undefined) throw badRequest('rowVersion is required when updating pricing', { rowVersion: 'Required' });
        const version = first ? (await q.query<{ row_version: number }>('SELECT row_version FROM pricing WHERE id = $1', [existing.id])).rows[0]!.row_version : b.rowVersion!;
        ({ before } = await patchRow(q, 'pricing', existing.id, version, changes, Object.keys(changes)));
      } else {
        const cols = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
        const keys = ['business_id', 'recipe_id', 'created_by', ...Object.keys(cols)];
        await q.query(`INSERT INTO pricing (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, [
          req.businessId, recipeId, req.auditActor().actorId, ...Object.values(cols),
        ]);
      }
      const recalculated = await recalculate(q, req.businessId!, { entity: 'pricing', recipeId });
      const after = (await q.query('SELECT * FROM pricing WHERE recipe_id = $1', [recipeId])).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'pricing.update', entity: 'pricing', entityId: after.id, before, after });
      return { pricing: after, recalculated };
    });
  });

  // ── Competitors ──────────────────────────────────────────────────────
  const competitorSchema = z.object({
    product: z.string().min(1).max(200),
    competitor: z.string().min(1).max(200),
    price: positive,
    portionSize: z.string().max(100).nullable().optional(),
    location: z.string().max(200).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    comparable: z.boolean().default(true),
    source: z.string().max(300).nullable().optional(),
    observedOn: isoDate.nullable().optional(),
    includeInAverage: z.boolean().default(true),
    exclusionReason: z.string().max(300).nullable().optional(),
  });
  const statsFor = (rows: any[]) => {
    const s = competitorStats(rows.map((c) => ({ price: c.price, includeInAverage: c.include_in_average, comparable: c.comparable })));
    if (!s.ok) return null;
    return { count: s.value.count, average: s.value.average?.toFixed(2) ?? null, low: s.value.low?.toFixed(2) ?? null, high: s.value.high?.toFixed(2) ?? null };
  };

  route(app, 'GET', '/v1/recipes/:id/competitors', entity('recipes', false), async (req) => {
    const f = parse(z.object({ retired }), req.query);
    return req.tx(async (q) => {
      const recipeId = (req.params as { id: string }).id;
      const items = (await q.query('SELECT * FROM competitors WHERE recipe_id = $1 AND (archived_at IS NOT NULL) = $2 ORDER BY observed_on DESC NULLS LAST', [recipeId, f.retired])).rows;
      const stats = statsFor(items);
      // §2.7.4 Each of our prices against the average comparable price. A reference, never an instruction.
      const p = (await q.query('SELECT current_price, suggested_price, proposed_price FROM pricing WHERE recipe_id = $1', [recipeId])).rows[0];
      const comparison = (['current', 'suggested', 'proposed'] as const).map((kind) => {
        const price = p?.[`${kind}_price`] ?? null;
        if (price === null || !stats?.average) return { kind, price, difference: null, differencePct: null, position: null };
        const c = priceComparison(price, stats.average);
        return c.ok
          ? { kind, price, difference: c.value.difference.toFixed(2), differencePct: c.value.differencePct.toFixed(2), position: c.value.position }
          : { kind, price, difference: null, differencePct: null, position: null };
      });
      return { items, stats, comparison };
    });
  });

  route(app, 'POST', '/v1/recipes/:id/competitors', entity('recipes', false), async (req, reply) => {
    const recipeId = (req.params as { id: string }).id;
    const b = parse(competitorSchema.refine((c) => c.includeInAverage || !!c.exclusionReason, { message: 'Give a reason for excluding this record', path: ['exclusionReason'] }), req.body);
    const row = await req.tx(async (q) => {
      const c = (
        await q.query(
          `INSERT INTO competitors (business_id, recipe_id, product, competitor, price, portion_size, comparable, source, observed_on, include_in_average, exclusion_reason, created_by, location, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
          [req.businessId, recipeId, b.product, b.competitor, b.price, b.portionSize ?? null, b.comparable, b.source ?? null, b.observedOn ?? null, b.includeInAverage, b.exclusionReason ?? null, req.auditActor().actorId,
           b.location ?? null, b.notes ?? null],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'competitor.create', entity: 'competitors', entityId: c.id, after: c });
      return c;
    });
    return reply.code(201).send(row);
  });

  route(app, 'PATCH', '/v1/competitors/:id', entity('competitors', false), async (req) => {
    const id = (req.params as { id: string }).id;
    const b = parse(competitorSchema.partial().extend({ rowVersion }), req.body);
    return req.tx(async (q) => {
      const cur = (await q.query('SELECT archived_at, include_in_average, exclusion_reason FROM competitors WHERE id = $1', [id])).rows[0];
      refuseRetired(cur ?? {});
      // An excluded price always carries its reason; one put back in the average loses it.
      const include = b.includeInAverage ?? cur?.include_in_average;
      if (include === false && !(b.exclusionReason !== undefined ? b.exclusionReason : cur?.exclusion_reason)?.trim()) {
        throw badRequest('Give a reason for excluding this record', { exclusionReason: 'Required when excluded' });
      }
      if (include === true && b.includeInAverage === true) b.exclusionReason = null;
      const { before, after } = await patchRow(q, 'competitors', id, b.rowVersion, {
        product: b.product, competitor: b.competitor, price: b.price, portion_size: b.portionSize, comparable: b.comparable,
        source: b.source, observed_on: b.observedOn, include_in_average: b.includeInAverage, exclusion_reason: b.exclusionReason,
        location: b.location, notes: b.notes,
      }, ['product', 'competitor', 'price', 'portion_size', 'comparable', 'source', 'observed_on', 'include_in_average', 'exclusion_reason', 'location', 'notes']);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'competitor.update', entity: 'competitors', entityId: id, before, after });
      return after;
    });
  });
}

/**
 * Packaging bought once and used by many recipes (spec 2.3.3, 2.9.4; fix list M7). A recipe's
 * packaging line points at an item and gives a quantity; changing the item's price or pack
 * recalculates every recipe that uses it and names them in the response.
 */
function packagingRoutes(app: FastifyInstance) {
  const fields = {
    name: z.string().trim().min(1).max(200),
    purchaseUnit: z.string().trim().min(1).max(30).default('pack'),
    packCount: positive.default('1'),
    unitsPerPack: positive,
    price: nonNegative,
    supplier: z.string().max(200).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    category: z.string().trim().max(100).nullable().optional(),
    // How many of the item one product, or one batch, normally takes (from onboarding).
    usualQty: positive.nullable().optional(),
    usualPer: z.enum(['product', 'batch']).nullable().optional(),
  };
  const cost = (price: unknown, packs: unknown, units: unknown) => {
    const r = costPerStandardUnit(price as string, packs as string, units as string);
    if (!r.ok) throw badRequest(r.errors.map((e) => e.message).join('; '), { price: 'Invalid' });
    return r.value.toFixed(6);
  };
  const unique = async <T>(fn: () => Promise<T>) => {
    try { return await fn(); } catch (err) {
      if ((err as { code?: string }).code === '23505') throw conflict('A packaging item with this name already exists', 'DUPLICATE');
      throw err;
    }
  };

  scoped(app, 'GET', '/packaging-items', { client: false }, async (req) => {
    const f = parse(z.object({ retired }), req.query);
    return req.tx(async (q) => ({
      items: (
        await q.query(
          `SELECT k.*, ${FROM_ONBOARDING('k', 'packaging_items')}, (SELECT count(DISTINCT d.recipe_id)::int FROM direct_cost_items d JOIN recipes r ON r.id = d.recipe_id
                        WHERE d.packaging_item_id = k.id AND r.archived_at IS NULL) AS used_in_recipes
           FROM packaging_items k WHERE k.business_id = $1 AND (k.archived_at IS NOT NULL) = $2 ORDER BY lower(k.name)`, [req.businessId, f.retired])
      ).rows,
    }));
  });

  scoped(app, 'POST', '/packaging-items', { client: false }, async (req, reply) => {
    const b = parse(z.object(fields), req.body);
    const row = await req.tx((q) => unique(async () => {
      const k = (
        await q.query(
          `INSERT INTO packaging_items (business_id, name, purchase_unit, pack_count, units_per_pack, price, cost_per_unit, supplier, notes, created_by, category, usual_qty, usual_per)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
          [req.businessId, b.name, b.purchaseUnit, b.packCount, b.unitsPerPack, b.price, cost(b.price, b.packCount, b.unitsPerPack), b.supplier ?? null, b.notes ?? null, req.auditActor().actorId,
           b.category || null, b.usualQty ?? null, b.usualPer ?? null])
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'packaging_item.create', entity: 'packaging_items', entityId: k.id, after: k });
      return k;
    }));
    return reply.code(201).send(row);
  });

  route(app, 'PATCH', '/v1/packaging-items/:id', entity('packaging_items', false), async (req) => {
    const id = (req.params as { id: string }).id;
    const b = parse(z.object({ rowVersion, name: fields.name.optional(), purchaseUnit: z.string().trim().min(1).max(30).optional(), packCount: positive.optional(),
      unitsPerPack: positive.optional(), price: nonNegative.optional(), supplier: fields.supplier, notes: fields.notes,
      category: fields.category, usualQty: fields.usualQty, usualPer: fields.usualPer }), req.body);
    return req.tx((q) => unique(async () => {
      const cur = (await q.query('SELECT * FROM packaging_items WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw notFound('Packaging item');
      refuseRetired(cur);
      const costPerUnit = cost(b.price ?? cur.price, b.packCount ?? cur.pack_count, b.unitsPerPack ?? cur.units_per_pack);
      const { before, after } = await patchRow(q, 'packaging_items', id, b.rowVersion, {
        name: b.name, purchase_unit: b.purchaseUnit, pack_count: b.packCount, units_per_pack: b.unitsPerPack, price: b.price,
        cost_per_unit: costPerUnit, supplier: b.supplier, notes: b.notes, category: b.category === '' ? null : b.category, usual_qty: b.usualQty, usual_per: b.usualPer,
      }, ['name', 'purchase_unit', 'pack_count', 'units_per_pack', 'price', 'cost_per_unit', 'supplier', 'notes', 'category', 'usual_qty', 'usual_per']);
      const recalculated = [];
      let recipes: { id: string; name: string }[] = [];
      if (String(before.cost_per_unit) !== String(after.cost_per_unit)) {
        await q.query('UPDATE direct_cost_items SET unit_cost = round($2::numeric, 4) WHERE packaging_item_id = $1', [id, after.cost_per_unit]);
        recipes = (await q.query<{ id: string; name: string }>(
          `SELECT DISTINCT r.id, r.name FROM direct_cost_items d JOIN recipes r ON r.id = d.recipe_id
           WHERE d.packaging_item_id = $1 AND r.archived_at IS NULL ORDER BY r.name`, [id])).rows;
        for (const r of recipes) recalculated.push(...(await recalculate(q, req.businessId!, { entity: 'recipe', id: r.id })));
      }
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'packaging_item.update', entity: 'packaging_items', entityId: id, before,
        after: { ...after, recalculatedRecipes: recipes.map((r) => r.name) } });
      return { packagingItem: after, recipes, recalculated };
    }));
  });
}

/**
 * Retire, restore and merge (spec 2.1.10, 3.6.2). Nothing is deleted: a retired record keeps
 * its history and stays in every approved version and released report that names it, but it
 * leaves lists, new reports, analyses and counts until it is restored.
 */
function retireRoutes(app: FastifyInstance) {
  const KINDS = { ingredients: 'ingredient', recipes: 'recipe', expenses: 'expense', competitors: 'competitor', packaging_items: 'packaging item' } as const;
  const id = (req: FastifyRequest) => (req.params as { id: string }).id;
  const liveRecipesUsing = async (q: Queryable, ingredientId: string) =>
    (await q.query<{ name: string }>(
      `SELECT DISTINCT r.name FROM recipe_lines l JOIN recipes r ON r.id = l.recipe_id WHERE l.ingredient_id = $1 AND r.archived_at IS NULL ORDER BY 1`, [ingredientId])).rows.map((r) => r.name);

  for (const [table, kind] of Object.entries(KINDS) as [keyof typeof KINDS, string][]) {
    route(app, 'POST', `/v1/${table}/:id/retire`, entity(table, false), async (req) => {
      const { reason } = parse(z.object({ reason: z.string().max(500).optional() }), req.body);
      return req.tx(async (q) => {
        const row = (await q.query(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [id(req)])).rows[0];
        if (!row) throw notFound();
        if (row.archived_at) throw conflict(`This ${kind} is already retired`, 'INVALID_TRANSITION');
        if (table === 'ingredients') {
          const used = await liveRecipesUsing(q, row.id);
          if (used.length) throw new AppError(409, 'IN_USE', `${row.name} is used in ${used.length} recipe(s). Remove it from them, retire them, or merge it into another ingredient.`, { recipes: used.slice(0, 10).join(', ') });
        }
        if (table === 'packaging_items') {
          const used = (await q.query<{ name: string }>(
            `SELECT DISTINCT r.name FROM direct_cost_items d JOIN recipes r ON r.id = d.recipe_id WHERE d.packaging_item_id = $1 AND r.archived_at IS NULL ORDER BY 1`, [row.id])).rows.map((r) => r.name);
          if (used.length) throw new AppError(409, 'IN_USE', `${row.name} is used in ${used.length} recipe(s). Remove it from them or retire them first.`, { recipes: used.slice(0, 10).join(', ') });
        }
        const after = (await q.query(`UPDATE ${table} SET archived_at = now(), archived_by = $2 WHERE id = $1 RETURNING *`, [row.id, req.auditActor().actorId])).rows[0];
        if (table === 'expenses' && row.classification === 'overhead') await flagRatesFor(q, req.businessId!, [row.period], row.frequency);
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: `${kind}.retire`, entity: table, entityId: row.id, after: { name: row.name ?? row.description ?? row.competitor, reason: reason ?? null } });
        return after;
      });
    });

    route(app, 'POST', `/v1/${table}/:id/restore`, entity(table, false), async (req) =>
      req.tx(async (q) => {
        const row = (await q.query(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [id(req)])).rows[0];
        if (!row) throw notFound();
        if (!row.archived_at) throw conflict(`This ${kind} is not retired`, 'INVALID_TRANSITION');
        if (table === 'recipes') {
          const gone = (await q.query<{ name: string }>(
            `SELECT DISTINCT i.name FROM recipe_lines l JOIN ingredients i ON i.id = l.ingredient_id WHERE l.recipe_id = $1 AND i.archived_at IS NOT NULL ORDER BY 1`, [row.id])).rows.map((r) => r.name);
          if (gone.length) throw new AppError(409, 'IN_USE', `Restore these ingredients first: ${gone.join(', ')}`, { ingredients: gone.join(', ') });
        }
        const after = (await q.query(`UPDATE ${table} SET archived_at = NULL, archived_by = NULL${table === 'ingredients' ? ', merged_into_id = NULL' : ''} WHERE id = $1 RETURNING *`, [row.id])).rows[0];
        if (table === 'expenses' && row.classification === 'overhead') await flagRatesFor(q, req.businessId!, [row.period], row.frequency);
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: `${kind}.restore`, entity: table, entityId: row.id, after: { name: row.name ?? row.description ?? row.competitor } });
        return after;
      }),
    );
  }

  // U4: fold a duplicate into the record that is kept. Every recipe line moves to the kept
  // ingredient and the duplicate is retired, so "Rice" and "rice " end as one record.
  route(app, 'POST', '/v1/ingredients/:id/merge-into', entity('ingredients', false), async (req) => {
    const { targetId } = parse(z.object({ targetId: uuid }), req.body);
    if (targetId === id(req)) throw badRequest('Choose a different ingredient to merge into', { targetId: 'Same ingredient' });
    return req.tx(async (q) => {
      const rows = (await q.query('SELECT * FROM ingredients WHERE id = ANY($1::uuid[]) AND business_id = $2 ORDER BY id FOR UPDATE', [[id(req), targetId], req.businessId])).rows;
      const source = rows.find((r) => r.id === id(req));
      const target = rows.find((r) => r.id === targetId);
      if (!source || !target) throw notFound('Ingredient');
      refuseRetired(source);
      if (target.archived_at) throw conflict('The ingredient to keep is retired. Restore it first.', 'RETIRED');
      const lines = (await q.query<{ id: string; recipe_id: string; unit: string; recipe: string }>(
        `SELECT l.id, l.recipe_id, l.unit, r.name AS recipe FROM recipe_lines l JOIN recipes r ON r.id = l.recipe_id WHERE l.ingredient_id = $1`, [source.id])).rows;
      // Every moved line must still make sense against the kept ingredient's units.
      const unusable = lines.filter((l) => !canMeasure(target, l.unit));
      if (unusable.length) {
        throw new AppError(409, 'INCOMPATIBLE_UNITS', `${target.name} cannot be measured in the unit some recipes use for ${source.name}. Change those lines first.`,
          { recipes: [...new Set(unusable.map((l) => `${l.recipe} (${l.unit})`))].slice(0, 10).join(', ') });
      }
      await q.query('UPDATE recipe_lines SET ingredient_id = $2 WHERE ingredient_id = $1', [source.id, target.id]);
      await q.query('UPDATE ingredients SET archived_at = now(), archived_by = $2, merged_into_id = $3 WHERE id = $1', [source.id, req.auditActor().actorId, target.id]);
      const recalculated = [];
      for (const rid of [...new Set(lines.map((l) => l.recipe_id))]) recalculated.push(...(await recalculate(q, req.businessId!, { entity: 'recipe', id: rid })));
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'ingredient.merge', entity: 'ingredients', entityId: source.id, after: { from: source.name, into: target.name, intoId: target.id, linesMoved: lines.length } });
      return { kept: (await q.query('SELECT * FROM ingredients WHERE id = $1', [target.id])).rows[0], retiredId: source.id, linesMoved: lines.length, recalculated };
    });
  });
}

export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map((x) => parseInt(x, 10)) as [number, number];
  const [ty, tm] = to.split('-').map((x) => parseInt(x, 10)) as [number, number];
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
    if (out.length > 120) break;
  }
  return out;
}
