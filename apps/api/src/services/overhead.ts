import { D } from '@egf/engine';
import type { Queryable } from '../db/types';
import { expenseAppliesSql } from './analysis';

/**
 * Spec 2.4.6, 2.9.4. An approved overhead rate was calculated from the expenses and revenue
 * of its months. When one of those figures changes afterwards, the rate in use no longer
 * matches its inputs: it is marked "inputs changed" so staff are prompted to recalculate
 * and approve again. The old rate stays in use until they do; nothing is recalculated silently.
 *
 * `periods` are the months touched (YYYY-MM). A recurring expense (anything but monthly)
 * applies from its month onwards, so it touches every later month too.
 */
export async function flagRatesFor(q: Queryable, businessId: string, periods: string[], frequency: string = 'monthly'): Promise<string[]> {
  const months = periods.filter(Boolean);
  if (months.length === 0) return [];
  const earliest = [...months].sort()[0]!;
  const rows = (
    await q.query<{ id: string }>(
      `UPDATE overhead_rates r SET inputs_changed_at = now()
       WHERE r.business_id = $1 AND r.approved AND r.method = 'historical' AND r.inputs_changed_at IS NULL
         AND r.id = (SELECT id FROM overhead_rates WHERE business_id = $1 AND approved ORDER BY approved_at DESC LIMIT 1)
         AND CASE WHEN $4 THEN split_part(r.assessment_period, '..', 2) >= $3
                  ELSE EXISTS (SELECT 1 FROM unnest($2::text[]) m WHERE m BETWEEN split_part(r.assessment_period, '..', 1) AND split_part(r.assessment_period, '..', 2)) END
       RETURNING r.id`,
      [businessId, months, earliest, frequency !== 'monthly' && frequency !== 'one_off'],
    )
  ).rows;
  return rows.map((r) => r.id);
}

/**
 * Audit (21 Dec 2026): the flag above is only set by the routes that remember to call it, so a
 * change made another way (an onboarding import, a figure edited between calculating and
 * approving) went unnoticed. This compares a historical rate with its months as recorded now:
 * if the overhead or the revenue of the assessment period no longer adds up to the totals the
 * rate was calculated from, its inputs have changed.
 */
export async function rateInputsDrifted(
  q: Queryable,
  businessId: string,
  r: { method: string; assessment_period: string; total_overhead: string | number; total_revenue: string | number },
): Promise<boolean> {
  if (r.method !== 'historical') return false;
  const [from, to] = String(r.assessment_period).split('..');
  if (!from || !to) return false;
  const now = (
    await q.query<{ overhead: string; revenue: string }>(
      `SELECT COALESCE(sum(p.revenue), 0)::text AS revenue,
              COALESCE(sum((SELECT sum(COALESCE(e.monthly_amount, e.amount)) FROM expenses e
                             WHERE e.business_id = p.business_id AND e.classification = 'overhead' AND e.archived_at IS NULL
                               AND ${expenseAppliesSql('e', 'p.period')})), 0)::text AS overhead
       FROM revenue_periods p WHERE p.business_id = $1 AND p.period BETWEEN $2 AND $3`,
      [businessId, from, to],
    )
  ).rows[0]!;
  return !new D(now.overhead).eq(new D(String(r.total_overhead))) || !new D(now.revenue).eq(new D(String(r.total_revenue)));
}
