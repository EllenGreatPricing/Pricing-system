import type { Database, Queryable } from '../db/types';
import { withContext, type DbContext } from '../db/context';
import type { Storage } from '../lib/storage';

/**
 * Minimal in-process job queue. Bulk work and exports go through it; ordinary
 * recalculation does not (it runs synchronously). Swap for a durable queue
 * (pg-boss, BullMQ, a managed queue) before production traffic.
 */
export class JobQueue {
  private running = new Set<Promise<void>>();
  constructor(private onError: (err: unknown) => void = () => {}) {}

  enqueue(fn: () => Promise<void>) {
    const p: Promise<void> = Promise.resolve()
      .then(fn)
      .catch(this.onError)
      .finally(() => this.running.delete(p));
    this.running.add(p);
  }

  async drain() {
    while (this.running.size) await Promise.all([...this.running]);
  }
}

const TABLES = [
  'licences', 'submissions', 'documents', 'ingredients', 'ingredient_prices', 'recipes', 'recipe_lines',
  'direct_cost_items', 'expenses', 'revenue_periods', 'overhead_rates', 'pricing', 'competitors',
  'sales_summaries', 'analyses', 'reports',
] as const;

/** Never leaves the building in a client export. */
const CLIENT_HIDDEN_COLUMNS = new Set(['internal_notes', 'storage_key', 'created_by', 'uploaded_by']);

async function collect(q: Queryable, businessId: string, audience: 'staff' | 'client') {
  const strip = (rows: Record<string, unknown>[]) =>
    audience === 'client'
      ? rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !CLIENT_HIDDEN_COLUMNS.has(k))))
      : rows;
  const data: Record<string, unknown> = {};
  data.business = strip((await q.query('SELECT * FROM businesses WHERE id = $1', [businessId])).rows)[0];
  for (const t of TABLES) {
    // RLS already limits rows to this tenant (and a client to released reports).
    data[t] = strip((await q.query(`SELECT * FROM ${t} WHERE business_id = $1`, [businessId])).rows);
  }
  data.versions = strip(
    (
      audience === 'client'
        ? await q.query(`SELECT v.* FROM versions v JOIN reports r ON r.snapshot_version_id = v.id WHERE r.status = 'released'`)
        : await q.query(`SELECT * FROM versions WHERE business_id = $1`, [businessId])
    ).rows,
  );
  return { exportedAt: new Date().toISOString(), audience, data };
}

export function runExport(db: Database, storage: Storage, ctx: DbContext, jobId: string, audience: 'staff' | 'client') {
  const businessId = ctx.businessId!;
  return async () => {
    try {
      await withContext(db, ctx, (q) => q.query(`UPDATE export_jobs SET status = 'running' WHERE id = $1`, [jobId]));
      const payload = await withContext(db, ctx, (q) => collect(q, businessId, audience));
      const key = `businesses/${businessId}/exports/${jobId}.json`;
      await storage.put(key, Buffer.from(JSON.stringify(payload, null, 2)));
      await withContext(db, ctx, (q) =>
        q.query(`UPDATE export_jobs SET status = 'done', storage_key = $2, completed_at = now() WHERE id = $1`, [jobId, key]),
      );
    } catch (err) {
      await withContext(db, ctx, (q) =>
        q.query(`UPDATE export_jobs SET status = 'failed', error = $2 WHERE id = $1`, [jobId, String(err).slice(0, 500)]),
      );
      throw err;
    }
  };
}
