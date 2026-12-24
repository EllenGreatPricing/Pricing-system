import type { Config } from '../config';
import { withContext, type DbContext } from '../db/context';
import type { Database, Queryable } from '../db/types';
import { audit } from '../lib/audit';
import { createBusiness } from '../lib/business';
import { randomToken, sha256 } from '../lib/crypto';
import type { Mailer } from '../lib/mailer';
import { formatMinor } from '../lib/money';
import { notifyStaff, sendEmail, type Audience } from '../lib/notify';
import { PaystackUnavailable, type Paystack, type PaystackVerification } from '../lib/paystack';
import { roleRights } from '../lib/rights';
import { AppError, conflict, notFound } from '../errors';

/**
 * Development task B: a food costing request from the website, its payment and the business
 * created from it.
 *
 * Everything here runs with no signed-in person behind it: the website delivering a request,
 * the client on the payment page, Paystack announcing a payment, the timer that checks again.
 * So, like the other background jobs, it works under the super_admin database context. What
 * staff do to a request from their screens is in routes/requests.ts, under their own context.
 */
const SYSTEM: DbContext = { role: 'super_admin', actorId: null, businessId: null };
const SYSTEM_ACTOR = { actorType: 'system', actorId: null } as const;

export type RequestDeps = { db: Database; mailer: Mailer; config: Config; paystack: Paystack };

export const SERVICE_NAME = 'Food Costing, Pricing & Profitability';
/** An attempt to pay that is still open after this long is closed; a new one is started on the next visit. */
const ATTEMPT_OPEN_HOURS = 24;
/** A checkout the client left open can be picked up again for this long before a new one is made. */
const ATTEMPT_REUSE_HOURS = 12;
/** Automatic tries at creating the business before it is left to a person. */
export const MAX_PROVISIONING_ATTEMPTS = 12;

export const REQUEST_STATUSES = [
  'new', 'under_review', 'awaiting_client_response', 'approved', 'awaiting_payment', 'payment_confirmed', 'declined', 'withdrawn',
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** One entry in a request's history. */
export const historyEntry = (from: string | null, to: string, by: string | null, note?: string | null) =>
  JSON.stringify([{ at: new Date().toISOString(), by, from, to, note: note ?? null }]);

/** Everyone who should hear about requests: the Super Admins, and each role that may see them. */
export async function requestAudience(q: Queryable): Promise<Audience[]> {
  const roles = ['super_admin'];
  for (const role of ['admin', 'consultant'] as const) {
    if ((await roleRights(q, role)).has('requests.view')) roles.push(role);
  }
  return [{ roles }];
}

// ── 1. A request arrives from the website ─────────────────────────────────────

export type IncomingRequest = {
  submissionId: string;
  source: string;
  name: string;
  email: string;
  phone?: string;
  businessName: string;
  businessType?: string;
  productCount?: string;
  additionalInfo?: string;
  audit?: unknown;
};

/**
 * Saves a request once. The website may send the same one again (a retry after a timeout, a
 * second click): `submissionId` finds the request already saved, and nothing is written or
 * sent a second time.
 */
export async function receiveRequest(deps: RequestDeps, input: IncomingRequest, payload: unknown) {
  return withContext(deps.db, SYSTEM, async (q) => {
    const created = (
      await q.query<{ id: string; reference: string; status: string }>(
        `INSERT INTO service_requests (external_id, source, contact_name, contact_email, contact_phone, business_name,
                                       business_type, product_count, additional_info, audit, payload, history)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
         ON CONFLICT (external_id) DO NOTHING RETURNING id, reference, status`,
        [input.submissionId, input.source, input.name, input.email, input.phone ?? null, input.businessName,
         input.businessType ?? null, input.productCount ?? null, input.additionalInfo ?? null,
         input.audit ? JSON.stringify(input.audit) : null, JSON.stringify(payload), historyEntry(null, 'new', null, 'Received from the website')],
      )
    ).rows[0];
    if (!created) {
      const existing = (await q.query<{ id: string; reference: string; status: string }>(
        'SELECT id, reference, status FROM service_requests WHERE external_id = $1', [input.submissionId])).rows[0]!;
      return { ...existing, duplicate: true };
    }
    await audit(q, { ...SYSTEM_ACTOR, action: 'request.received', entity: 'service_requests', entityId: created.id, after: { reference: created.reference, source: input.source, businessName: input.businessName } });
    await notifyStaff(q, {
      event: 'request_received', businessId: null, audience: await requestAudience(q),
      payload: { requestId: created.id, summary: `${created.reference} · ${input.businessName}` },
    });
    await sendEmail(q, deps.mailer, {
      to: input.email, template: 'request_received', subject: `We have received your request (${created.reference})`,
      text: `Thank you. We have received your request for ${SERVICE_NAME} for ${input.businessName}.\n\nYour reference is ${created.reference}. Our team will review the request and contact you with the next step.`,
      payload: { reference: created.reference },
    });
    return { ...created, duplicate: false };
  });
}

// ── 2. The client's payment link ──────────────────────────────────────────────

/**
 * Gives an approved request a fresh payment link and emails it to the client. Any earlier
 * link stops working. Runs inside the caller's transaction (a member of staff's).
 */
export async function issuePaymentLink(q: Queryable, deps: Pick<RequestDeps, 'mailer' | 'config'>, r: { id: string; reference: string; contact_email: string; business_name: string; fee_amount: string | number; fee_currency: string }) {
  const token = randomToken();
  await q.query('UPDATE service_requests SET pay_token_hash = $2 WHERE id = $1', [r.id, sha256(token)]);
  const url = `${deps.config.APP_BASE_URL}/pay/${token}`;
  const amount = formatMinor(r.fee_amount, r.fee_currency);
  const mail = await sendEmail(q, deps.mailer, {
    to: r.contact_email, template: 'request_payment_link', subject: `Your request ${r.reference} has been approved`,
    text: `Your request for ${SERVICE_NAME} for ${r.business_name} has been approved.\n\nAmount due: ${amount}\nPay securely here: ${url}\n\nQuote ${r.reference} if you contact us about this payment.`,
    payload: { reference: r.reference, amount },
  });
  return { url, emailDelivered: mail.delivered, sentTo: r.contact_email };
}

type PayRequest = {
  id: string; reference: string; status: RequestStatus; contact_name: string; contact_email: string; business_name: string;
  fee_amount: string | null; fee_currency: string | null; business_id: string | null;
};

const findByToken = async (q: Queryable, token: string, lock = false) =>
  (await q.query<PayRequest>(
    `SELECT id, reference, status, contact_name, contact_email, business_name, fee_amount, fee_currency, business_id
     FROM service_requests WHERE pay_token_hash = $1${lock ? ' FOR UPDATE' : ''}`, [sha256(token)])).rows[0];

const DEAD_LINK = () => new AppError(404, 'PAY_LINK_INVALID', 'This payment link is not valid any more. Ask us for a new one.');

/** What the payment page shows. Nothing internal: the reference, the business and the amount. */
export async function paymentPage(deps: RequestDeps, token: string, returnedReference?: string) {
  const r = await withContext(deps.db, SYSTEM, (q) => findByToken(q, token));
  if (!r) throw DEAD_LINK();
  // The client has just come back from Paystack. What the address bar says is not trusted:
  // Paystack is asked, and only a reference that belongs to this very request is looked at.
  let checked: Settlement['outcome'] | null = null;
  if (returnedReference && returnedReference.startsWith(`${r.reference}-`)) {
    checked = (await checkPayment(deps, returnedReference, 'return')).outcome;
  }
  const now = checked ? (await withContext(deps.db, SYSTEM, (q) => findByToken(q, token))) ?? r : r;
  return {
    reference: now.reference,
    businessName: now.business_name,
    contactName: now.contact_name,
    amount: now.fee_amount === null ? null : Number(now.fee_amount),
    currency: now.fee_currency,
    state: now.status === 'payment_confirmed' ? 'paid' as const : now.status === 'awaiting_payment' ? 'due' as const : 'closed' as const,
    // Set only on the way back from Paystack, so the page can say what happened to that attempt.
    lastAttempt: checked,
    paymentsAvailable: deps.paystack.configured,
  };
}

/** Starts (or picks up) a checkout for the request behind a payment link, and returns where to send the client. */
export async function startPayment(deps: RequestDeps, token: string): Promise<{ authorizationUrl: string; reference: string }> {
  if (!deps.paystack.configured) throw new AppError(503, 'PAYMENTS_NOT_CONFIGURED', 'Online payment is not available at the moment. Please contact us.');
  const first = await withContext(deps.db, SYSTEM, (q) => findByToken(q, token));
  if (!first) throw DEAD_LINK();

  // An attempt left open may have been paid in another tab: settle it before starting another.
  const open = await withContext(deps.db, SYSTEM, async (q) =>
    (await q.query<{ reference: string }>(`SELECT reference FROM request_payments WHERE request_id = $1 AND status = 'initialised' ORDER BY created_at DESC LIMIT 1`, [first.id])).rows[0]);
  if (open) await checkPayment(deps, open.reference, 'return');

  const attempt = await withContext(deps.db, SYSTEM, async (q) => {
    const r = await findByToken(q, token, true);
    if (!r) throw DEAD_LINK();
    if (r.status === 'payment_confirmed') throw conflict('This request has already been paid. Thank you.', 'ALREADY_PAID');
    if (r.status !== 'awaiting_payment' || r.fee_amount === null || !r.fee_currency) throw DEAD_LINK();
    const reusable = (
      await q.query<{ reference: string; authorization_url: string }>(
        `SELECT reference, authorization_url FROM request_payments
         WHERE request_id = $1 AND status = 'initialised' AND authorization_url IS NOT NULL AND amount = $2 AND currency = $3
           AND created_at > now() - make_interval(hours => $4) AND COALESCE(provider_status, 'abandoned') IN ('abandoned', 'ongoing', 'pending')
         ORDER BY created_at DESC LIMIT 1`,
        [r.id, r.fee_amount, r.fee_currency, ATTEMPT_REUSE_HOURS])
    ).rows[0];
    if (reusable) return { reuse: reusable, r };
    const n = (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM request_payments WHERE request_id = $1', [r.id])).rows[0]!.n;
    // FCR-00001-1, FCR-00001-2 ... The request's own reference is the first part, so a payment
    // seen anywhere (the Paystack dashboard, a bank statement) names its request.
    const reference = `${r.reference}-${n + 1}`;
    await q.query('INSERT INTO request_payments (request_id, reference, amount, currency) VALUES ($1, $2, $3, $4)', [r.id, reference, r.fee_amount, r.fee_currency]);
    return { reference, r };
  });
  if ('reuse' in attempt && attempt.reuse) return { authorizationUrl: attempt.reuse.authorization_url, reference: attempt.reuse.reference };

  const { r, reference } = attempt as { r: PayRequest; reference: string };
  try {
    const init = await deps.paystack.initialize({
      email: r.contact_email, amount: Number(r.fee_amount), currency: r.fee_currency!, reference,
      callbackUrl: `${deps.config.APP_BASE_URL}/pay/${token}`,
      metadata: {
        request_reference: r.reference,
        custom_fields: [
          { display_name: 'Request', variable_name: 'request', value: r.reference },
          { display_name: 'Business', variable_name: 'business', value: r.business_name },
        ],
      },
    });
    await withContext(deps.db, SYSTEM, (q) => q.query('UPDATE request_payments SET authorization_url = $2 WHERE reference = $1', [reference, init.authorizationUrl]));
    return { authorizationUrl: init.authorizationUrl, reference };
  } catch (err) {
    // The attempt is kept, marked as never started, so the record shows what happened.
    await withContext(deps.db, SYSTEM, (q) =>
      q.query(`UPDATE request_payments SET status = 'failed', provider_status = 'not_started', flag_reason = $2 WHERE reference = $1`, [reference, String((err as Error).message).slice(0, 300)]));
    throw new AppError(502, 'PAYMENT_NOT_STARTED', 'The payment could not be started. Please try again in a moment.');
  }
}

// ── 3. Settling a payment ─────────────────────────────────────────────────────

export type Settlement = {
  /**
   * confirmed: this call verified the payment and moved the request to Payment Confirmed.
   * already_confirmed: it had been verified before; nothing changed.
   * pending: Paystack has not seen the money (yet). failed: the attempt is closed unpaid.
   * flagged: money arrived but something does not match; a person has to look.
   * unmatched: no payment here has that reference. unavailable: Paystack could not be asked.
   */
  outcome: 'confirmed' | 'already_confirmed' | 'pending' | 'failed' | 'flagged' | 'unmatched' | 'unavailable';
  requestId?: string;
  detail?: string;
};

/**
 * The one way a payment is settled. The Paystack notification, the client's return from the
 * checkout, the timer and the "Check with Paystack" button all end here, and may arrive
 * together or more than once: the payment row is locked while it is decided, so exactly one
 * of them confirms it and the others find it already done.
 *
 * A payment counts only when Paystack itself says, for our own reference, that it succeeded,
 * for exactly the amount and the currency asked, on a request that is approved and waiting
 * for payment. Anything else that involves money is kept and flagged, never dropped.
 */
export async function checkPayment(deps: RequestDeps, reference: string, origin: 'webhook' | 'return' | 'reconcile' | 'staff'): Promise<Settlement> {
  const known = await withContext(deps.db, SYSTEM, async (q) =>
    (await q.query<{ id: string; request_id: string; status: string }>('SELECT id, request_id, status FROM request_payments WHERE reference = $1', [reference])).rows[0]);
  if (!known) return { outcome: 'unmatched' };
  if (known.status === 'success') {
    // Paid before; if the business is still missing, this is another chance to create it.
    await provisionBusiness(deps, known.request_id);
    return { outcome: 'already_confirmed', requestId: known.request_id };
  }
  if (known.status === 'flagged') return { outcome: 'flagged', requestId: known.request_id };

  let v: PaystackVerification | null;
  try {
    v = await deps.paystack.verify(reference);
  } catch (err) {
    if (!(err instanceof PaystackUnavailable)) throw err;
    // Nothing is concluded from silence or half an answer: the attempt stays open and is asked about again.
    await withContext(deps.db, SYSTEM, (q) => q.query('UPDATE request_payments SET last_checked_at = now() WHERE id = $1', [known.id]));
    return { outcome: 'unavailable', requestId: known.request_id, detail: err.message };
  }

  const settled = await withContext(deps.db, SYSTEM, async (q): Promise<Settlement> => {
    const r = (await q.query('SELECT * FROM service_requests WHERE id = $1 FOR UPDATE', [known.request_id])).rows[0];
    const pay = (await q.query('SELECT * FROM request_payments WHERE id = $1 FOR UPDATE', [known.id])).rows[0];
    if (pay.status === 'success') return { outcome: 'already_confirmed', requestId: r.id };
    if (pay.status === 'flagged') return { outcome: 'flagged', requestId: r.id };

    if (!v || v.status !== 'success') {
      // Not paid. Paystack calls a checkout nobody has finished "abandoned" from its first minute,
      // so the attempt stays open for a day before it is closed; a late payment still settles it.
      const expired = (await q.query<{ old: boolean }>(`SELECT $1::timestamptz < now() - make_interval(hours => $2) AS old`, [pay.created_at, ATTEMPT_OPEN_HOURS])).rows[0]!.old;
      const status = expired ? (v?.status === 'failed' ? 'failed' : 'abandoned') : pay.status === 'initialised' ? 'initialised' : pay.status;
      await q.query(
        `UPDATE request_payments SET status = $2, provider_status = $3, last_checked_at = now(), verification = COALESCE($4::jsonb, verification) WHERE id = $1`,
        [pay.id, status, v?.status ?? 'unknown', v ? JSON.stringify(v.raw) : null]);
      return { outcome: status === 'initialised' ? 'pending' : 'failed', requestId: r.id };
    }

    // Paystack says money was taken. Every fact is checked before it counts.
    const problems: string[] = [];
    if (v.reference !== pay.reference) problems.push(`Paystack answered for a different reference (${v.reference})`);
    if (v.amount !== Number(pay.amount)) problems.push(`${formatMinor(v.amount, v.currency)} was paid where ${formatMinor(pay.amount, pay.currency)} was due`);
    if (v.currency !== pay.currency) problems.push(`it was paid in ${v.currency}, not ${pay.currency}`);
    if (r.status === 'payment_confirmed') problems.push('the request had already been paid by another payment, so this one may need refunding');
    else if (r.status !== 'awaiting_payment') problems.push(`the request is ${r.status.replace(/_/g, ' ')}, not awaiting payment`);
    else if (Number(r.fee_amount) !== Number(pay.amount) || r.fee_currency !== pay.currency) problems.push('the fee was changed after this payment was started');

    const paid = [v.amount, v.currency, v.channel, v.paidAt, v.status, JSON.stringify(v.raw)];
    if (problems.length) {
      const reason = `Payment ${pay.reference}: ${problems.join('; ')}.`;
      await q.query(
        `UPDATE request_payments SET status = 'flagged', flag_reason = $2, paid_amount = $3, paid_currency = $4, channel = $5,
                paid_at = COALESCE($6::timestamptz, now()), provider_status = $7, verification = $8::jsonb, last_checked_at = now() WHERE id = $1`,
        [pay.id, reason, ...paid]);
      await q.query('UPDATE service_requests SET attention = $2 WHERE id = $1', [r.id, reason]);
      await audit(q, { ...SYSTEM_ACTOR, action: 'request.payment_flagged', entity: 'request_payments', entityId: pay.id, after: { reference: pay.reference, request: r.reference, reason, origin }, outcome: 'failed' });
      await notifyStaff(q, { event: 'request_attention', businessId: null, audience: await requestAudience(q), payload: { requestId: r.id, summary: `${r.reference} · ${reason}` } });
      return { outcome: 'flagged', requestId: r.id, detail: reason };
    }

    await q.query(
      `UPDATE request_payments SET status = 'success', paid_amount = $2, paid_currency = $3, channel = $4,
              paid_at = COALESCE($5::timestamptz, now()), provider_status = $6, verification = $7::jsonb, last_checked_at = now() WHERE id = $1`,
      [pay.id, ...paid]);
    await q.query(
      `UPDATE service_requests SET status = 'payment_confirmed', status_note = NULL, history = history || $2::jsonb WHERE id = $1`,
      [r.id, historyEntry(r.status, 'payment_confirmed', null, `Payment ${pay.reference} verified with Paystack`)]);
    await audit(q, {
      ...SYSTEM_ACTOR, action: 'request.payment_confirmed', entity: 'service_requests', entityId: r.id,
      before: { status: r.status }, after: { status: 'payment_confirmed', payment: pay.reference, amount: v.amount, currency: v.currency, origin },
    });
    await notifyStaff(q, { event: 'request_paid', businessId: null, audience: await requestAudience(q), payload: { requestId: r.id, summary: `${r.reference} · ${r.business_name} · ${formatMinor(v.amount, v.currency)}` } });
    await sendEmail(q, deps.mailer, {
      to: r.contact_email, template: 'request_payment_confirmed', subject: `Payment received for ${r.reference}`,
      text: `We have received your payment of ${formatMinor(v.amount, v.currency)} for ${SERVICE_NAME} for ${r.business_name}.\n\nRequest: ${r.reference}\nPayment reference: ${pay.reference}\n\nOur team will contact you with the next step.`,
      payload: { reference: r.reference, payment: pay.reference },
    });
    return { outcome: 'confirmed', requestId: r.id };
  });

  // Its own transaction, after the payment is safely recorded: if creating the business fails,
  // the payment stays confirmed and the creation is tried again, with nothing more asked of the client.
  if (settled.outcome === 'confirmed' || settled.outcome === 'already_confirmed') await provisionBusiness(deps, known.request_id);
  return settled;
}

// ── 4. The business account ───────────────────────────────────────────────────

/** A reason staff can act on, in place of a database error. */
function provisioningFailure(err: unknown): string {
  const e = err as { code?: string; constraint?: string; message?: string };
  if (e.code === '23505' && /client_accounts_email/.test(`${e.constraint ?? ''} ${e.message ?? ''}`)) {
    return 'The contact email already signs in to another business. Change the email on this request, then retry.';
  }
  return `The business account could not be created (${String(e.message ?? err).slice(0, 200)}).`;
}

/**
 * Creates the business for a request whose payment is confirmed, once. Safe to call as often
 * as anyone likes: a request that already has its business, or is not paid, is left alone, and
 * the database refuses a second business for the same request (businesses.source_request_id).
 */
export async function provisionBusiness(deps: RequestDeps, requestId: string, actor: { actorId: string | null; ip?: string } = { actorId: null }) {
  const who = actor.actorId ? { actorType: 'staff' as const, actorId: actor.actorId, ip: actor.ip } : SYSTEM_ACTOR;
  try {
    return await withContext(deps.db, SYSTEM, async (q) => {
      const r = (await q.query('SELECT * FROM service_requests WHERE id = $1 FOR UPDATE', [requestId])).rows[0];
      if (!r) throw notFound('Request');
      if (r.business_id) return { created: false as const, businessId: r.business_id as string };
      if (r.status !== 'payment_confirmed') return { created: false as const, businessId: null };
      const pay = (await q.query(`SELECT reference, paid_amount, paid_currency FROM request_payments WHERE request_id = $1 AND status = 'success' ORDER BY paid_at LIMIT 1`, [r.id])).rows[0];
      // The costing currency is the system's default, not the currency the fee was paid in:
      // whoever reviews the business confirms or changes it.
      const costing = (await q.query<{ c: string }>('SELECT default_costing_currency AS c FROM system_settings')).rows[0]!.c;
      const carried = [
        `Created automatically from request ${r.reference}${pay ? ` (payment ${pay.reference}, ${formatMinor(pay.paid_amount, pay.paid_currency)})` : ''}.`,
        r.business_type && `Type of business: ${r.business_type}`,
        r.product_count && `Products / menu items: ${r.product_count}`,
        r.additional_info && `From the client: ${r.additional_info}`,
        r.internal_notes && `Notes on the request: ${r.internal_notes}`,
      ].filter(Boolean).join('\n').slice(0, 5000);
      const b = await createBusiness(q, {
        clientName: r.contact_name, businessName: r.business_name, contactEmail: r.contact_email, contactPhone: r.contact_phone,
        internalNotes: carried, currency: costing, createdBy: actor.actorId, reviewStatus: 'pending_review', sourceRequestId: r.id,
        businessType: r.business_type,
      });
      await q.query('UPDATE service_requests SET business_id = $2, provisioning_error = NULL, attention = NULL WHERE id = $1', [r.id, b.id]);
      await audit(q, { ...who, businessId: b.id, action: 'business.create', entity: 'businesses', entityId: b.id, after: { ...b, fromRequest: r.reference, payment: pay?.reference ?? null } });
      await notifyStaff(q, { event: 'business_pending_review', businessId: b.id, audience: await requestAudience(q), exclude: actor.actorId, payload: { businessName: b.business_name, requestId: r.id, summary: `From request ${r.reference}` } });
      return { created: true as const, businessId: b.id as string };
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    const reason = provisioningFailure(err);
    // The failed attempt rolled back whole. This records it, apart from that transaction.
    await withContext(deps.db, SYSTEM, async (q) => {
      const r = (
        await q.query<{ reference: string; provisioning_attempts: number }>(
          `UPDATE service_requests SET provisioning_error = $2, attention = $2, provisioning_attempts = provisioning_attempts + 1, provisioning_tried_at = now()
           WHERE id = $1 AND business_id IS NULL RETURNING reference, provisioning_attempts`, [requestId, reason])
      ).rows[0];
      if (!r) return;
      await audit(q, { ...who, action: 'request.provisioning_failed', entity: 'service_requests', entityId: requestId, after: { reference: r.reference, attempt: r.provisioning_attempts, reason }, outcome: 'failed' });
      // Said once, when it first fails, and once more when the automatic tries run out.
      if (r.provisioning_attempts === 1 || r.provisioning_attempts === MAX_PROVISIONING_ATTEMPTS) {
        await notifyStaff(q, { event: 'request_attention', businessId: null, audience: await requestAudience(q), payload: { requestId, summary: `${r.reference} · Paid, but ${reason.charAt(0).toLowerCase()}${reason.slice(1)}` } });
      }
    });
    return { created: false as const, businessId: null, error: reason };
  }
}

// ── 5. Notifications from Paystack ────────────────────────────────────────────

/**
 * Handles one notification. Returns the HTTP status to answer with: 200 once the notification
 * is dealt with or safely on record, so it is not sent again; 5xx when it should be sent again.
 */
export async function handlePaystackEvent(deps: RequestDeps, rawBody: string, signature: string | undefined): Promise<{ status: number; outcome: string }> {
  if (!deps.paystack.configured) return { status: 503, outcome: 'not_configured' };
  if (!deps.paystack.validSignature(rawBody, signature)) return { status: 401, outcome: 'bad_signature' };
  let event: any;
  try { event = JSON.parse(rawBody); } catch { return { status: 400, outcome: 'bad_payload' }; }
  if (!event || typeof event.event !== 'string') return { status: 400, outcome: 'bad_payload' };
  const reference = typeof event.data?.reference === 'string' ? event.data.reference : null;

  // On record before anything is done with it. The same notification again finds its own row.
  const hash = sha256(rawBody);
  const { id, fresh } = await withContext(deps.db, SYSTEM, async (q) => {
    const ins = (await q.query<{ id: string }>(
      `INSERT INTO paystack_events (body_hash, event, reference, payload) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (body_hash) DO NOTHING RETURNING id`,
      [hash, event.event.slice(0, 100), reference, rawBody])).rows[0];
    if (ins) return { id: ins.id, fresh: true };
    const again = (await q.query<{ id: string }>('UPDATE paystack_events SET deliveries = deliveries + 1, updated_at = now() WHERE body_hash = $1 RETURNING id', [hash])).rows[0]!;
    return { id: again.id, fresh: false };
  });
  const finish = (outcome: string, detail: string | null, status = 200) =>
    withContext(deps.db, SYSTEM, (q) => q.query('UPDATE paystack_events SET outcome = $2, detail = $3, updated_at = now() WHERE id = $1', [id, outcome, detail]))
      .then(() => ({ status, outcome }));

  if (event.event !== 'charge.success') return finish('ignored', 'Not a successful charge');
  if (!reference) return finish('failed', 'The notification names no payment reference');

  const s = await checkPayment(deps, reference, 'webhook');
  switch (s.outcome) {
    case 'confirmed':
    case 'already_confirmed':
      return finish('processed', s.outcome === 'confirmed' ? 'Payment confirmed' : 'Payment was already confirmed');
    case 'flagged':
      return finish('processed', s.detail ?? 'Payment flagged for review');
    case 'unmatched': {
      if (fresh) {
        await withContext(deps.db, SYSTEM, async (q) => {
          await audit(q, { ...SYSTEM_ACTOR, action: 'payment.unmatched', entity: 'paystack_events', entityId: id, after: { reference }, outcome: 'failed' });
          await notifyStaff(q, { event: 'payment_unmatched', businessId: null, audience: await requestAudience(q), payload: { summary: `Paystack reference ${reference}` } });
        });
      }
      return finish('unmatched', 'No request has a payment with this reference');
    }
    case 'unavailable':
      // Paystack will send it again, and the timer asks again too.
      return finish('received', s.detail ?? 'Paystack could not be asked to confirm', 503);
    default:
      return finish('failed', `Paystack announced a successful charge, but reports the payment as ${s.outcome} when asked`);
  }
}

// ── 6. The timer ──────────────────────────────────────────────────────────────

/**
 * Picks up what a missed notification or a failure left behind: payments still open are asked
 * about again, and a paid request without its business gets another try. Each step is safe
 * to repeat. `minAgeSeconds` keeps it away from a checkout the client is in the middle of.
 */
export async function reconcileRequests(deps: RequestDeps, opts: { minAgeSeconds?: number; retryAfterSeconds?: number } = {}) {
  const minAge = opts.minAgeSeconds ?? 120;
  const retryAfter = opts.retryAfterSeconds ?? 600;
  const { open, unprovisioned } = await withContext(deps.db, SYSTEM, async (q) => ({
    open: deps.paystack.configured
      ? (await q.query<{ reference: string }>(
          // Asked less often as it ages: every couple of minutes at first, then at a sixth of its
          // age (hourly once it is six hours old), so a checkout nobody finishes costs a few dozen
          // questions before it is closed at 24 hours, not hundreds.
          `SELECT reference FROM request_payments
           WHERE status = 'initialised' AND created_at < now() - make_interval(secs => $1)
             AND (last_checked_at IS NULL
                  OR last_checked_at < now() - GREATEST(make_interval(secs => $1), CASE WHEN $1 > 0 THEN (now() - created_at) / 6 ELSE interval '0' END))
           ORDER BY last_checked_at NULLS FIRST, created_at LIMIT 25`, [minAge])).rows
      : [],
    unprovisioned: (await q.query<{ id: string }>(
      `SELECT id FROM service_requests
       WHERE status = 'payment_confirmed' AND business_id IS NULL AND provisioning_attempts < $1
         AND (provisioning_tried_at IS NULL OR provisioning_tried_at < now() - make_interval(secs => $2))
       ORDER BY received_at LIMIT 25`, [MAX_PROVISIONING_ATTEMPTS, retryAfter])).rows,
  }));
  const result = { checked: 0, confirmed: 0, provisioned: 0 };
  for (const p of open) {
    const s = await checkPayment(deps, p.reference, 'reconcile');
    result.checked++;
    if (s.outcome === 'confirmed') result.confirmed++;
  }
  for (const r of unprovisioned) {
    if ((await provisionBusiness(deps, r.id)).created) result.provisioned++;
  }
  return result;
}

/** Runs the reconciliation shortly after start-up and then every two minutes. */
export function scheduleRequestReconcile(deps: RequestDeps, log: (err: unknown) => void) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await reconcileRequests(deps); } catch (err) { log(err); } finally { running = false; }
  };
  const first = setTimeout(run, 15_000);
  const timer = setInterval(run, 2 * 60 * 1000);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
