import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { D, breakEven, contribution, menuEngineering, type Dec } from '@egf/engine';
import type { AppDeps } from '../app';
import { route } from '../guard';
import type { Queryable } from '../db/types';
import { audit } from '../lib/audit';
import { parseCsv } from '../lib/csv';
import { patchRow } from '../lib/rows';
import { decimal, parse, period, rowVersion, uuid } from '../lib/validate';
import { badRequest } from '../errors';

const saleSchema = z.object({
  period,
  productName: z.string().min(1).max(200),
  productId: uuid.nullable().optional(),
  qtySold: decimal,
  revenue: decimal,
});

async function insertSale(q: Queryable, businessId: string, actor: string | null, s: z.infer<typeof saleSchema>) {
  // Match to a recipe by id (validated against this tenant) or by exact name.
  const match = (
    await q.query<{ id: string }>(
      s.productId
        ? 'SELECT id FROM recipes WHERE id = $1 AND business_id = $2'
        : 'SELECT id FROM recipes WHERE lower(name) = lower($1) AND business_id = $2 LIMIT 1',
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

type Line = { productId: string; name: string; qty: Dec; revenue: Dec; price: Dec; variableCost: Dec | null; reliable: boolean };

/** Sales for a period joined to each product's current variable (direct) cost per unit. */
async function salesLines(q: Queryable, businessId: string, p: string): Promise<{ lines: Line[]; unmatched: number }> {
  const rows = (
    await q.query(
      `SELECT s.product_id, r.name, sum(s.qty_sold)::text AS qty, sum(s.revenue)::text AS revenue,
              bool_and(s.reviewed) AS reviewed, r.direct_cost_per_unit, r.stale
       FROM sales_summaries s JOIN recipes r ON r.id = s.product_id
       WHERE s.business_id = $1 AND s.period = $2 AND s.matched
       GROUP BY s.product_id, r.name, r.direct_cost_per_unit, r.stale`,
      [businessId, p],
    )
  ).rows;
  const unmatched = (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM sales_summaries WHERE business_id = $1 AND period = $2 AND NOT matched`, [businessId, p])).rows[0]!.n;
  const lines = rows.map((r) => {
    const qty = new D(r.qty);
    const revenue = new D(r.revenue);
    return {
      productId: r.product_id,
      name: r.name,
      qty,
      revenue,
      price: qty.gt(0) ? revenue.div(qty) : new D(0), // average actual selling price
      variableCost: r.direct_cost_per_unit === null || r.stale ? null : new D(r.direct_cost_per_unit),
      reliable: r.reviewed && qty.gt(0) && r.direct_cost_per_unit !== null && !r.stale,
    };
  });
  return { lines, unmatched };
}

const m = (d: Dec | null | undefined) => (d === null || d === undefined ? null : d.toFixed(2));

export function analysisRoutes(app: FastifyInstance, _deps: AppDeps) {
  const STAFF_BIZ = { auth: 'staff', business: { param: 'id' } } as const;

  for (const [url, access] of [['/v1/businesses/:id/sales', STAFF_BIZ], ['/v1/me/sales', { auth: 'client' }]] as const) {
    route(app, 'POST', url, access, async (req, reply) => {
      const body = parse(saleSchema, req.body);
      const row = await req.tx(async (q) => {
        const s = await insertSale(q, req.businessId!, req.auditActor().actorId, body);
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'sales.create', entity: 'sales_summaries', entityId: s.id, after: s });
        return s;
      });
      return reply.code(201).send(row);
    });

    route(app, 'POST', `${url}/import`, access, async (req, reply) => {
      if (typeof req.body !== 'string') throw badRequest('Send the file as text/csv');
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
        let matched = 0;
        for (const s of parsed) if ((await insertSale(q, req.businessId!, req.auditActor().actorId, s!)).matched) matched++;
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'sales.import', entity: 'sales_summaries', after: { count: parsed.length, matched } });
        return { imported: parsed.length, matched, unmatched: parsed.length - matched };
      });
      return reply.code(201).send(result);
    });
  }

  const listSales = async (req: FastifyRequest) => {
    const f = parse(z.object({ period: period.optional() }), req.query);
    return req.tx(async (q) => ({
      items: (
        await q.query(
          `SELECT * FROM sales_summaries WHERE business_id = $1 AND ($2::text IS NULL OR period = $2) ORDER BY period DESC, product_name`,
          [req.businessId, f.period ?? null],
        )
      ).rows,
    }));
  };
  route(app, 'GET', '/v1/businesses/:id/sales', STAFF_BIZ, listSales);
  route(app, 'GET', '/v1/me/sales', { auth: 'client' }, listSales);

  // Staff review: confirm a match (or fix it) and mark the sales line reliable.
  route(app, 'PATCH', '/v1/sales/:id', { auth: 'staff', business: { param: 'id', entity: 'sales_summaries' } }, async (req) => {
    const id = (req.params as { id: string }).id;
    const b = parse(z.object({ rowVersion, productId: uuid.nullable().optional(), reviewed: z.boolean().optional() }), req.body);
    return req.tx(async (q) => {
      if (b.productId) {
        const ok = (await q.query('SELECT 1 FROM recipes WHERE id = $1 AND business_id = $2', [b.productId, req.businessId])).rows.length;
        if (!ok) throw badRequest('Product not found', { productId: 'Unknown product' });
      }
      const changes: Record<string, unknown> = { reviewed: b.reviewed };
      if (b.productId !== undefined) Object.assign(changes, { product_id: b.productId, matched: b.productId !== null });
      const { before, after } = await patchRow(q, 'sales_summaries', id, b.rowVersion, changes, ['product_id', 'matched', 'reviewed']);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'sales.review', entity: 'sales_summaries', entityId: id, before, after });
      return after;
    });
  });

  // ── Analyses (staff; clients see analyses through released reports) ──
  const periodQuery = (req: FastifyRequest) => parse(z.object({ period }), req.query).period;

  route(app, 'GET', '/v1/businesses/:id/analysis/contribution', STAFF_BIZ, async (req) => {
    const p = periodQuery(req);
    return req.tx(async (q) => {
      const { lines, unmatched } = await salesLines(q, req.businessId!, p);
      const items = lines.map((l) => {
        if (!l.variableCost) return { productId: l.productId, name: l.name, qtySold: l.qty.toString(), error: 'Product cost is not calculated' };
        const c = contribution(l.price, l.variableCost, l.qty); // §3.3.2
        if (!c.ok) return { productId: l.productId, name: l.name, qtySold: l.qty.toString(), error: c.errors[0]?.message };
        return {
          productId: l.productId, name: l.name, qtySold: l.qty.toString(), averagePrice: m(l.price), variableCost: m(l.variableCost),
          contributionPerUnit: m(c.value.perUnit), totalContribution: m(c.value.total), warnings: c.warnings?.map((w) => w.code) ?? [],
        };
      });
      return { period: p, items, unmatchedSalesLines: unmatched };
    });
  });

  async function businessBreakEven(q: Queryable, businessId: string, p: string) {
    const fixed = new D(
      (await q.query<{ t: string }>(`SELECT COALESCE(sum(amount), 0)::text AS t FROM expenses WHERE business_id = $1 AND period = $2 AND cost_behaviour = 'fixed'`, [businessId, p])).rows[0]!.t,
    );
    const { lines } = await salesLines(q, businessId, p);
    const usable = lines.filter((l) => l.variableCost && l.qty.gt(0));
    const qty = usable.reduce((a, l) => a.plus(l.qty), new D(0));
    if (qty.isZero()) return { period: p, fixedCosts: m(fixed), error: 'No costed sales in this period' };
    // Sales-mix weighted average price and variable cost per unit.
    const avgPrice = usable.reduce((a, l) => a.plus(l.revenue), new D(0)).div(qty);
    const avgVar = usable.reduce((a, l) => a.plus(l.variableCost!.times(l.qty)), new D(0)).div(qty);
    const r = breakEven(fixed, avgPrice, avgVar); // §3.4.4, §3.4.6
    if (!r.ok) return { period: p, fixedCosts: m(fixed), error: r.errors[0]?.message };
    return {
      period: p, fixedCosts: m(fixed), averagePrice: m(avgPrice), averageVariableCost: m(avgVar),
      contributionPerUnit: m(r.value.contributionPerUnit), breakEvenQuantity: r.value.quantity?.toString() ?? null,
      breakEvenRevenue: m(r.value.revenue), warnings: r.warnings?.map((w) => w.code) ?? [],
    };
  }

  route(app, 'GET', '/v1/businesses/:id/analysis/break-even', STAFF_BIZ, async (req) => {
    const p = periodQuery(req);
    return req.tx((q) => businessBreakEven(q, req.businessId!, p));
  });

  route(app, 'GET', '/v1/businesses/:id/analysis/menu-engineering', STAFF_BIZ, async (req) => {
    const p = periodQuery(req);
    return req.tx(async (q) => {
      const { lines } = await salesLines(q, req.businessId!, p);
      const r = menuEngineering( // §3.5.4: unreliable sales are skipped, not guessed
        lines.map((l) => ({
          id: l.productId,
          qtySold: l.qty,
          contributionPerUnit: l.variableCost ? l.price.minus(l.variableCost) : 0,
          salesReliable: l.reliable,
        })),
      );
      if (!r.ok) throw badRequest(r.errors.map((e) => e.message).join('; '));
      const name = (id: string) => lines.find((l) => l.productId === id)?.name;
      return {
        period: p,
        averageQty: r.value.averageQty?.toFixed(2) ?? null,
        averageContribution: m(r.value.averageContribution),
        items: r.value.items.map((i) => ({ ...i, name: name(i.id) })),
        skipped: r.value.skipped.map((id) => ({ id, name: name(id), reason: 'Sales not reviewed or product not costed' })),
      };
    });
  });

  route(app, 'GET', '/v1/businesses/:id/analysis/dashboard', STAFF_BIZ, async (req) => {
    const p = periodQuery(req);
    return req.tx(async (q) => {
      const pricing = (
        await q.query(
          `SELECT count(*)::int AS products,
                  count(*) FILTER (WHERE profitability_status = 'loss')::int AS loss_making,
                  count(*) FILTER (WHERE profitability_status = 'break_even')::int AS at_cost,
                  count(*) FILTER (WHERE stale)::int AS stale
           FROM pricing WHERE business_id = $1`,
          [req.businessId],
        )
      ).rows[0];
      const { lines, unmatched } = await salesLines(q, req.businessId!, p);
      const revenue = lines.reduce((a, l) => a.plus(l.revenue), new D(0));
      const contributionTotal = lines.reduce((a, l) => (l.variableCost ? a.plus(l.price.minus(l.variableCost).times(l.qty)) : a), new D(0));
      return {
        period: p,
        pricing,
        sales: { revenue: m(revenue), contribution: m(contributionTotal), products: lines.length, unmatchedSalesLines: unmatched },
        breakEven: await businessBreakEven(q, req.businessId!, p),
      };
    });
  });
}
