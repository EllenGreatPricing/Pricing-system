import type { Queryable } from '../db/types';
import type { Mail, Mailer, MailResult } from './mailer';

/**
 * Sends an email and records what happened to it in `notifications` (spec 1.16).
 * The payload is shown to staff later, so it never carries a link, a token or internal notes.
 */
export async function sendEmail(
  q: Queryable,
  mailer: Mailer,
  mail: Mail & { businessId?: string | null; payload?: Record<string, unknown> },
): Promise<MailResult> {
  const { businessId, payload, ...message } = mail;
  const result = await mailer.send(message);
  await q.query(
    `INSERT INTO notifications (recipient_type, recipient, business_id, template, payload, status, sent_at)
     VALUES ('email', $1, $2, $3, $4, $5, CASE WHEN $5 = 'sent' THEN now() END)`,
    [mail.to, businessId ?? null, mail.template, JSON.stringify({ subject: mail.subject, ...(payload ?? {}) }), result.status],
  );
  return result;
}

/**
 * Who an in-app notification goes to (spec 1.16, fix list M9).
 * team: the business's assigned Operator and the Admins who follow it (business_access).
 * approvers: staff who may approve reports and can see the business.
 * super_admin: every Super Admin.
 * operator_managers: Admins the Super Admin lets create and manage Operator accounts.
 * A 'team' notification that finds nobody (no one assigned yet) goes to the SuperAdmins instead.
 * { roles }: everyone active in those roles (used for requests, which belong to no business yet).
 */
export type Audience = 'team' | 'approvers' | 'super_admin' | 'operator_managers' | { staffIds: string[] } | { roles: string[] };

/** The events of spec 1.16 that staff see in their notification list. */
export const STAFF_EVENTS = {
  client_registered: 'New client registered',
  information_submitted: 'Onboarding section submitted',
  correction_submitted: 'Corrected onboarding section submitted',
  document_uploaded: 'Document uploaded',
  client_assigned: 'Client assigned to you',
  report_submitted: 'Report submitted for review',
  report_approved: 'Report approved',
  workspace_ready: 'Workspace ready for activation',
  workspace_activated: 'Client workspace activated',
  licence_expiring: 'Client access expiring',
  licence_expired: 'Client access expired',
  account_locked: 'Account locked after failed sign-ins',
  // Development task 01, section 6: changes to internal user accounts.
  staff_account_created: 'New team member added',
  staff_role_changed: 'Role changed',
  staff_permissions_changed: 'Permissions changed',
  role_rights_changed: 'User permissions changed',
  staff_deactivated: 'Account deactivated',
  staff_reactivated: 'Account reactivated',
  // Development task B: food costing requests from the website.
  request_received: 'New food costing request',
  request_paid: 'Payment confirmed for a request',
  request_attention: 'A request needs attention',
  payment_unmatched: 'A payment could not be matched to a request',
  business_pending_review: 'New business created: review it',
} as const;
export type StaffEvent = keyof typeof STAFF_EVENTS;

/**
 * Writes one in-app notification per recipient. Never carries internal notes, figures or
 * anything from another client: only the event, the business and what to look at.
 * The person who caused the event is left out. Returns the number written.
 */
export async function notifyStaff(
  q: Queryable,
  e: { event: StaffEvent; businessId: string | null; audience: Audience[]; payload?: Record<string, unknown>; exclude?: string | null },
): Promise<number> {
  const conditions: string[] = [];
  const params: unknown[] = [e.businessId];
  for (const a of e.audience) {
    if (a === 'super_admin') conditions.push(`s.role = 'super_admin'`);
    else if (a === 'operator_managers') conditions.push(`(s.role = 'admin' AND s.can_manage_operators)`);
    else if (a === 'team' && e.businessId) {
      conditions.push(`s.id = (SELECT assigned_consultant_id FROM businesses WHERE id = $1)`);
      conditions.push(`(s.role = 'admin' AND EXISTS (SELECT 1 FROM business_access x WHERE x.business_id = $1 AND x.staff_id = s.id))`);
    } else if (a === 'approvers' && e.businessId) {
      conditions.push(`((s.role = 'super_admin' OR s.can_approve_reports) AND app.staff_can_access($1, s.id))`);
    } else if (typeof a === 'object' && 'staffIds' in a && a.staffIds.length) {
      params.push(a.staffIds);
      conditions.push(`s.id = ANY($${params.length}::uuid[])`);
    } else if (typeof a === 'object' && 'roles' in a && a.roles.length) {
      params.push(a.roles);
      conditions.push(`s.role = ANY($${params.length}::text[])`);
    }
  }
  if (!conditions.length) return 0;
  params.push(e.exclude ?? null);
  const r = await q.query(
    `INSERT INTO notifications (recipient_type, recipient_id, recipient, business_id, template, payload, status, sent_at)
     SELECT 'staff', s.id, s.email, $1, $${params.length + 1}, $${params.length + 2}, 'sent', now()
     FROM staff_accounts s
     WHERE s.status = 'active' AND (${conditions.join(' OR ')}) AND s.id IS DISTINCT FROM $${params.length}`,
    [...params, e.event, JSON.stringify({ title: STAFF_EVENTS[e.event], ...(e.payload ?? {}) })],
  );
  const written = r.rowCount ?? 0;
  // Audit: a business nobody is assigned to yet has no team, and its clients' submissions
  // reached no one. The SuperAdmins hear about it instead, so no event is silently dropped.
  if (written === 0 && e.businessId && e.audience.includes('team') && !e.audience.includes('super_admin')) {
    const team = (await q.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM staff_accounts s WHERE s.status = 'active' AND (
         s.id = (SELECT assigned_consultant_id FROM businesses WHERE id = $1)
         OR (s.role = 'admin' AND EXISTS (SELECT 1 FROM business_access x WHERE x.business_id = $1 AND x.staff_id = s.id)))`,
      [e.businessId])).rows[0]!.n;
    if (team === 0) return notifyStaff(q, { ...e, audience: ['super_admin'] });
  }
  return written;
}
