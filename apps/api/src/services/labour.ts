import { createHash } from 'node:crypto';
import type { Queryable } from '../db/types';

/**
 * Spec 2.3.4, 2.4.3: the same labour must not be counted both as a direct cost of a product
 * and as an overhead expense. Software cannot know that two entries are the same wages, so
 * the system finds the cases where it may be happening and stops a costing being approved
 * until the consultant either fixes the data or confirms, with a reason, that they differ.
 *
 * The confirmation is tied to a fingerprint of the recipe's labour lines and of the labour-like
 * overhead expenses it was given against: when either changes, the costing must be checked again.
 */

/** Words that mark an expense as staff cost. Deliberately broad: a false alarm costs one click. */
const LABOUR_WORDS =
  /\b(labou?rs?|wages?|salar(y|ies)|payroll|staff|workers?|employees?|casuals?|cooks?|chefs?|kitchen\s*hands?|helpers?|stewards?|waiters?|waitress(es)?|cleaners?|personnel|overtime|stipends?)\b/i;

export const looksLikeLabour = (e: { description?: string | null; category?: string | null }) =>
  LABOUR_WORDS.test(e.description ?? '') || LABOUR_WORDS.test(e.category ?? '');

export type OverheadLabourExpense = { id: string; description: string; category: string | null; period: string; frequency: string; monthlyAmount: string | null };

/**
 * Live overhead expenses that look like staff costs. When an overhead rate is in use, only the
 * expenses inside its months count, since those are the ones in the rate the prices carry.
 */
export async function overheadLabour(q: Queryable, businessId: string): Promise<OverheadLabourExpense[]> {
  const rate = (
    await q.query<{ assessment_period: string }>(
      'SELECT assessment_period FROM overhead_rates WHERE business_id = $1 AND approved ORDER BY approved_at DESC LIMIT 1', [businessId])
  ).rows[0];
  const m = rate?.assessment_period.match(/^(\d{4}-\d{2})\.\.(\d{4}-\d{2})$/);
  const rows = (
    await q.query(
      `SELECT id, description, category, period, frequency, monthly_amount::text AS monthly_amount FROM expenses
       WHERE business_id = $1 AND classification = 'overhead' AND archived_at IS NULL
         AND ($2::text IS NULL OR (period <= $3 AND (period >= $2 OR frequency NOT IN ('monthly', 'one_off'))))
       ORDER BY description, period`,
      [businessId, m?.[1] ?? null, m?.[2] ?? null],
    )
  ).rows;
  return rows
    .filter(looksLikeLabour)
    .map((r) => ({ id: r.id, description: r.description, category: r.category, period: r.period, frequency: r.frequency, monthlyAmount: r.monthly_amount }));
}

type LabourLine = { id: string; description: string; qty: string | number; unit_cost: string | number };

const fingerprintOf = (lines: LabourLine[], expenses: OverheadLabourExpense[]) =>
  createHash('sha256')
    .update(JSON.stringify({
      lines: lines.map((l) => `${l.description}|${l.qty}|${l.unit_cost}`).sort(),
      expenses: expenses.map((e) => `${e.id}|${e.monthlyAmount}`).sort(),
    }))
    .digest('hex');

export type LabourCheck = {
  /**
   * none: the recipe has no direct labour. clear: it has, and no overhead expense looks like
   * labour. warning: both, not yet confirmed. confirmed: both, and a consultant confirmed they differ.
   */
  status: 'none' | 'clear' | 'warning' | 'confirmed';
  recipeLabour: { id: string; description: string; qty: string; unitCost: string }[];
  overheadLabour: OverheadLabourExpense[];
  confirmation: { by: string; at: string; note: string } | null;
  fingerprint: string;
  message: string | null;
};

export async function labourCheck(q: Queryable, recipeId: string): Promise<LabourCheck> {
  const recipe = (
    await q.query('SELECT business_id, labour_check_by, labour_check_at, labour_check_note, labour_check_fingerprint FROM recipes WHERE id = $1', [recipeId])
  ).rows[0];
  const lines = (
    await q.query<LabourLine>(`SELECT id, description, qty::text AS qty, unit_cost::text AS unit_cost FROM direct_cost_items WHERE recipe_id = $1 AND kind = 'labour' ORDER BY description`, [recipeId])
  ).rows;
  const recipeLabour = lines.map((l) => ({ id: l.id, description: l.description, qty: String(l.qty), unitCost: String(l.unit_cost) }));
  if (!recipe || lines.length === 0) return { status: 'none', recipeLabour, overheadLabour: [], confirmation: null, fingerprint: '', message: null };
  const expenses = await overheadLabour(q, recipe.business_id);
  const fingerprint = fingerprintOf(lines, expenses);
  if (expenses.length === 0) return { status: 'clear', recipeLabour, overheadLabour: [], confirmation: null, fingerprint, message: null };
  const confirmed = recipe.labour_check_fingerprint === fingerprint;
  const names = expenses.slice(0, 3).map((e) => `"${e.description}"`).join(', ') + (expenses.length > 3 ? ` and ${expenses.length - 3} more` : '');
  return {
    status: confirmed ? 'confirmed' : 'warning',
    recipeLabour,
    overheadLabour: expenses,
    confirmation: confirmed ? { by: recipe.labour_check_by, at: recipe.labour_check_at, note: recipe.labour_check_note } : null,
    fingerprint,
    message: confirmed
      ? null
      : `This costing includes direct labour, and the overhead expenses include staff costs (${names}). The same wages must not be counted twice: ` +
        'remove the labour from one of them, or confirm that they are different people or hours.',
  };
}

/** Recipes with direct labour, for the warning shown when a labour-like overhead expense is saved. */
export async function recipesWithLabour(q: Queryable, businessId: string) {
  return (
    await q.query<{ id: string; name: string }>(
      `SELECT DISTINCT r.id, r.name FROM recipes r JOIN direct_cost_items d ON d.recipe_id = r.id AND d.kind = 'labour'
       WHERE r.business_id = $1 AND r.archived_at IS NULL ORDER BY r.name`, [businessId])
  ).rows;
}
