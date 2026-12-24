import { randomUUID } from 'node:crypto';
import type { Queryable } from '../db/types';

export type NewBusiness = {
  clientName: string;
  businessName: string;
  regNumber?: string | null;
  contactEmail: string;
  contactPhone?: string | null;
  internalNotes?: string | null;
  currency: string;
  createdBy: string | null;
  /** A business entered by staff starts as reviewed; one created from a paid request waits for review. */
  reviewStatus: 'pending_review' | 'reviewed';
  sourceRequestId?: string | null;
  /** What kind of business it is, when the request that led to it said so. The client confirms it in onboarding. */
  businessType?: string | null;
};

/**
 * Creates a business and its client account. The one place a business is created: the
 * "Add a business" screen and the automatic creation after a verified payment both come here,
 * so both get the same record, the same Business ID sequence and the same checks.
 * The caller writes the audit entry and the notifications.
 */
export async function createBusiness(q: Queryable, b: NewBusiness) {
  const id = randomUUID();
  // Scope the transaction to the new tenant first: INSERT ... RETURNING must also satisfy the
  // SELECT policy, and an Admin has no access to a business that does not exist yet.
  await q.query(`SELECT set_config('app.business_id', $1, true)`, [id]);
  // NULL while the Super Admin has not switched the Business ID format on.
  const code = (await q.query<{ code: string | null }>('SELECT app.next_business_code() AS code')).rows[0]!.code;
  const row = (
    await q.query(
      `INSERT INTO businesses (id, client_name, business_name, reg_number, contact_email, contact_phone, internal_notes,
                               created_by, currency, business_code, review_status, source_request_id, business_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
      [id, b.clientName, b.businessName, b.regNumber ?? null, b.contactEmail, b.contactPhone ?? null, b.internalNotes ?? null,
       b.createdBy, b.currency, code, b.reviewStatus, b.sourceRequestId ?? null, b.businessType?.trim().slice(0, 100) || null],
    )
  ).rows[0];
  await q.query(`INSERT INTO client_accounts (business_id, email, created_by) VALUES ($1, $2, $3)`, [id, b.contactEmail, b.createdBy]);
  return row;
}
