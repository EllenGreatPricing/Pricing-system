import type { Database, Queryable } from '../db/types';
import { withContext, type DbContext } from '../db/context';
import type { Storage } from '../lib/storage';
import { toCsv } from '../lib/csv';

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

/** Everything a business holds, for the staff export. Rows are limited to the tenant by RLS. */
const STAFF_TABLES = [
  'licences', 'submissions', 'documents', 'ingredients', 'ingredient_prices', 'recipes', 'recipe_lines',
  'direct_cost_items', 'expenses', 'revenue_periods', 'overhead_rates', 'pricing', 'competitors',
  'sales_summaries', 'menu_observations', 'reports', 'notifications', 'audit_log',
] as const;

/**
 * The client's own copy of their data (spec 1.5, 1.18). An allowlist: a table or column
 * that is not named here never leaves in a client export, so a field added later stays
 * internal until someone decides otherwise. Left out on purpose: competitor records,
 * menu observations, licence change history, overhead-rate notes and assumptions,
 * expense notes, internal notes, storage keys and every staff id.
 */
export const CLIENT_EXPORT: Record<string, { columns: string[]; where?: string }> = {
  licences: { columns: ['starts_on', 'expires_on', 'status'] },
  submissions: { columns: ['id', 'section', 'payload', 'status', 'requested_changes', 'submitted_at'] },
  documents: { columns: ['id', 'filename', 'mime', 'size', 'section', 'created_at'], where: 'deleted_at IS NULL AND client_visible' },
  ingredients: {
    columns: ['id', 'name', 'category', 'purchase_qty', 'purchase_unit', 'pack_count', 'qty_per_pack', 'standard_unit', 'price', 'price_date',
      'usable_qty', 'yield_pct', 'loss_pct', 'yield_method', 'density_g_per_ml', 'costing_method', 'supplier', 'notes',
      'custom_unit', 'custom_unit_qty', 'custom_unit_content', 'purchased_std_qty', 'cost_per_standard_unit', 'usable_unit_cost', 'created_at', 'updated_at'],
  },
  ingredient_prices: { columns: ['ingredient_id', 'price', 'effective_from', 'created_at'] },
  recipes: {
    columns: ['id', 'name', 'category', 'description', 'preparation', 'notes', 'batch_size', 'expected_output', 'expected_saleable_output', 'output_unit',
      'portion_size', 'version_no', 'status', 'ingredient_cost', 'packaging_cost', 'labour_cost', 'other_cost', 'batch_direct_cost',
      'direct_cost_per_unit', 'ingredient_cost_per_unit', 'packaging_cost_per_unit', 'changed_since_approval', 'created_at', 'updated_at'],
  },
  recipe_lines: { columns: ['id', 'recipe_id', 'ingredient_id', 'qty', 'unit', 'line_cost'] },
  direct_cost_items: { columns: ['id', 'recipe_id', 'kind', 'description', 'qty', 'unit_cost', 'purchase_qty', 'purchase_price'] },
  expenses: { columns: ['id', 'description', 'category', 'amount', 'frequency', 'monthly_amount', 'period', 'classification', 'cost_behaviour', 'created_at'] },
  revenue_periods: { columns: ['period', 'revenue'] },
  overhead_rates: { columns: ['id', 'method', 'assessment_period', 'total_overhead', 'total_revenue', 'rate', 'approved', 'approved_at', 'effective_from', 'created_at'] },
  pricing: {
    columns: ['id', 'recipe_id', 'target_margin', 'rounding_step', 'rounding_mode', 'current_price', 'proposed_price', 'evaluated_price_type',
      'suggested_price', 'rounded_price', 'evaluated_price', 'overhead_rate', 'overhead_amount', 'total_cost', 'profit', 'actual_margin_pct',
      'food_cost_pct', 'profitability_status', 'current_overhead_amount', 'current_total_cost', 'current_profit', 'current_margin_pct',
      'current_status', 'packaging_cost_pct', 'overhead_pct', 'direct_cost_pct', 'total_cost_pct', 'margin_status'],
  },
  sales_summaries: { columns: ['id', 'product_id', 'product_name', 'period', 'qty_sold', 'revenue', 'matched', 'reviewed', 'created_at'], where: 'voided_at IS NULL' },
  // RLS already limits a client to released reports; the status filter says so again in plain sight.
  reports: { columns: ['id', 'series_id', 'type', 'title', 'period', 'version_no', 'status', 'released_at'], where: "status = 'released'" },
};
const CLIENT_BUSINESS_COLUMNS = ['id', 'business_name', 'client_name', 'reg_number', 'contact_email', 'contact_phone', 'workspace_status', 'currency', 'created_at'];

type Rows = Record<string, unknown>[];

async function collect(q: Queryable, businessId: string, audience: 'staff' | 'client') {
  const tables: Record<string, Rows> = {};
  if (audience === 'client') {
    tables.business = (await q.query(`SELECT ${CLIENT_BUSINESS_COLUMNS.join(', ')} FROM businesses WHERE id = $1`, [businessId])).rows;
    for (const [t, spec] of Object.entries(CLIENT_EXPORT)) {
      tables[t] = (await q.query(`SELECT ${spec.columns.join(', ')} FROM ${t} WHERE business_id = $1${spec.where ? ` AND ${spec.where}` : ''}`, [businessId])).rows;
    }
    // The frozen content of each released report, without who approved it.
    tables.report_versions = (
      await q.query(
        `SELECT r.id AS report_id, v.version_no, v.engine_version, v.approved_at, v.snapshot
         FROM versions v JOIN reports r ON r.snapshot_version_id = v.id WHERE r.business_id = $1 AND r.status = 'released'`,
        [businessId],
      )
    ).rows;
  } else {
    tables.business = (await q.query('SELECT * FROM businesses WHERE id = $1', [businessId])).rows;
    for (const t of STAFF_TABLES) tables[t] = (await q.query(`SELECT * FROM ${t} WHERE business_id = $1`, [businessId])).rows;
    tables.versions = (await q.query(`SELECT * FROM versions WHERE business_id = $1`, [businessId])).rows;
  }
  return tables;
}

export function runExport(db: Database, storage: Storage, ctx: DbContext, jobId: string, audience: 'staff' | 'client', format: 'json' | 'csv' = 'json') {
  const businessId = ctx.businessId!;
  return async () => {
    try {
      await withContext(db, ctx, (q) => q.query(`UPDATE export_jobs SET status = 'running' WHERE id = $1`, [jobId]));
      const tables = await withContext(db, ctx, (q) => collect(q, businessId, audience));
      const base = `businesses/${businessId}/exports/${jobId}`;
      let key: string | null = null;
      let files: { table: string; key: string; rows: number }[] | null = null;
      if (format === 'csv') {
        files = [];
        for (const [table, rows] of Object.entries(tables)) {
          const fileKey = `${base}/${table}.csv`;
          await storage.put(fileKey, Buffer.from(toCsv(rows, audience === 'client' && CLIENT_EXPORT[table] ? CLIENT_EXPORT[table]!.columns : undefined)));
          files.push({ table, key: fileKey, rows: rows.length });
        }
      } else {
        const { business, ...rest } = tables;
        key = `${base}.json`;
        await storage.put(key, Buffer.from(JSON.stringify({ exportedAt: new Date().toISOString(), audience, data: { business: business?.[0] ?? null, ...rest } }, null, 2)));
      }
      await withContext(db, ctx, (q) =>
        q.query(`UPDATE export_jobs SET status = 'done', storage_key = $2, files = $3, completed_at = now() WHERE id = $1`, [jobId, key, files ? JSON.stringify(files) : null]),
      );
    } catch (err) {
      await withContext(db, ctx, (q) =>
        q.query(`UPDATE export_jobs SET status = 'failed', error = $2 WHERE id = $1`, [jobId, String(err).slice(0, 500)]),
      );
      throw err;
    }
  };
}

/**
 * Jobs run in this process, so one that was queued or running when the server stopped will
 * never finish. Called at start-up: they are marked failed and the user can ask again.
 */
export async function failInterruptedExports(db: Database): Promise<number> {
  return withContext(db, { role: 'super_admin', actorId: null, businessId: null }, async (q) =>
    (await q.query(`UPDATE export_jobs SET status = 'failed', error = 'Interrupted when the server restarted. Request the export again.' WHERE status IN ('queued', 'running')`)).rowCount,
  );
}
