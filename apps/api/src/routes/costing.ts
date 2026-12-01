import { z } from 'zod';
import type { FastifyInstance, FastifyRequest, RouteHandlerMethod } from 'fastify';
import { ENGINE_VERSION, competitorStats, overheadRecoveryRate, scaleRecipe, unitDimension } from '@egf/engine';
import type { AppDeps } from '../app';
import { route, type Access } from '../guard';
import type { Queryable } from '../db/types';
import { audit } from '../lib/audit';
import { parseCsv } from '../lib/csv';
import { patchRow } from '../lib/rows';
import { decimal, isoDate, paging, parse, period, rowVersion, uuid } from '../lib/validate';
import { recalculate } from '../services/recalculate';
import { badRequest, conflict, forbidden, notFound } from '../errors';

// ── Shared ─────────────────────────────────────────────────────────────
const unit = z.string().min(1).max(20).refine((u) => unitDimension(u) !== null, 'Unknown unit');
const rate = decimal.refine((v) => Number(v) >= 0 && Number(v) < 1, 'Use a fraction between 0 and 1 (0.2 = 20%)');
const isClient = (req: FastifyRequest) => req.actor.kind === 'client';

/** Registers the staff route under /v1/businesses/:id and (optionally) the client twin under /v1/me. */
function scoped(app: FastifyInstance, method: 'GET' | 'POST' | 'PUT', path: string, opts: { client: boolean; roles?: Access['roles'] }, handler: RouteHandlerMethod) {
  route(app, method, `/v1/businesses/:id${path}`, { auth: 'staff', roles: opts.roles, business: { param: 'id' } }, handler);
  if (opts.client) route(app, method, `/v1/me${path}`, { auth: 'client' }, handler);
}

/** Entity route open to staff (assignment-checked) and clients (RLS-scoped to their own tenant). */
const entity = (table: string, client = true): Access => ({
  auth: client ? 'staff_or_client' : 'staff',
  business: { param: 'id', entity: table },
});

// ── Ingredients ────────────────────────────────────────────────────────
const ingredientFields = {
  name: z.string().min(1).max(200),
  category: z.string().max(100).nullable().optional(),
  purchaseQty: decimal.nullable().optional(),
  purchaseUnit: unit,
  packCount: decimal.default('1'),
  qtyPerPack: decimal,
  standardUnit: unit,
  price: decimal,
  usableQty: decimal.nullable().optional(),
  yieldPct: decimal.nullable().optional(),
  yieldMethod: z.enum(['measured', 'estimated']).nullable().optional(),
  densityGPerMl: decimal.nullable().optional(),
  costingMethod: z.enum(['latest', 'average']).optional(),
  priceDate: isoDate.nullable().optional(),
  supplier: z.string().max(200).nullable().optional(),
};
const ingredientCreate = z.object(ingredientFields);
const COLUMN: Record<string, string> = {
  name: 'name', category: 'category', purchaseQty: 'purchase_qty', purchaseUnit: 'purchase_unit', packCount: 'pack_count',
  qtyPerPack: 'qty_per_pack', standardUnit: 'standard_unit', price: 'price', usableQty: 'usable_qty', yieldPct: 'yield_pct',
  yieldMethod: 'yield_method', densityGPerMl: 'density_g_per_ml', costingMethod: 'costing_method', priceDate: 'price_date',
  supplier: 'supplier',
};
/** Fields a client may change on an ingredient (spec: permitted fields only). */
const CLIENT_INGREDIENT_FIELDS = ['price', 'price_date', 'supplier', 'pack_count', 'qty_per_pack', 'purchase_qty'];
const toColumns = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([k, v]) => COLUMN[k] && v !== undefined).map(([k, v]) => [COLUMN[k]!, v]));

async function insertIngredient(q: Queryable, businessId: string, actor: string | null, body: z.infer<typeof ingredientCreate>) {
  const cols = { ...toColumns(body), business_id: businessId, created_by: actor };
  const keys = Object.keys(cols);
  const row = (
    await q.query(`INSERT INTO ingredients (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, Object.values(cols))
  ).rows[0];
  await q.query('INSERT INTO ingredient_prices (business_id, ingredient_id, price, effective_from, created_by) VALUES ($1, $2, $3, COALESCE($4::date, current_date), $5)', [
    businessId, row.id, row.price, row.price_date, actor,
  ]);
  return row;
}

export function costingRoutes(app: FastifyInstance, _deps: AppDeps) {
  scoped(app, 'GET', '/ingredients', { client: true }, async (req) => {
    const { limit, offset } = parse(paging.extend({ limit: paging.shape.limit.default(200) }), req.query);
    return req.tx(async (q) => ({
      items: (await q.query('SELECT * FROM ingredients WHERE business_id = $1 ORDER BY lower(name) LIMIT $2 OFFSET $3', [req.businessId, limit, offset])).rows,
    }));
  });

  scoped(app, 'POST', '/ingredients', { client: true }, async (req, reply) => {
    const body = parse(ingredientCreate, req.body);
    const result = await req.tx(async (q) => {
      const row = await insertIngredient(q, req.businessId!, req.auditActor().actorId, body);
      const recalculated = await recalculate(q, req.businessId!, { entity: 'ingredient', id: row.id });
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'ingredient.create', entity: 'ingredients', entityId: row.id, after: row });
      return { ingredient: (await q.query('SELECT * FROM ingredients WHERE id = $1', [row.id])).rows[0], recalculated };
    });
    return reply.code(201).send(result);
  });

  route(app, 'PATCH', '/v1/ingredients/:id', entity('ingredients'), async (req) => {
    const id = (req.params as { id: string }).id;
    const body = parse(ingredientCreate.partial().extend({ rowVersion }), req.body);
    const changes = toColumns(body);
    if (isClient(req)) {
      const blocked = Object.keys(changes).filter((c) => !CLIENT_INGREDIENT_FIELDS.includes(c));
      if (blocked.length) throw forbidden(`You can't change these fields: ${blocked.join(', ')}`);
    }
    return req.tx(async (q) => {
      const { before, after } = await patchRow(q, 'ingredients', id, body.rowVersion, changes, Object.values(COLUMN));
      if (before.price !== after.price) {
        // Price history (spec 2.1.10).
        await q.query('INSERT INTO ingredient_prices (business_id, ingredient_id, price, effective_from, created_by) VALUES ($1, $2, $3, COALESCE($4::date, current_date), $5)', [
          req.businessId, id, after.price, after.price_date, req.auditActor().actorId,
        ]);
      }
      const recalculated = await recalculate(q, req.businessId!, { entity: 'ingredient', id });
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'ingredient.update', entity: 'ingredients', entityId: id, before, after });
      return { ingredient: (await q.query('SELECT * FROM ingredients WHERE id = $1', [id])).rows[0], recalculated };
    });
  });

  route(app, 'GET', '/v1/ingredients/:id/prices', entity('ingredients'), async (req) =>
    req.tx(async (q) => ({
      items: (await q.query('SELECT price, effective_from, created_at FROM ingredient_prices WHERE ingredient_id = $1 ORDER BY effective_from DESC, created_at DESC', [(req.params as { id: string }).id])).rows,
    })),
  );

  // CSV import: all rows valid, or nothing is written. (Excel: export the sheet as CSV.)
  scoped(app, 'POST', '/ingredients/import', { client: true }, async (req, reply) => {
    if (typeof req.body !== 'string') throw badRequest('Send the file as text/csv');
    const { rows } = parseCsv(req.body);
    if (rows.length === 0) throw badRequest('The file has no rows');
    if (rows.length > 2000) throw badRequest('Import at most 2,000 rows at a time');
    const errors: { row: number; fields: Record<string, string> }[] = [];
    const parsed = rows.map((r, i) => {
      const blank = (v?: string) => (v === undefined || v === '' ? undefined : v);
      const res = ingredientCreate.safeParse({
        name: r.name, category: blank(r.category), purchaseQty: blank(r.purchase_qty), purchaseUnit: r.purchase_unit,
        packCount: blank(r.pack_count), qtyPerPack: r.qty_per_pack, standardUnit: r.standard_unit, price: r.price,
        usableQty: blank(r.usable_qty), yieldPct: blank(r.yield_pct), yieldMethod: blank(r.yield_method),
        densityGPerMl: blank(r.density_g_per_ml), priceDate: blank(r.price_date), supplier: blank(r.supplier),
      });
      if (!res.success) errors.push({ row: i + 2, fields: Object.fromEntries(res.error.issues.map((x) => [x.path.join('.'), x.message])) });
      return res.success ? res.data : null;
    });
    if (errors.length) return reply.code(400).send({ code: 'IMPORT_INVALID', message: `${errors.length} row(s) have errors; nothing was imported`, rows: errors });
    const result = await req.tx(async (q) => {
      const recalculated = [];
      for (const body of parsed) {
        const row = await insertIngredient(q, req.businessId!, req.auditActor().actorId, body!);
        recalculated.push(...(await recalculate(q, req.businessId!, { entity: 'ingredient', id: row.id })));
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
           FROM ingredients WHERE business_id = $1 GROUP BY 1 HAVING count(*) > 1 ORDER BY 1`,
          [req.businessId],
        )
      ).rows,
    })),
  );

  // ── Recipes ──────────────────────────────────────────────────────────
  const lineSchema = z.object({ ingredientId: uuid, qty: decimal.refine((v) => Number(v) > 0, 'Must be above 0'), unit });
  const costItem = z.object({
    kind: z.enum(['packaging', 'labour', 'other']),
    description: z.string().min(1).max(200),
    qty: decimal.default('1'),
    unitCost: decimal,
  });
  const recipeFields = {
    name: z.string().min(1).max(200),
    category: z.string().max(100).nullable().optional(),
    batchSize: decimal.nullable().optional(),
    expectedOutput: decimal.refine((v) => Number(v) > 0, 'Must be above 0'),
    expectedSaleableOutput: decimal.refine((v) => Number(v) > 0, 'Must be above 0'),
    outputUnit: z.string().max(30).optional(),
    portionSize: z.string().max(100).nullable().optional(),
    lines: z.array(lineSchema).max(200),
    directCosts: z.array(costItem).max(100).default([]),
  };
  const recipeCreate = z.object(recipeFields).refine((r) => Number(r.expectedSaleableOutput) <= Number(r.expectedOutput), {
    message: 'Saleable output cannot exceed produced output', path: ['expectedSaleableOutput'],
  });
  const R_COLUMN: Record<string, string> = {
    name: 'name', category: 'category', batchSize: 'batch_size', expectedOutput: 'expected_output',
    expectedSaleableOutput: 'expected_saleable_output', outputUnit: 'output_unit', portionSize: 'portion_size',
  };

  async function writeLines(q: Queryable, recipeId: string, lines: z.infer<typeof lineSchema>[], items: z.infer<typeof costItem>[], actor: string | null, businessId: string) {
    const ids = [...new Set(lines.map((l) => l.ingredientId))];
    // Foreign keys bypass RLS, so check explicitly that every ingredient is this tenant's.
    const found = (await q.query('SELECT id FROM ingredients WHERE id = ANY($1::uuid[]) AND business_id = $2', [ids, businessId])).rows.length;
    if (found !== ids.length) throw badRequest('One or more ingredients were not found', { lines: 'Unknown ingredient' });
    await q.query('DELETE FROM recipe_lines WHERE recipe_id = $1', [recipeId]);
    await q.query('DELETE FROM direct_cost_items WHERE recipe_id = $1', [recipeId]);
    for (const l of lines) {
      await q.query('INSERT INTO recipe_lines (business_id, recipe_id, ingredient_id, qty, unit, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [businessId, recipeId, l.ingredientId, l.qty, l.unit, actor]);
    }
    for (const i of items) {
      await q.query('INSERT INTO direct_cost_items (business_id, recipe_id, kind, description, qty, unit_cost, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [businessId, recipeId, i.kind, i.description, i.qty, i.unitCost, actor]);
    }
  }

  async function loadRecipe(q: Queryable, id: string) {
    const recipe = (await q.query('SELECT * FROM recipes WHERE id = $1', [id])).rows[0];
    if (!recipe) throw notFound('Recipe');
    const lines = (await q.query(`SELECT l.*, i.name AS ingredient_name FROM recipe_lines l JOIN ingredients i ON i.id = l.ingredient_id WHERE l.recipe_id = $1 ORDER BY i.name`, [id])).rows;
    const directCosts = (await q.query('SELECT * FROM direct_cost_items WHERE recipe_id = $1 ORDER BY kind, description', [id])).rows;
    const pricing = (await q.query('SELECT * FROM pricing WHERE recipe_id = $1', [id])).rows[0] ?? null;
    return { ...recipe, lines, directCosts, pricing };
  }

  scoped(app, 'GET', '/recipes', { client: true }, async (req) =>
    req.tx(async (q) => ({
      // Pricing joined in so list screens don't need one request per recipe.
      items: (
        await q.query(
          `SELECT r.*, CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object(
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
             'current_status', p.current_status) END AS pricing
           FROM recipes r LEFT JOIN pricing p ON p.recipe_id = r.id
           WHERE r.business_id = $1 ORDER BY lower(r.name)`,
          [req.businessId],
        )
      ).rows,
    })),
  );

  // Clients edit recipes but do not create them (matrix: "own, edit only").
  scoped(app, 'POST', '/recipes', { client: false }, async (req, reply) => {
    const body = parse(recipeCreate, req.body);
    const result = await req.tx(async (q) => {
      const cols = { ...toRecipeColumns(body), business_id: req.businessId, created_by: req.auditActor().actorId };
      const keys = Object.keys(cols);
      const r = (await q.query(`INSERT INTO recipes (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(cols))).rows[0];
      await writeLines(q, r.id, body.lines, body.directCosts, req.auditActor().actorId, req.businessId!);
      const recalculated = await recalculate(q, req.businessId!, { entity: 'recipe', id: r.id });
      const recipe = await loadRecipe(q, r.id);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'recipe.create', entity: 'recipes', entityId: r.id, after: recipe });
      return { recipe, recalculated };
    });
    return reply.code(201).send(result);
  });
  const toRecipeColumns = (o: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(o).filter(([k, v]) => R_COLUMN[k] && v !== undefined).map(([k, v]) => [R_COLUMN[k]!, v]));

  route(app, 'GET', '/v1/recipes/:id', entity('recipes'), async (req) => req.tx((q) => loadRecipe(q, (req.params as { id: string }).id)));

  route(app, 'PATCH', '/v1/recipes/:id', entity('recipes'), async (req) => {
    const id = (req.params as { id: string }).id;
    const body = parse(z.object(recipeFields).partial().extend({ rowVersion }), req.body);
    return req.tx(async (q) => {
      const { before, after } = await patchRow(q, 'recipes', id, body.rowVersion, toRecipeColumns(body), Object.values(R_COLUMN));
      if (Number(after.expected_saleable_output) > Number(after.expected_output)) {
        throw badRequest('Saleable output cannot exceed produced output', { expectedSaleableOutput: 'Too high' });
      }
      if (body.lines || body.directCosts) {
        const current = await loadRecipe(q, id);
        await writeLines(
          q, id,
          body.lines ?? current.lines.map((l: any) => ({ ingredientId: l.ingredient_id, qty: l.qty, unit: l.unit })),
          body.directCosts ?? current.directCosts.map((d: any) => ({ kind: d.kind, description: d.description, qty: d.qty, unitCost: d.unit_cost })),
          req.auditActor().actorId, req.businessId!,
        );
      }
      // Editing an approved recipe starts a new draft version; the approved one stays in `versions`.
      if (after.status === 'approved') {
        await q.query(`UPDATE recipes SET status = 'draft', version_no = version_no + 1 WHERE id = $1`, [id]);
      }
      const recalculated = await recalculate(q, req.businessId!, { entity: 'recipe', id });
      const recipe = await loadRecipe(q, id);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'recipe.update', entity: 'recipes', entityId: id, before, after: recipe });
      return { recipe, recalculated };
    });
  });

  // Preview only: scaling never changes the saved recipe.
  route(app, 'POST', '/v1/recipes/:id/scale', { ...entity('recipes'), clientGate: 'read' }, async (req) => {
    const id = (req.params as { id: string }).id;
    const { newOutput } = parse(z.object({ newOutput: decimal.refine((v) => Number(v) > 0, 'Must be above 0') }), req.body);
    return req.tx(async (q) => {
      const r = await loadRecipe(q, id);
      const res = scaleRecipe(r.lines.map((l: any) => ({ id: l.id, qty: l.qty })), r.expected_output, newOutput);
      if (!res.ok) throw badRequest(res.errors.map((e) => e.message).join('; '));
      return {
        factor: res.value.factor.toString(),
        originalOutput: r.expected_output,
        newOutput,
        lines: res.value.lines.map((l) => {
          const orig = r.lines.find((x: any) => x.id === l.id);
          return { ingredientId: orig.ingredient_id, ingredient: orig.ingredient_name, unit: orig.unit, qty: l.qty.toFixed(6), lineCost: orig.line_cost === null ? null : res.value.factor.times(orig.line_cost).toFixed(4) };
        }),
      };
    });
  });

  route(app, 'POST', '/v1/recipes/:id/approve', entity('recipes', false), async (req) => {
    const id = (req.params as { id: string }).id;
    return req.tx(async (q) => {
      const r = await loadRecipe(q, id);
      if (r.stale || r.calc_errors) throw conflict('Resolve calculation errors before approving this costing', 'NOT_CALCULATED');
      if (r.status === 'approved') throw conflict('This version is already approved', 'INVALID_TRANSITION');
      const v = (
        await q.query(
          `INSERT INTO versions (business_id, entity, entity_id, version_no, snapshot, engine_version, approved_by)
           VALUES ($1, 'recipes', $2, $3, $4, $5, $6) RETURNING id, version_no, approved_at`,
          [req.businessId, id, r.version_no, JSON.stringify(r), ENGINE_VERSION, req.auditActor().actorId],
        )
      ).rows[0];
      await q.query(`UPDATE recipes SET status = 'approved' WHERE id = $1`, [id]);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'recipe.approve', entity: 'recipes', entityId: id, after: { versionId: v.id, version_no: v.version_no } });
      return { version: v };
    });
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
  const expenseSchema = z.object({
    description: z.string().min(1).max(200),
    category: z.string().max(100).nullable().optional(),
    amount: decimal,
    period,
    classification: z.enum(['overhead', 'direct']),
    costBehaviour: z.enum(['fixed', 'variable', 'unclassified']).default('unclassified'),
  });

  scoped(app, 'GET', '/expenses', { client: false }, async (req) =>
    req.tx(async (q) => ({ items: (await q.query('SELECT * FROM expenses WHERE business_id = $1 ORDER BY period DESC, description', [req.businessId])).rows })),
  );

  scoped(app, 'POST', '/expenses', { client: false }, async (req, reply) => {
    const b = parse(expenseSchema, req.body);
    const row = await req.tx(async (q) => {
      const e = (
        await q.query(
          `INSERT INTO expenses (business_id, description, category, amount, period, classification, cost_behaviour, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
          [req.businessId, b.description, b.category ?? null, b.amount, b.period, b.classification, b.costBehaviour, req.auditActor().actorId],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'expense.create', entity: 'expenses', entityId: e.id, after: e });
      return e;
    });
    return reply.code(201).send(row);
  });

  route(app, 'PATCH', '/v1/expenses/:id', entity('expenses', false), async (req) => {
    const id = (req.params as { id: string }).id;
    const b = parse(expenseSchema.partial().extend({ rowVersion }), req.body);
    return req.tx(async (q) => {
      const { before, after } = await patchRow(q, 'expenses', id, b.rowVersion,
        { description: b.description, category: b.category, amount: b.amount, period: b.period, classification: b.classification, cost_behaviour: b.costBehaviour },
        ['description', 'category', 'amount', 'period', 'classification', 'cost_behaviour']);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'expense.update', entity: 'expenses', entityId: id, before, after });
      return after;
    });
  });

  scoped(app, 'GET', '/revenue', { client: false }, async (req) =>
    req.tx(async (q) => ({ items: (await q.query('SELECT * FROM revenue_periods WHERE business_id = $1 ORDER BY period', [req.businessId])).rows })),
  );

  route(app, 'PUT', '/v1/businesses/:id/revenue/:period', { auth: 'staff', business: { param: 'id' } }, async (req) => {
    const p = parse(z.object({ period }), { period: (req.params as { period: string }).period }).period;
    const { revenue } = parse(z.object({ revenue: decimal }), req.body);
    return req.tx(async (q) => {
      const row = (
        await q.query(
          `INSERT INTO revenue_periods (business_id, period, revenue, created_by) VALUES ($1, $2, $3, $4)
           ON CONFLICT (business_id, period) DO UPDATE SET revenue = EXCLUDED.revenue RETURNING *`,
          [req.businessId, p, revenue, req.auditActor().actorId],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'revenue.set', entity: 'revenue_periods', entityId: row.id, after: row });
      return row;
    });
  });

  scoped(app, 'GET', '/overhead-rates', { client: false }, async (req) =>
    req.tx(async (q) => ({ items: (await q.query('SELECT * FROM overhead_rates WHERE business_id = $1 ORDER BY created_at DESC', [req.businessId])).rows })),
  );

  scoped(app, 'POST', '/overhead-rate/calculate', { client: false }, async (req, reply) => {
    const b = parse(z.object({ fromPeriod: period, toPeriod: period, method: z.enum(['historical', 'projected']).default('historical') }), req.body);
    if (b.toPeriod < b.fromPeriod) throw badRequest('toPeriod must not be before fromPeriod', { toPeriod: 'Before fromPeriod' });
    const result = await req.tx(async (q) => {
      const months = (
        await q.query<{ period: string; overhead: string; revenue: string | null }>(
          `SELECT r.period, r.revenue,
                  COALESCE((SELECT sum(amount) FROM expenses e WHERE e.business_id = r.business_id AND e.period = r.period AND e.classification = 'overhead'), 0)::text AS overhead
           FROM revenue_periods r WHERE r.business_id = $1 AND r.period BETWEEN $2 AND $3 ORDER BY r.period`,
          [req.businessId, b.fromPeriod, b.toPeriod],
        )
      ).rows;
      const expected = monthsBetween(b.fromPeriod, b.toPeriod);
      const missing = expected.filter((m) => !months.some((x) => x.period === m));
      if (missing.length) throw badRequest(`Revenue is missing for ${missing.join(', ')}`, { revenue: 'Missing months' });
      // Sum of overhead ÷ sum of revenue. Never the average of monthly percentages (§2.4.4).
      const r = overheadRecoveryRate(months.map((m) => ({ overhead: m.overhead, revenue: m.revenue! })));
      if (!r.ok) throw badRequest(r.errors.map((e) => e.message).join('; '));
      const row = (
        await q.query(
          `INSERT INTO overhead_rates (business_id, method, assessment_period, total_overhead, total_revenue, rate, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
          [req.businessId, b.method, `${b.fromPeriod}..${b.toPeriod}`, r.value.totalOverhead.toFixed(4), r.value.totalRevenue.toFixed(4), r.value.rate.toFixed(6), req.auditActor().actorId],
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
      const row = (
        await q.query(
          `UPDATE overhead_rates SET approved = true, approved_by = $3, approved_at = now()
           WHERE id = $1 AND business_id = $2 AND NOT approved RETURNING *`,
          [overheadRateId, req.businessId, req.auditActor().actorId],
        )
      ).rows[0];
      if (!row) throw notFound('Unapproved overhead rate');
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

  route(app, 'PUT', '/v1/recipes/:id/pricing', entity('recipes'), async (req) => {
    const recipeId = (req.params as { id: string }).id;
    const b = parse(
      z.object({
        rowVersion: rowVersion.optional(),
        targetMargin: rate.optional(),
        roundingStep: decimal.nullable().optional(),
        roundingMode: z.enum(['up', 'nearest', 'down']).optional(),
        currentPrice: decimal.nullable().optional(),
        proposedPrice: decimal.nullable().optional(),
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
      const recipe = (await q.query('SELECT id FROM recipes WHERE id = $1', [recipeId])).rows[0];
      if (!recipe) throw notFound('Recipe');
      const existing = (await q.query('SELECT id, row_version FROM pricing WHERE recipe_id = $1', [recipeId])).rows[0];
      let before = null;
      if (existing) {
        if (b.rowVersion === undefined) throw badRequest('rowVersion is required when updating pricing', { rowVersion: 'Required' });
        ({ before } = await patchRow(q, 'pricing', existing.id, b.rowVersion, changes, Object.keys(changes)));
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
    price: decimal,
    portionSize: z.string().max(100).nullable().optional(),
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

  route(app, 'GET', '/v1/recipes/:id/competitors', entity('recipes', false), async (req) =>
    req.tx(async (q) => {
      const items = (await q.query('SELECT * FROM competitors WHERE recipe_id = $1 ORDER BY observed_on DESC NULLS LAST', [(req.params as { id: string }).id])).rows;
      return { items, stats: statsFor(items) };
    }),
  );

  route(app, 'POST', '/v1/recipes/:id/competitors', entity('recipes', false), async (req, reply) => {
    const recipeId = (req.params as { id: string }).id;
    const b = parse(competitorSchema.refine((c) => c.includeInAverage || !!c.exclusionReason, { message: 'Give a reason for excluding this record', path: ['exclusionReason'] }), req.body);
    const row = await req.tx(async (q) => {
      const c = (
        await q.query(
          `INSERT INTO competitors (business_id, recipe_id, product, competitor, price, portion_size, comparable, source, observed_on, include_in_average, exclusion_reason, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
          [req.businessId, recipeId, b.product, b.competitor, b.price, b.portionSize ?? null, b.comparable, b.source ?? null, b.observedOn ?? null, b.includeInAverage, b.exclusionReason ?? null, req.auditActor().actorId],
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
      const { before, after } = await patchRow(q, 'competitors', id, b.rowVersion, {
        product: b.product, competitor: b.competitor, price: b.price, portion_size: b.portionSize, comparable: b.comparable,
        source: b.source, observed_on: b.observedOn, include_in_average: b.includeInAverage, exclusion_reason: b.exclusionReason,
      }, ['product', 'competitor', 'price', 'portion_size', 'comparable', 'source', 'observed_on', 'include_in_average', 'exclusion_reason']);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'competitor.update', entity: 'competitors', entityId: id, before, after });
      return after;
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
