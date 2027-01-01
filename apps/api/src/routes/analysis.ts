import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppDeps } from '../app';
import { route } from '../guard';
import type { Queryable } from '../db/types';
import { audit } from '../lib/audit';
import { parseCsv } from '../lib/csv';
import { patchRow } from '../lib/rows';
import { nonNegative, parse, period, positive, rowVersion, uuid } from '../lib/validate';
import { AppError, badRequest, conflict, notFound } from '../errors';
import { breakEvenFor, contributionFor, dashboardFor, menuEngineeringFor, salesPerformanceFor } from '../services/analysis';

const saleSchema = z.object({
  period,
  productName: z.string().min(1).max(200),
  productId: uuid.nullable().optional(),
  qtySold: nonNegative,
  revenue: nonNegative,
});
type Sale = z.infer<typeof saleSchema>;

/** What to do when a sales line already exists for the same product and month. */
const onDuplicate = z.enum(['reject', 'replace', 'skip']).default('reject');
const sameLine = `business_id = $1 AND period = $2 AND lower(product_name) = lower($3) AND voided_at IS NULL`;

export async function insertSale(q: Queryable, businessId: string, actor: string | null, s: Sale) {
  // Match to a recipe by id (validated against this tenant) or by exact name.
  const match = (
    await q.query<{ id: string }>(
      s.productId
        ? 'SELECT id FROM recipes WHERE id = $1 AND business_id = $2 AND archived_at IS NULL'
        : 'SELECT id FROM recipes WHERE lower(name) = lower($1) AND business_id = $2 AND archived_at IS NULL LIMIT 1',
      [s.productId ?? s.productName, businessId],
    )
  ).rows[0];
  if (s.productId && !match) throw badRequest('Product not found', { productId: 'Unknown product' });
  return (
    await q.query(
      `INSERT INTO sales_summaries (business_id, product_id, product_name, period, qty_sold, revenue, matched, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [businessId, match?.id ?? null, s.productName, s.period, s.qtySold, s.revenue, !!match, actor],
    )
  ).rows[0];
}

/**
 * Adds sales lines without double counting. A line for the same product and month is
 * refused, skipped or replaced; a replaced line is voided, never erased (spec 3.8).
 */
async function addSales(q: Queryable, businessId: string, actor: string | null, sales: Sale[], mode: z.infer<typeof onDuplicate>) {
  const duplicates: { period: string; product: string }[] = [];
  const seen = new Set<string>();
  for (const s of sales) {
    const key = `${s.period}|${s.productName.toLowerCase()}`;
    const exists = seen.has(key) || (await q.query(`SELECT 1 FROM sales_summaries WHERE ${sameLine}`, [businessId, s.period, s.productName])).rows.length > 0;
    seen.add(key);
    if (exists) duplicates.push({ period: s.period, product: s.productName });
  }
  if (duplicates.length && mode === 'reject') {
    throw new AppError(409, 'DUPLICATE_SALES', `Sales are already recorded for ${duplicates.length} product-month(s). Replace them or skip them.`, {
      duplicates: duplicates.slice(0, 10).map((d) => `${d.product} (${d.period})`).join(', '),
    });
  }
  const isDup = (s: Sale) => duplicates.some((d) => d.period === s.period && d.product.toLowerCase() === s.productName.toLowerCase());
  const rows = [];
  let replaced = 0;
  let skipped = 0;
  const written = new Set<string>();
  for (const s of sales) {
    const key = `${s.period}|${s.productName.toLowerCase()}`;
    if (isDup(s)) {
      if (mode === 'skip' || written.has(key)) { skipped++; continue; }
      replaced += (await q.query(`UPDATE sales_summaries SET voided_at = now(), voided_by = $4 WHERE ${sameLine}`, [businessId, s.period, s.productName, actor])).rowCount;
    }
    written.add(key);
    rows.push(await insertSale(q, businessId, actor, s));
  }
  return { rows, replaced, skipped };
}

export function analysisRoutes(app: FastifyInstance, _deps: AppDeps) {
  const STAFF_BIZ = { auth: 'staff', business: { param: 'id' } } as const;
  const SALE = { auth: 'staff', right: 'costing.edit', business: { param: 'id', entity: 'sales_summaries' } } as const;
  const STAFF_EDIT = { ...STAFF_BIZ, right: 'costing.edit' } as const;
  const dupMode = (req: FastifyRequest) => parse(z.object({ onDuplicate }), req.query).onDuplicate;

  for (const [url, access] of [['/v1/businesses/:id/sales', STAFF_EDIT], ['/v1/me/sales', { auth: 'client', clientRight: 'client.sales' }]] as const) {
    route(app, 'POST', url, access, async (req, reply) => {
      const body = parse(saleSchema, req.body);
      const mode = dupMode(req);
      const row = await req.tx(async (q) => {
        const r = await addSales(q, req.businessId!, req.auditActor().actorId, [body], mode);
        const s = r.rows[0];
        if (!s) throw conflict('Sales are already recorded for this product and month', 'DUPLICATE_SALES');
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'sales.create', entity: 'sales_summaries', entityId: s.id, after: { ...s, replaced: r.replaced } });
        return s;
      });
      return reply.code(201).send(row);
    });

    route(app, 'POST', `${url}/import`, access, async (req, reply) => {
      if (typeof req.body !== 'string') throw badRequest('Send the file as text/csv');
      const mode = dupMode(req);
      const { rows } = parseCsv(req.body);
      if (rows.length === 0 || rows.length > 5000) throw badRequest('Import between 1 and 5,000 rows');
      const errors: { row: number; fields: Record<string, string> }[] = [];
      const parsed = rows.map((r, i) => {
        const res = saleSchema.safeParse({ period: r.period, productName: r.product, qtySold: r.qty_sold, revenue: r.revenue });
        if (!res.success) errors.push({ row: i + 2, fields: Object.fromEntries(res.error.issues.map((x) => [x.path.join('.'), x.message])) });
        return res.success ? res.data : null;
      });
      if (errors.length) return reply.code(400).send({ code: 'IMPORT_INVALID', message: `${errors.length} row(s) have errors; nothing was imported`, rows: errors });
      const result = await req.tx(async (q) => {
        const r = await addSales(q, req.businessId!, req.auditActor().actorId, parsed as Sale[], mode);
        const matched = r.rows.filter((s) => s.matched).length;
        const summary = { imported: r.rows.length, matched, unmatched: r.rows.length - matched, replaced: r.replaced, skipped: r.skipped };
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'sales.import', entity: 'sales_summaries', after: summary });
        return summary;
      });
      return reply.code(201).send(result);
    });
  }

  const listSales = async (req: FastifyRequest) => {
    const f = parse(z.object({ period: period.optional() }), req.query);
    return req.tx(async (q) => ({
      items: (
        await q.query(
          `SELECT s.*, EXISTS (SELECT 1 FROM onboarding_sync os WHERE os.target_table = 'sales_summaries' AND os.target_id = s.id AND os.removed_at IS NULL AND os.applied) AS from_onboarding
             FROM sales_summaries s WHERE s.business_id = $1 AND s.voided_at IS NULL AND ($2::text IS NULL OR s.period = $2)
           ORDER BY s.period DESC, s.product_name`,
          [req.businessId, f.period ?? null],
        )
      ).rows,
    }));
  };
  route(app, 'GET', '/v1/businesses/:id/sales', STAFF_BIZ, listSales);
  route(app, 'GET', '/v1/me/sales', { auth: 'client' }, listSales);

  // Staff: correct a line, confirm or fix its product match, and mark it reviewed.
  // The audit entry keeps the figures as they were before the correction.
  route(app, 'PATCH', '/v1/sales/:id', SALE, async (req) => {
    const id = (req.params as { id: string }).id;
    const b = parse(z.object({ rowVersion, productId: uuid.nullable().optional(), reviewed: z.boolean().optional(), qtySold: nonNegative.optional(), revenue: nonNegative.optional() }), req.body);
    return req.tx(async (q) => {
      if (b.productId) {
        const ok = (await q.query('SELECT 1 FROM recipes WHERE id = $1 AND business_id = $2 AND archived_at IS NULL', [b.productId, req.businessId])).rows.length;
        if (!ok) throw badRequest('Product not found', { productId: 'Unknown product' });
      }
      const live = (await q.query('SELECT voided_at FROM sales_summaries WHERE id = $1', [id])).rows[0];
      if (!live) throw notFound('Sales line');
      if (live.voided_at) throw conflict('This sales line has been removed', 'VOIDED');
      const changes: Record<string, unknown> = { reviewed: b.reviewed, qty_sold: b.qtySold, revenue: b.revenue };
      if (b.productId !== undefined) Object.assign(changes, { product_id: b.productId, matched: b.productId !== null });
      // Changed figures need a fresh review unless the same request confirms them.
      if ((b.qtySold !== undefined || b.revenue !== undefined) && b.reviewed === undefined) changes.reviewed = false;
      const { before, after } = await patchRow(q, 'sales_summaries', id, b.rowVersion, changes, ['product_id', 'matched', 'reviewed', 'qty_sold', 'revenue']);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'sales.review', entity: 'sales_summaries', entityId: id, before, after });
      return after;
    });
  });

  // Remove a line entered by mistake. The row stays in the table, marked as voided.
  route(app, 'POST', '/v1/sales/:id/void', SALE, async (req) => {
    const id = (req.params as { id: string }).id;
    return req.tx(async (q) => {
      const row = (await q.query('UPDATE sales_summaries SET voided_at = now(), voided_by = $2 WHERE id = $1 AND voided_at IS NULL RETURNING *', [id, req.auditActor().actorId])).rows[0];
      if (!row) throw notFound('Sales line');
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'sales.void', entity: 'sales_summaries', entityId: id, before: row });
      return row;
    });
  });

  // ── Analyses (staff; clients see analyses through released reports) ──
  const filterQuery = (req: FastifyRequest) => parse(z.object({ period, category: z.string().max(100).optional(), productId: uuid.optional() }), req.query);

  route(app, 'GET', '/v1/businesses/:id/analysis/sales-performance', STAFF_BIZ, async (req) => {
    // `toPeriod` makes it a from-to range of months (fix list L15).
    const f = { ...filterQuery(req), ...parse(z.object({ toPeriod: period.optional() }), req.query) };
    if (f.toPeriod && f.toPeriod < f.period) throw badRequest('The last month must be the same as or after the first', { toPeriod: 'Before the first month' });
    return req.tx((q) => salesPerformanceFor(q, req.businessId!, f.period, f));
  });

  route(app, 'GET', '/v1/businesses/:id/analysis/contribution', STAFF_BIZ, async (req) => {
    const f = filterQuery(req);
    return req.tx((q) => contributionFor(q, req.businessId!, f.period, f));
  });

  // With productId: that product. Without: the whole business at its sales mix.
  // price, variableCost and fixedCosts replace the recorded figures for a what-if (spec 3.4.5).
  route(app, 'GET', '/v1/businesses/:id/analysis/break-even', STAFF_BIZ, async (req) => {
    const f = parse(z.object({ period, productId: uuid.optional(), price: positive.optional(), variableCost: nonNegative.optional(), fixedCosts: nonNegative.optional() }), req.query);
    return req.tx((q) => breakEvenFor(q, req.businessId!, f.period, f));
  });

  route(app, 'GET', '/v1/businesses/:id/analysis/menu-engineering', STAFF_BIZ, async (req) => {
    const f = filterQuery(req);
    return req.tx(async (q) => {
      const r = await menuEngineeringFor(q, req.businessId!, f.period, f);
      if ('error' in r && r.error) throw badRequest(r.error);
      return r;
    });
  });

  // Consultant observation or recommendation for one product in one month (spec 3.5.5).
  route(app, 'PUT', '/v1/businesses/:id/analysis/menu-engineering/observations/:productId', STAFF_EDIT, async (req) => {
    const { productId } = parse(z.object({ productId: uuid }), { productId: (req.params as { productId: string }).productId });
    const b = parse(z.object({ period, observation: z.string().max(2000) }), req.body);
    return req.tx(async (q) => {
      const ok = (await q.query('SELECT 1 FROM recipes WHERE id = $1 AND business_id = $2', [productId, req.businessId])).rows.length;
      if (!ok) throw notFound('Product');
      const row = (
        await q.query(
          `INSERT INTO menu_observations (business_id, product_id, period, observation, created_by) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (business_id, product_id, period) DO UPDATE SET observation = EXCLUDED.observation RETURNING *`,
          [req.businessId, productId, b.period, b.observation.trim(), req.auditActor().actorId],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'menu_observation.set', entity: 'menu_observations', entityId: row.id, after: row });
      return row;
    });
  });

  route(app, 'GET', '/v1/businesses/:id/analysis/dashboard', STAFF_BIZ, async (req) => {
    const f = filterQuery(req);
    return req.tx((q) => dashboardFor(q, req.businessId!, f.period, f));
  });
}
