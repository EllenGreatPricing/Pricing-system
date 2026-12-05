import type { Queryable } from '../db/types';

/** The twelve engagement statuses of spec 1.8, in order. Mirrored in 006_spec_alignment.sql. */
export const ENGAGEMENT_STATUSES = [
  'new_client', 'onboarding_initiated', 'information_pending', 'information_submitted',
  'under_internal_review', 'assessment_in_progress', 'internal_review_and_approval', 'ready_for_handover',
  'client_workspace_activated', 'completed', 'suspended', 'archived',
] as const;
export type EngagementStatus = (typeof ENGAGEMENT_STATUSES)[number];

/** The path an engagement moves along. Suspended and Archived are set by staff, never automatically. */
const PROGRESS = ENGAGEMENT_STATUSES.slice(0, 10) as readonly string[];

/**
 * Moves the engagement forward to `to` when a workflow step happens. It never moves a
 * business backwards, and leaves Suspended and Archived alone (spec 1.8: engagement,
 * workspace, licence and archival are separate states).
 */
export async function advanceEngagement(q: Queryable, businessId: string, to: EngagementStatus) {
  await q.query(
    `UPDATE businesses SET engagement_status = $2
     WHERE id = $1 AND array_position($3::text[], engagement_status) < array_position($3::text[], $2)`,
    [businessId, to, PROGRESS],
  );
}

/** Sets the status only while the business is still in one of `from` (used inside the onboarding loop). */
export async function setEngagementWithin(q: Queryable, businessId: string, to: EngagementStatus, from: readonly EngagementStatus[]) {
  await q.query(`UPDATE businesses SET engagement_status = $2 WHERE id = $1 AND engagement_status = ANY($3::text[])`, [businessId, to, from]);
}

/**
 * Licence status as it stands today: an active licence whose end date has passed reads as
 * expired without anyone having to edit it. `tz` is a bind parameter holding the time zone.
 */
export const effectiveLicenceSql = (tz: string) =>
  `CASE WHEN l.id IS NULL THEN b.licence_status
        WHEN l.status = 'active' AND l.expires_on < (now() AT TIME ZONE ${tz})::date THEN 'expired'
        ELSE l.status END`;
