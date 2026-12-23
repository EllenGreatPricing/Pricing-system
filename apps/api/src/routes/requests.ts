import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app';
import { requireStaff, route } from '../guard';
import { audit } from '../lib/audit';
import { safeEqual } from '../lib/crypto';
import { PAYMENT_CURRENCIES, toMinor } from '../lib/money';
import { paging, parse, rowVersion, uuid } from '../lib/validate';
import { patchRow } from '../lib/rows';
import {
  REQUEST_STATUSES, checkPayment, handlePaystackEvent, historyEntry, issuePaymentLink, paymentPage, provisionBusiness,
  receiveRequest, startPayment, type RequestStatus,
} from '../services/requests';
import { AppError, badRequest, conflict, notFound } from '../errors';

/** A request signed more than this long ago is refused, so a captured one cannot be replayed later. */
const INTAKE_MAX_SKEW_MS = 5 * 60 * 1000;

const VIEW = { auth: 'staff', right: 'requests.view' } as const;
const MANAGE = { auth: 'staff', right: 'requests.manage' } as const;

/**
 * What staff may move a request to by hand, and from where. Approved is reached through
 * "approve" (it needs a fee), Awaiting Payment by sending the payment link, and Payment
 * Confirmed only by a payment verified with Paystack: nobody can set it.
 */
const MANUAL: Record<string, readonly RequestStatus[]> = {
  under_review: ['new', 'awaiting_client_response', 'approved', 'awaiting_payment', 'declined', 'withdrawn'],
  awaiting_client_response: ['new', 'under_review'],
  declined: ['new', 'under_review', 'awaiting_client_response', 'approved', 'awaiting_payment'],
  withdrawn: ['new', 'under_review', 'awaiting_client_response', 'approved', 'awaiting_payment'],
};
const APPROVABLE: readonly RequestStatus[] = ['new', 'under_review', 'awaiting_client_response', 'approved'];

const intakeBody = z.object({
  submissionId: z.string().regex(/^[\w-]{8,100}$/),
  source: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().max(50).optional(),
  businessName: z.string().trim().min(1).max(200),
  businessType: z.string().trim().max(100).optional(),
  productCount: z.string().trim().max(40).optional(),
  additionalInfo: z.string().trim().max(5000).optional(),
  audit: z.unknown().optional(),
});

const feeAmount = z.union([z.string(), z.number()]).transform((v) => String(v).trim());

export async function requestRoutes(app: FastifyInstance, deps: AppDeps) {
  const { config, paystack } = deps;

  // ── From outside: the website and Paystack ──────────────────────────────────
  // Both are checked by a signature over the exact bytes sent, so these two routes read the
  // body as text and parse it themselves, after the signature holds.
  await app.register(async (raw) => {
    raw.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));

    route(raw, 'POST', '/v1/intake/food-costing-requests', { auth: 'public' }, async (req, reply) => {
      if (!config.INTAKE_SECRET) throw new AppError(503, 'INTAKE_NOT_CONFIGURED', 'Requests from the website are not switched on');
      const body = typeof req.body === 'string' ? req.body : '';
      const timestamp = String(req.headers['x-egf-timestamp'] ?? '');
      const signature = String(req.headers['x-egf-signature'] ?? '');
      const expected = `sha256=${createHmac('sha256', config.INTAKE_SECRET).update(`${timestamp}.${body}`).digest('hex')}`;
      const age = Math.abs(Date.now() - Number(timestamp));
      if (!/^\d{10,16}$/.test(timestamp) || !(age <= INTAKE_MAX_SKEW_MS) || !safeEqual(signature, expected)) {
        throw new AppError(401, 'BAD_SIGNATURE', 'The request is not signed by the website');
      }
      let json: unknown;
      try { json = JSON.parse(body); } catch { throw badRequest('The request is not valid JSON'); }
      const input = parse(intakeBody, json);
      if (JSON.stringify(input.audit ?? null).length > 40_000) throw badRequest('The attached audit is too large', { audit: 'Too large' });
      const r = await receiveRequest(deps, input, json);
      return reply.code(r.duplicate ? 200 : 201).send({ id: r.id, reference: r.reference, status: r.status, duplicate: r.duplicate });
    });

    // Paystack has one notification address per account, and it is the website's. The website
    // passes on, untouched, every notification whose reference is one of ours; the signature
    // Paystack put on it is checked here with the same secret key.
    route(raw, 'POST', '/v1/hooks/paystack', { auth: 'public' }, async (req, reply) => {
      const sig = req.headers['x-paystack-signature'];
      const r = await handlePaystackEvent(deps, typeof req.body === 'string' ? req.body : '', typeof sig === 'string' ? sig : undefined);
      return reply.code(r.status).send({ received: r.status === 200, outcome: r.outcome });
    });
  });

  // ── The client's payment page ───────────────────────────────────────────────
  const payToken = z.object({ token: z.string().regex(/^[\w-]{20,100}$/) });

  route(app, 'GET', '/v1/pay/:token', { auth: 'public' }, async (req) => {
    const { token } = parse(payToken, req.params);
    const { reference } = parse(z.object({ reference: z.string().max(60).optional() }), req.query);
    return paymentPage(deps, token, reference);
  });

  route(app, 'POST', '/v1/pay/:token/start', { auth: 'public' }, async (req) => {
    const { token } = parse(payToken, req.params);
    const { authorizationUrl } = await startPayment(deps, token);
    return { authorizationUrl };
  });

  // ── Staff: the Requests section ─────────────────────────────────────────────
  route(app, 'GET', '/v1/requests', VIEW, async (req) => {
    const f = parse(paging.extend({ status: z.enum([...REQUEST_STATUSES, 'attention']).optional(), search: z.string().max(100).optional() }), req.query);
    return req.tx(async (q) => {
      const where: string[] = [];
      const params: unknown[] = [];
      if (f.status === 'attention') where.push('r.attention IS NOT NULL');
      else if (f.status) { params.push(f.status); where.push(`r.status = $${params.length}`); }
      if (f.search) {
        params.push(`%${f.search}%`);
        where.push(`(r.reference ILIKE $${params.length} OR r.business_name ILIKE $${params.length} OR r.contact_name ILIKE $${params.length} OR r.contact_email ILIKE $${params.length})`);
      }
      const cond = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const items = (
        await q.query(
          `SELECT r.id, r.reference, r.status, r.source, r.contact_name, r.contact_email, r.business_name, r.business_type, r.product_count,
                  r.fee_amount::float8 AS fee_amount, r.fee_currency, r.attention, r.business_id, r.received_at, r.updated_at
           FROM service_requests r ${cond} ORDER BY r.received_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, f.limit, f.offset])
      ).rows;
      const total = (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM service_requests r ${cond}`, params)).rows[0]!.n;
      const counts = Object.fromEntries(
        (await q.query<{ status: string; n: number }>('SELECT status, count(*)::int AS n FROM service_requests GROUP BY status')).rows.map((c) => [c.status, c.n]));
      const attention = (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM service_requests WHERE attention IS NOT NULL')).rows[0]!.n;
      // Money that reached Paystack under one of our references with no payment here to match it.
      const unmatched = (
        await q.query(`SELECT id, event, reference, outcome, detail, deliveries, received_at,
                              (payload #>> '{data,amount}')::float8 AS amount, payload #>> '{data,currency}' AS currency, payload #>> '{data,customer,email}' AS email
                       FROM paystack_events WHERE outcome IN ('unmatched', 'failed') AND resolved_at IS NULL ORDER BY received_at DESC LIMIT 50`)
      ).rows;
      return { items, total, counts, attention, unmatched, limit: f.limit, offset: f.offset };
    });
  });

  const one = z.object({ id: uuid });

  route(app, 'GET', '/v1/requests/:id', VIEW, async (req) => {
    const { id } = parse(one, req.params);
    return req.tx(async (q) => {
      const r = (
        await q.query(
          `SELECT r.id, r.reference, r.external_id, r.source, r.status, r.contact_name, r.contact_email, r.contact_phone, r.business_name,
                  r.business_type, r.product_count, r.additional_info, r.audit, r.fee_amount::float8 AS fee_amount, r.fee_currency,
                  (r.pay_token_hash IS NOT NULL) AS has_pay_link, r.status_note, r.internal_notes, r.history, r.business_id,
                  r.provisioning_error, r.provisioning_attempts, r.attention, r.received_at, r.updated_at, r.row_version,
                  b.business_name AS created_business_name, b.business_code, b.review_status
           FROM service_requests r LEFT JOIN businesses b ON b.id = r.business_id WHERE r.id = $1`, [id])
      ).rows[0];
      if (!r) throw notFound('Request');
      const payments = (
        await q.query(
          `SELECT id, reference, amount::float8 AS amount, currency, status, paid_amount::float8 AS paid_amount, paid_currency, channel, paid_at,
                  provider_status, flag_reason, last_checked_at, created_at
           FROM request_payments WHERE request_id = $1 ORDER BY created_at`, [id])
      ).rows;
      // The same person asking twice (a second visit to the form) is easy to miss in a list.
      const related = (
        await q.query(
          `SELECT id, reference, status, business_name, received_at FROM service_requests
           WHERE id <> $1 AND lower(contact_email) = lower($2) ORDER BY received_at DESC LIMIT 10`, [id, r.contact_email])
      ).rows;
      // Who made each change, by name.
      const staffIds = [...new Set((r.history as { by: string | null }[]).map((h) => h.by).filter(Boolean))];
      const names = staffIds.length
        ? Object.fromEntries((await q.query<{ id: string; full_name: string }>('SELECT id, full_name FROM staff_accounts WHERE id = ANY($1::uuid[])', [staffIds])).rows.map((s) => [s.id, s.full_name]))
        : {};
      const settings = (await q.query('SELECT default_fee_amount::float8 AS default_fee_amount, default_fee_currency FROM system_settings')).rows[0];
      return {
        ...r,
        history: (r.history as { by: string | null }[]).map((h) => ({ ...h, byName: h.by ? names[h.by] ?? 'A member of staff' : null })),
        payments, related,
        defaults: settings, paymentsConfigured: paystack.configured, currencies: PAYMENT_CURRENCIES,
      };
    });
  });

  // Corrections and internal notes. The client's own submission (`payload`) is never altered.
  route(app, 'PATCH', '/v1/requests/:id', MANAGE, async (req) => {
    const { id } = parse(one, req.params);
    const body = parse(
      z.object({
        rowVersion,
        contactName: z.string().trim().min(1).max(200).optional(),
        contactEmail: z.string().trim().email().max(254).optional(),
        contactPhone: z.string().trim().max(50).nullable().optional(),
        businessName: z.string().trim().min(1).max(200).optional(),
        internalNotes: z.string().max(5000).nullable().optional(),
      }),
      req.body,
    );
    return req.tx(async (q) => {
      const cur = (await q.query('SELECT business_id FROM service_requests WHERE id = $1', [id])).rows[0];
      if (!cur) throw notFound('Request');
      const details = [body.contactName, body.contactEmail, body.contactPhone, body.businessName].some((v) => v !== undefined);
      if (cur.business_id && details) throw conflict('The business has been created: change its details on the business itself', 'BUSINESS_EXISTS');
      const { before, after } = await patchRow(q, 'service_requests', id, body.rowVersion, {
        contact_name: body.contactName, contact_email: body.contactEmail, contact_phone: body.contactPhone,
        business_name: body.businessName, internal_notes: body.internalNotes,
      }, ['contact_name', 'contact_email', 'contact_phone', 'business_name', 'internal_notes']);
      const keys = ['contact_name', 'contact_email', 'contact_phone', 'business_name', 'internal_notes'] as const;
      const pick = (row: Record<string, unknown>) => Object.fromEntries(keys.filter((k) => before[k] !== after[k]).map((k) => [k, row[k]]));
      await audit(q, { ...req.auditActor(), action: 'request.update', entity: 'service_requests', entityId: id, before: pick(before), after: { reference: after.reference, ...pick(after) } });
      return { id, row_version: after.row_version };
    });
  });

  route(app, 'POST', '/v1/requests/:id/status', MANAGE, async (req) => {
    const { id } = parse(one, req.params);
    const body = parse(z.object({ rowVersion, to: z.enum(['under_review', 'awaiting_client_response', 'declined', 'withdrawn']), note: z.string().trim().max(1000).optional() }), req.body);
    if (body.to === 'declined' && !body.note) throw badRequest('Say why the request is declined', { note: 'Required' });
    return req.tx(async (q) => {
      const r = (await q.query('SELECT * FROM service_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!r) throw notFound('Request');
      if (r.row_version !== body.rowVersion) throw conflict('This record was changed by someone else. Reload and try again.', 'STALE_VERSION');
      if (!MANUAL[body.to]!.includes(r.status)) {
        throw conflict(`A request that is ${r.status.replace(/_/g, ' ')} cannot be moved to ${body.to.replace(/_/g, ' ')}`, 'INVALID_TRANSITION');
      }
      // Leaving the payment stage ends the client's link, so nothing more can be paid against it.
      const after = (
        await q.query(
          `UPDATE service_requests SET status = $2, status_note = $3, history = history || $4::jsonb,
                  pay_token_hash = CASE WHEN $2 IN ('declined', 'withdrawn', 'under_review') THEN NULL ELSE pay_token_hash END
           WHERE id = $1 RETURNING id, status, row_version`,
          [id, body.to, body.note ?? null, historyEntry(r.status, body.to, req.auditActor().actorId, body.note)])
      ).rows[0];
      await audit(q, { ...req.auditActor(), action: `request.${body.to}`, entity: 'service_requests', entityId: id, before: { status: r.status }, after: { reference: r.reference, status: body.to, note: body.note ?? null } });
      return after;
    });
  });

  // Approval sets what the client will pay. It does not create a business: that happens only
  // once the payment is verified.
  route(app, 'POST', '/v1/requests/:id/approve', MANAGE, async (req) => {
    const { id } = parse(one, req.params);
    const body = parse(z.object({ rowVersion, feeAmount, feeCurrency: z.enum(PAYMENT_CURRENCIES), note: z.string().trim().max(1000).optional() }), req.body);
    const minor = toMinor(body.feeAmount);
    if (!minor) throw badRequest('Enter the fee as an amount above zero, such as 250000 or 250000.50', { feeAmount: 'Not a valid amount' });
    return req.tx(async (q) => {
      const r = (await q.query('SELECT * FROM service_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!r) throw notFound('Request');
      if (r.row_version !== body.rowVersion) throw conflict('This record was changed by someone else. Reload and try again.', 'STALE_VERSION');
      if (!APPROVABLE.includes(r.status)) {
        throw conflict(
          r.status === 'awaiting_payment'
            ? 'The payment link has been sent. Move the request back to Under Review to change the fee.'
            : `A request that is ${r.status.replace(/_/g, ' ')} cannot be approved`,
          'INVALID_TRANSITION');
      }
      const after = (
        await q.query(
          `UPDATE service_requests SET status = 'approved', fee_amount = $2, fee_currency = $3, status_note = $4, history = history || $5::jsonb
           WHERE id = $1 RETURNING id, status, row_version`,
          [id, minor, body.feeCurrency, body.note ?? null, historyEntry(r.status, 'approved', req.auditActor().actorId, body.note)])
      ).rows[0];
      await audit(q, {
        ...req.auditActor(), action: 'request.approved', entity: 'service_requests', entityId: id,
        before: { status: r.status, fee_amount: r.fee_amount, fee_currency: r.fee_currency },
        after: { reference: r.reference, status: 'approved', fee_amount: minor, fee_currency: body.feeCurrency },
      });
      return after;
    });
  });

  // Sends the client the payment link (again, if asked: the earlier link then stops working).
  route(app, 'POST', '/v1/requests/:id/payment-link', MANAGE, async (req) => {
    const { id } = parse(one, req.params);
    if (!paystack.configured) throw new AppError(409, 'PAYMENTS_NOT_CONFIGURED', 'Paystack is not connected yet, so no payment link can be issued. Ask the Super Admin to set PAYSTACK_SECRET_KEY.');
    return req.tx(async (q) => {
      const r = (await q.query('SELECT * FROM service_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!r) throw notFound('Request');
      if (!['approved', 'awaiting_payment'].includes(r.status) || r.fee_amount === null) {
        throw conflict('Only an approved request can be sent a payment link', 'INVALID_TRANSITION');
      }
      const link = await issuePaymentLink(q, deps, r);
      if (r.status === 'approved') {
        await q.query(`UPDATE service_requests SET status = 'awaiting_payment', status_note = NULL, history = history || $2::jsonb WHERE id = $1`,
          [id, historyEntry('approved', 'awaiting_payment', req.auditActor().actorId, 'Payment link sent')]);
      }
      await audit(q, { ...req.auditActor(), action: 'request.payment_link', entity: 'service_requests', entityId: id, after: { reference: r.reference, emailDelivered: link.emailDelivered, resent: r.status === 'awaiting_payment' } });
      const row = (await q.query('SELECT status, row_version FROM service_requests WHERE id = $1', [id])).rows[0];
      // Staff always get the link: a client who lost the email can be sent it another way.
      return { ...row, ...link };
    });
  });

  // "Check with Paystack": asks about every attempt that is not settled, there and then.
  route(app, 'POST', '/v1/requests/:id/check-payment', MANAGE, async (req) => {
    const { id } = parse(one, req.params);
    const refs = await req.tx(async (q) => {
      if (!(await q.query('SELECT 1 FROM service_requests WHERE id = $1', [id])).rows[0]) throw notFound('Request');
      return (await q.query<{ reference: string }>(`SELECT reference FROM request_payments WHERE request_id = $1 AND status IN ('initialised', 'abandoned', 'failed') AND provider_status IS DISTINCT FROM 'not_started' ORDER BY created_at`, [id])).rows;
    });
    const results = [];
    for (const p of refs) results.push({ reference: p.reference, ...(await checkPayment(deps, p.reference, 'staff')) });
    return { checked: results.length, results };
  });

  // Tries again to create the business for a request that is paid. Never asks the client to pay again.
  route(app, 'POST', '/v1/requests/:id/provision', MANAGE, async (req) => {
    const { id } = parse(one, req.params);
    const r = await req.tx(async (q) => (await q.query('SELECT status, business_id FROM service_requests WHERE id = $1', [id])).rows[0]);
    if (!r) throw notFound('Request');
    if (r.status !== 'payment_confirmed') throw conflict('A business is created only once the payment is confirmed', 'NOT_PAID');
    const a = req.auditActor();
    const result = await provisionBusiness(deps, id, { actorId: a.actorId, ip: a.ip });
    if (!result.businessId) throw new AppError(409, 'PROVISIONING_FAILED', ('error' in result && result.error) || 'The business account could not be created');
    return result;
  });

  // A notification nobody could match: closed with a note once someone has dealt with it.
  route(app, 'POST', '/v1/payment-events/:id/resolve', MANAGE, async (req) => {
    const { id } = parse(one, req.params);
    const body = parse(z.object({ note: z.string().trim().min(3).max(1000) }), req.body);
    return req.tx(async (q) => {
      const e = (await q.query(`UPDATE paystack_events SET resolved_at = now(), resolved_by = $2, resolution = $3, updated_at = now() WHERE id = $1 AND resolved_at IS NULL RETURNING id, reference`,
        [id, req.auditActor().actorId, body.note])).rows[0];
      if (!e) throw notFound('Payment notification');
      await audit(q, { ...req.auditActor(), action: 'payment.resolved', entity: 'paystack_events', entityId: id, after: { reference: e.reference, note: body.note } });
      return e;
    });
  });

  // ── Settings: Business ID format, default fee, default costing currency ─────
  const currencyCode = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).refine((c) => Intl.supportedValuesOf('currency').includes(c), 'Unknown currency code');

  const readSettings = async (q: import('../db/types').Queryable) => {
    const s = (await q.query(
      `SELECT code_enabled, code_prefix, code_separator, code_digits, code_next::float8 AS code_next, default_fee_amount::float8 AS default_fee_amount,
              default_fee_currency, default_costing_currency, updated_at,
              (SELECT count(*)::int FROM businesses WHERE business_code IS NULL) AS without_code
       FROM system_settings`)).rows[0];
    return {
      ...s,
      // The next ID as it would be issued now (a number already in use is skipped when the time comes).
      next_code: s.code_enabled ? `${s.code_prefix}${s.code_separator}${String(s.code_next).padStart(s.code_digits, '0')}` : null,
      paymentCurrencies: PAYMENT_CURRENCIES,
      paymentsConfigured: paystack.configured,
      intakeConfigured: !!config.INTAKE_SECRET,
    };
  };

  route(app, 'GET', '/v1/settings', { auth: 'staff', roles: ['super_admin', 'admin'] }, async (req) => req.tx(readSettings));

  route(app, 'PUT', '/v1/settings', { auth: 'staff', roles: ['super_admin'] }, async (req) => {
    requireStaff(req);
    const body = parse(
      z.object({
        codeEnabled: z.boolean().optional(),
        codePrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{0,8}$/, 'Up to 8 letters and digits').optional(),
        codeSeparator: z.enum(['', '-', '/', '.']).optional(),
        codeDigits: z.number().int().min(1).max(8).optional(),
        codeNext: z.number().int().min(1).max(99_999_999).optional(),
        defaultFeeAmount: feeAmount.nullable().optional(),
        defaultFeeCurrency: z.enum(PAYMENT_CURRENCIES).optional(),
        defaultCostingCurrency: currencyCode.optional(),
      }),
      req.body,
    );
    let fee: number | null | undefined;
    if (body.defaultFeeAmount !== undefined) {
      fee = body.defaultFeeAmount === null || body.defaultFeeAmount === '' ? null : toMinor(body.defaultFeeAmount);
      if (body.defaultFeeAmount && !fee) throw badRequest('Enter the fee as an amount above zero', { defaultFeeAmount: 'Not a valid amount' });
    }
    return req.tx(async (q) => {
      const before = (await q.query('SELECT * FROM system_settings FOR UPDATE')).rows[0];
      const next = {
        code_enabled: body.codeEnabled ?? before.code_enabled,
        code_prefix: body.codePrefix ?? before.code_prefix,
        code_separator: body.codeSeparator ?? before.code_separator,
        code_digits: body.codeDigits ?? before.code_digits,
        code_next: body.codeNext ?? Number(before.code_next),
        default_fee_amount: fee === undefined ? before.default_fee_amount : fee,
        default_fee_currency: body.defaultFeeCurrency ?? before.default_fee_currency,
        default_costing_currency: body.defaultCostingCurrency ?? before.default_costing_currency,
      };
      if (String(next.code_next).length > next.code_digits) {
        throw badRequest('The next number has more digits than the format allows', { codeNext: `Needs at least ${String(next.code_next).length} digits` });
      }
      // Only the format changes. IDs already given to businesses are left exactly as they are.
      await q.query(
        `UPDATE system_settings SET code_enabled = $1, code_prefix = $2, code_separator = $3, code_digits = $4, code_next = $5,
                default_fee_amount = $6, default_fee_currency = $7, default_costing_currency = $8, updated_by = $9, updated_at = now()`,
        [...Object.values(next), req.auditActor().actorId]);
      const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => String(before[k]) !== String(v)));
      if (Object.keys(changed).length) {
        await audit(q, { ...req.auditActor(), action: 'settings.update', entity: 'system_settings', before: Object.fromEntries(Object.keys(changed).map((k) => [k, before[k]])), after: changed });
      }
      return readSettings(q);
    });
  });

  // Gives an ID, in the current format, to each business that has none (those created before
  // the format was switched on), oldest first. A business that has an ID keeps it.
  route(app, 'POST', '/v1/settings/business-ids/assign', { auth: 'staff', roles: ['super_admin'] }, async (req) =>
    req.tx(async (q) => {
      const s = (await q.query('SELECT code_enabled FROM system_settings')).rows[0];
      if (!s.code_enabled) throw conflict('Switch the Business ID format on first', 'CODES_OFF');
      const rows = (await q.query<{ id: string }>('SELECT id FROM businesses WHERE business_code IS NULL ORDER BY created_at, id')).rows;
      for (const b of rows) await q.query('UPDATE businesses SET business_code = app.next_business_code() WHERE id = $1 AND business_code IS NULL', [b.id]);
      if (rows.length) await audit(q, { ...req.auditActor(), action: 'settings.assign_business_ids', entity: 'businesses', after: { assigned: rows.length } });
      return { assigned: rows.length, settings: await readSettings(q) };
    }));
}
