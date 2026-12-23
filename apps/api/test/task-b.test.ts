import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, teardown, type Harness } from './helpers';
import { withContext } from '../src/db/context';
import { PaystackUnavailable, parseVerification, PaystackClient, type Paystack, type PaystackVerification } from '../src/lib/paystack';
import { checkPayment, provisionBusiness, reconcileRequests } from '../src/services/requests';
import { toMinor, formatMinor } from '../src/lib/money';

/**
 * Development task B: a food costing request comes straight from the website, is reviewed and
 * approved, paid through Paystack, verified, and becomes a business waiting for review.
 */
const INTAKE_SECRET = 'intake-secret-for-tests-0123456789abcdef';
const PAYSTACK_KEY = 'sk_test_0123456789abcdef';

/** Paystack as the tests need it: what it "holds" for each reference is set by the test. */
class FakePaystack implements Paystack {
  configured = true;
  started: { reference: string; amount: number; currency: string; email: string; callbackUrl: string }[] = [];
  held = new Map<string, Partial<PaystackVerification>>();
  down = false;
  failStart = false;
  verifyCalls = 0;
  async initialize(i: { email: string; amount: number; currency: string; reference: string; callbackUrl: string }) {
    if (this.failStart) throw new PaystackUnavailable('down');
    this.started.push(i);
    this.held.set(i.reference, { status: 'abandoned', amount: i.amount, currency: i.currency });
    return { authorizationUrl: `https://checkout.paystack.test/${i.reference}` };
  }
  async verify(reference: string) {
    this.verifyCalls++;
    if (this.down) throw new PaystackUnavailable('Paystack could not be reached');
    const h = this.held.get(reference);
    if (!h) return null;
    return { status: 'abandoned', amount: 0, currency: 'NGN', reference, channel: 'card', paidAt: null, raw: { reference, ...h }, ...h } as PaystackVerification;
  }
  /** The client pays in full, in the right currency, unless the test says otherwise. */
  pay(reference: string, over: Partial<PaystackVerification> = {}) {
    const h = this.held.get(reference)!;
    this.held.set(reference, { ...h, status: 'success', paidAt: '2026-12-24T10:00:00.000Z', ...over });
  }
  validSignature(raw: string, sig: string | undefined) {
    return sig === createHmac('sha512', PAYSTACK_KEY).update(raw).digest('hex');
  }
}

describe('task B: website request, payment and business creation', () => {
  let h: Harness;
  let paystack: FakePaystack;
  let admin: { id: string; token: string };
  let op: { id: string; token: string };

  const submission = (over: Record<string, unknown> = {}) => ({
    submissionId: randomUUID(), source: 'food_costing_service', name: 'Ada Obi', email: `ada-${randomUUID().slice(0, 8)}@kitchen.test`,
    phone: '+234 800 000 0000', businessName: 'Ada’s Kitchen', businessType: 'Full-Service Restaurant', productCount: '26–50',
    additionalInfo: 'We want to price a new menu.', ...over,
  });
  const send = (body: unknown, opts: { secret?: string; at?: number } = {}) => {
    const raw = JSON.stringify(body);
    const ts = String(opts.at ?? Date.now());
    const sig = `sha256=${createHmac('sha256', opts.secret ?? INTAKE_SECRET).update(`${ts}.${raw}`).digest('hex')}`;
    return h.call('POST', '/v1/intake/food-costing-requests', { payload: raw, headers: { 'content-type': 'application/json', 'x-egf-timestamp': ts, 'x-egf-signature': sig } });
  };
  const hook = (body: unknown, sign = true) => {
    const raw = JSON.stringify(body);
    return h.call('POST', '/v1/hooks/paystack', {
      payload: raw,
      headers: { 'content-type': 'application/json', ...(sign ? { 'x-paystack-signature': createHmac('sha512', PAYSTACK_KEY).update(raw).digest('hex') } : {}) },
    });
  };
  const charge = (reference: string, extra: Record<string, unknown> = {}) => ({ event: 'charge.success', data: { reference, amount: 25_000_000, currency: 'NGN', customer: { email: 'x@y.test' }, ...extra } });
  const get = (id: string, token = h.superToken) => h.call('GET', `/v1/requests/${id}`, { token }).then((r) => r.body);
  const sys = <T>(fn: (q: any) => Promise<T>) => withContext(h.db, { role: 'super_admin', actorId: null, businessId: null }, fn);

  /** A request taken as far as a payment link, with the client's first checkout started. */
  async function toCheckout(over: Record<string, unknown> = {}, fee = '250000') {
    const body = submission(over);
    const made = await send(body);
    const id = made.body.id as string;
    let r = await get(id);
    expect((await h.call('POST', `/v1/requests/${id}/approve`, { token: h.superToken, body: { rowVersion: r.row_version, feeAmount: fee, feeCurrency: 'NGN' } })).status).toBe(200);
    const link = await h.call('POST', `/v1/requests/${id}/payment-link`, { token: h.superToken });
    expect(link.status).toBe(200);
    const token = (link.body.url as string).split('/pay/')[1]!;
    const start = await h.call('POST', `/v1/pay/${token}/start`);
    expect(start.status).toBe(200);
    r = await get(id);
    const payRef = r.payments.at(-1).reference as string;
    return { id, token, payRef, body, reference: r.reference as string };
  }

  beforeAll(async () => {
    paystack = new FakePaystack();
    h = await setup({ env: { INTAKE_SECRET, PAYSTACK_SECRET_KEY: PAYSTACK_KEY, APP_BASE_URL: 'https://app.test' }, paystack, mailDelivers: true });
    admin = await h.createStaff('admin', 'req-admin@staff.test');
    op = await h.createStaff('consultant', 'req-op@staff.test');
  }, 120_000);
  afterAll(() => teardown(h));

  describe('the request arrives from the website', () => {
    it('is saved with a unique reference, acknowledged, and announced to staff', async () => {
      const body = submission({ audit: { total: 41, max: 75, position: 'Needs attention' } });
      const r = await send(body);
      expect(r.status).toBe(201);
      expect(r.body.reference).toMatch(/^FCR-\d{5}$/);
      expect(r.body.status).toBe('new');
      const saved = await get(r.body.id);
      expect(saved).toMatchObject({ status: 'new', contact_name: 'Ada Obi', business_name: 'Ada’s Kitchen', business_type: 'Full-Service Restaurant', product_count: '26–50', business_id: null });
      expect(saved.audit.total).toBe(41);
      expect(saved.history).toHaveLength(1);
      // The client is told the reference; staff who handle requests are told a request arrived.
      expect(h.mailer.outbox.find((m) => m.to === body.email && m.template === 'request_received')!.text).toContain(r.body.reference);
      const notes = await h.call('GET', '/v1/notifications', { token: admin.token });
      expect(notes.body.items.some((n: any) => n.event === 'request_received' && n.payload.requestId === r.body.id)).toBe(true);
      // No business is created by a request arriving.
      expect((await h.call('GET', '/v1/businesses', { token: h.superToken })).body.items.find((b: any) => b.business_name === 'Ada’s Kitchen')).toBeUndefined();
    });

    it('the same request sent again is the same request, not a second one', async () => {
      const body = submission();
      const first = await send(body);
      const again = await send(body);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ id: first.body.id, reference: first.body.reference, duplicate: true });
      const n = await sys(async (q) => (await q.query('SELECT count(*)::int AS n FROM service_requests WHERE external_id = $1', [body.submissionId])).rows[0].n);
      expect(n).toBe(1);
      expect(h.mailer.outbox.filter((m) => m.to === body.email && m.template === 'request_received')).toHaveLength(1);
    });

    it('is refused without the website’s signature, with a stale one, or when it is incomplete', async () => {
      expect((await send(submission(), { secret: 'x'.repeat(40) })).status).toBe(401);
      expect((await send(submission(), { at: Date.now() - 10 * 60 * 1000 })).status).toBe(401);
      expect((await h.call('POST', '/v1/intake/food-costing-requests', { body: submission() })).status).toBe(401);
      const bad = await send(submission({ email: 'not-an-email' }));
      expect(bad.status).toBe(400);
      expect(bad.body.fields.email).toBeTruthy();
    });
  });

  describe('the Requests section', () => {
    it('is open to those with the right, and closed to the rest', async () => {
      const made = await send(submission());
      expect((await h.call('GET', '/v1/requests', { token: admin.token })).status).toBe(200);
      const denied = await h.call('GET', '/v1/requests', { token: op.token });
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('RIGHT_OFF');
      expect((await h.call('GET', `/v1/requests/${made.body.id}`, { token: op.token })).status).toBe(403);
      expect((await h.call('GET', '/v1/requests')).status).toBe(401);
      // The Super Admin can let Operators see requests without letting them handle them.
      await h.call('PUT', '/v1/role-rights', { token: h.superToken, body: { role: 'consultant', right: 'requests.view', allowed: true } });
      expect((await h.call('GET', '/v1/requests', { token: op.token })).status).toBe(200);
      const r = await get(made.body.id, op.token);
      expect((await h.call('POST', `/v1/requests/${made.body.id}/status`, { token: op.token, body: { rowVersion: r.row_version, to: 'under_review' } })).status).toBe(403);
      await h.call('PUT', '/v1/role-rights', { token: h.superToken, body: { role: 'consultant', right: 'requests.view', allowed: false } });
    });

    it('lists requests with counts by status, and finds them by reference or name', async () => {
      const made = await send(submission({ businessName: 'Findable Bakery' }));
      const list = await h.call('GET', '/v1/requests?status=new', { token: admin.token });
      expect(list.body.counts.new).toBeGreaterThan(0);
      expect(list.body.items.every((i: any) => i.status === 'new')).toBe(true);
      expect((await h.call('GET', `/v1/requests?search=${made.body.reference}`, { token: admin.token })).body.items.map((i: any) => i.id)).toEqual([made.body.id]);
      expect((await h.call('GET', '/v1/requests?search=findable', { token: admin.token })).body.items.map((i: any) => i.id)).toEqual([made.body.id]);
    });

    it('moves a request through review, keeps its history, and refuses steps that skip the process', async () => {
      const made = await send(submission());
      const id = made.body.id;
      const step = async (to: string, note?: string) => {
        const r = await get(id);
        return h.call('POST', `/v1/requests/${id}/status`, { token: admin.token, body: { rowVersion: r.row_version, to, note } });
      };
      expect((await step('under_review')).status).toBe(200);
      expect((await step('awaiting_client_response', 'Asked for the menu')).status).toBe(200);
      expect((await step('under_review')).status).toBe(200);
      // A decline needs its reason; a payment link needs an approval first.
      expect((await step('declined')).status).toBe(400);
      expect((await h.call('POST', `/v1/requests/${id}/payment-link`, { token: admin.token })).status).toBe(409);
      expect((await step('declined', 'Outside what the service covers')).status).toBe(200);
      const r = await get(id);
      expect(r.status).toBe('declined');
      expect(r.history.map((x: any) => x.to)).toEqual(['new', 'under_review', 'awaiting_client_response', 'under_review', 'declined']);
      expect(r.history.at(-1)).toMatchObject({ note: 'Outside what the service covers', by: admin.id });
      // Declined is not approvable until it is reopened.
      expect((await h.call('POST', `/v1/requests/${id}/approve`, { token: admin.token, body: { rowVersion: r.row_version, feeAmount: '1000', feeCurrency: 'NGN' } })).status).toBe(409);
      // Nobody can set Payment Confirmed by hand.
      expect((await h.call('POST', `/v1/requests/${id}/status`, { token: h.superToken, body: { rowVersion: r.row_version, to: 'payment_confirmed' } })).status).toBe(400);
      // A stale screen does not overwrite someone else's change.
      expect((await h.call('POST', `/v1/requests/${id}/status`, { token: admin.token, body: { rowVersion: r.row_version - 1, to: 'under_review' } })).body.code).toBe('STALE_VERSION');
    });
  });

  describe('approval and the payment link', () => {
    it('approval sets the fee and creates no business; the link goes to the client', async () => {
      const body = submission();
      const made = await send(body);
      const id = made.body.id;
      let r = await get(id);
      expect((await h.call('POST', `/v1/requests/${id}/approve`, { token: admin.token, body: { rowVersion: r.row_version, feeAmount: '0', feeCurrency: 'NGN' } })).status).toBe(400);
      expect((await h.call('POST', `/v1/requests/${id}/approve`, { token: admin.token, body: { rowVersion: r.row_version, feeAmount: '250000.50', feeCurrency: 'NGN' } })).status).toBe(200);
      r = await get(id);
      expect(r).toMatchObject({ status: 'approved', fee_amount: 25_000_050, fee_currency: 'NGN', business_id: null, has_pay_link: false });

      const link = await h.call('POST', `/v1/requests/${id}/payment-link`, { token: admin.token });
      expect(link.body).toMatchObject({ status: 'awaiting_payment', emailDelivered: true, sentTo: body.email });
      expect(link.body.url).toMatch(/^https:\/\/app\.test\/pay\/[\w-]{20,}$/);
      const mail = h.mailer.outbox.find((m) => m.to === body.email && m.template === 'request_payment_link')!;
      expect(mail.text).toContain(link.body.url);
      expect(mail.text).toContain('NGN 250,000.50');

      // The page shows the client what they owe and nothing internal.
      const token = link.body.url.split('/pay/')[1];
      const page = await h.call('GET', `/v1/pay/${token}`);
      expect(page.body).toEqual({ reference: r.reference, businessName: body.businessName, contactName: 'Ada Obi', amount: 25_000_050, currency: 'NGN', state: 'due', lastAttempt: null, paymentsAvailable: true });
      expect((await h.call('GET', `/v1/pay/${'x'.repeat(43)}`)).status).toBe(404);

      // Sending the link again ends the first one.
      const second = await h.call('POST', `/v1/requests/${id}/payment-link`, { token: admin.token });
      expect((await h.call('GET', `/v1/pay/${token}`)).status).toBe(404);
      expect((await h.call('GET', `/v1/pay/${second.body.url.split('/pay/')[1]}`)).status).toBe(200);
    });

    it('a declined or withdrawn request can no longer be paid', async () => {
      const c = await toCheckout();
      const r = await get(c.id);
      expect((await h.call('POST', `/v1/requests/${c.id}/status`, { token: admin.token, body: { rowVersion: r.row_version, to: 'withdrawn', note: 'Client changed their mind' } })).status).toBe(200);
      expect((await h.call('GET', `/v1/pay/${c.token}`)).status).toBe(404);
      expect((await h.call('POST', `/v1/pay/${c.token}/start`)).status).toBe(404);
    });
  });

  describe('payment, verification and the business account', () => {
    it('the whole journey: paid, verified, business created with Pending Review, then reviewed', async () => {
      const c = await toCheckout({ businessName: 'Journey Grill', name: 'Bola Ade' });
      // The checkout was opened for this request's own reference, amount and currency.
      const started = paystack.started.at(-1)!;
      expect(started).toMatchObject({ reference: `${c.reference}-1`, amount: 25_000_000, currency: 'NGN', email: c.body.email, callbackUrl: `https://app.test/pay/${c.token}` });

      // Coming back from Paystack without having paid changes nothing, whatever the address says.
      const early = await h.call('GET', `/v1/pay/${c.token}?reference=${c.payRef}`);
      expect(early.body).toMatchObject({ state: 'due', lastAttempt: 'pending' });
      expect((await get(c.id)).status).toBe('awaiting_payment');

      paystack.pay(c.payRef);
      const done = await hook(charge(c.payRef));
      expect(done.status).toBe(200);
      expect(done.body.outcome).toBe('processed');

      const r = await get(c.id);
      expect(r.status).toBe('payment_confirmed');
      expect(r.history.at(-1)).toMatchObject({ from: 'awaiting_payment', to: 'payment_confirmed' });
      expect(r.payments).toHaveLength(1);
      expect(r.payments[0]).toMatchObject({ reference: c.payRef, status: 'success', paid_amount: 25_000_000, paid_currency: 'NGN' });
      expect(r.business_id).toBeTruthy();
      expect(r.review_status).toBe('pending_review');
      expect(r.attention).toBeNull();
      expect(h.mailer.outbox.some((m) => m.to === c.body.email && m.template === 'request_payment_confirmed')).toBe(true);

      // The business is in the ordinary Businesses list, made from what the client sent.
      const listed = (await h.call('GET', '/v1/businesses', { token: admin.token })).body.items.find((b: any) => b.id === r.business_id);
      expect(listed).toMatchObject({ business_name: 'Journey Grill', client_name: 'Bola Ade', review_status: 'pending_review', currency: 'NGN' });
      const b = (await h.call('GET', `/v1/businesses/${r.business_id}`, { token: admin.token })).body;
      expect(b).toMatchObject({ contact_email: c.body.email, contact_phone: '+234 800 000 0000', engagement_status: 'new_client', workspace_status: 'pending', source_request_id: c.id });
      expect(b.clientAccount).toMatchObject({ email: c.body.email, status: 'invited' });
      // Request, payment and business can each be traced from the other.
      expect(b.sourceRequest).toMatchObject({ id: c.id, reference: c.reference, payment_reference: c.payRef, paid_amount: 25_000_000 });
      expect(b.internal_notes).toContain(c.reference);
      expect(b.internal_notes).toContain('Full-Service Restaurant');

      // The client's page now says paid, and cannot start another payment.
      expect((await h.call('GET', `/v1/pay/${c.token}`)).body.state).toBe('paid');
      expect((await h.call('POST', `/v1/pay/${c.token}/start`)).body.code).toBe('ALREADY_PAID');

      // Review: correct a detail, add a note, confirm a different costing currency, mark reviewed.
      const patched = await h.call('PATCH', `/v1/businesses/${b.id}`, { token: admin.token, body: { rowVersion: b.row_version, regNumber: 'RC-1', internalNotes: `${b.internal_notes}\nChecked by phone.` } });
      expect(patched.status).toBe(200);
      expect((await h.call('POST', `/v1/businesses/${b.id}/review`, { token: op.token, body: { rowVersion: patched.body.row_version, currency: 'GHS' } })).status).toBeGreaterThanOrEqual(403);
      const reviewed = await h.call('POST', `/v1/businesses/${b.id}/review`, { token: admin.token, body: { rowVersion: patched.body.row_version, currency: 'GHS' } });
      expect(reviewed.status).toBe(200);
      expect(reviewed.body).toMatchObject({ review_status: 'reviewed', currency: 'GHS', reviewed_by: admin.id });
      expect((await h.call('POST', `/v1/businesses/${b.id}/review`, { token: admin.token, body: { rowVersion: reviewed.body.row_version, currency: 'GHS' } })).status).toBe(409);
    });

    it('the same notification, again and again, changes nothing more', async () => {
      const c = await toCheckout({ businessName: 'Repeat Cafe' });
      paystack.pay(c.payRef);
      const event = charge(c.payRef);
      const [a, b2] = await Promise.all([hook(event), hook(event)]);
      expect([a.status, b2.status]).toEqual([200, 200]);
      for (let i = 0; i < 3; i++) expect((await hook(event)).status).toBe(200);
      // And the client's return, and the timer, on top.
      await h.call('GET', `/v1/pay/${c.token}?reference=${c.payRef}`);
      await reconcileRequests(h.deps, { minAgeSeconds: 0, retryAfterSeconds: 0 });

      const r = await get(c.id);
      expect(r.status).toBe('payment_confirmed');
      expect(r.payments).toHaveLength(1);
      expect(r.history.filter((x: any) => x.to === 'payment_confirmed')).toHaveLength(1);
      const counts = await sys(async (q) => ({
        businesses: (await q.query('SELECT count(*)::int AS n FROM businesses WHERE source_request_id = $1', [c.id])).rows[0].n,
        accounts: (await q.query('SELECT count(*)::int AS n FROM client_accounts WHERE lower(email) = lower($1)', [c.body.email])).rows[0].n,
        events: (await q.query('SELECT count(*)::int AS n, max(deliveries)::int AS deliveries FROM paystack_events WHERE reference = $1', [c.payRef])).rows[0],
      }));
      expect(counts.businesses).toBe(1);
      expect(counts.accounts).toBe(1);
      expect(counts.events).toMatchObject({ n: 1, deliveries: 5 });
      expect(h.mailer.outbox.filter((m) => m.to === c.body.email && m.template === 'request_payment_confirmed')).toHaveLength(1);
      // The database itself refuses a second business for one request.
      await expect(sys((q) => q.query(
        `INSERT INTO businesses (client_name, business_name, contact_email, source_request_id) VALUES ('x', 'y', 'z@z.test', $1)`, [c.id]))).rejects.toThrow();
    });

    it('a redirect or message alone never confirms a payment', async () => {
      const c = await toCheckout();
      // The address says success; Paystack does not.
      const page = await h.call('GET', `/v1/pay/${c.token}?reference=${c.payRef}&status=success`);
      expect(page.body.state).toBe('due');
      // A reference that is not this request's is not even looked at.
      const before = paystack.verifyCalls;
      await h.call('GET', `/v1/pay/${c.token}?reference=FCR-99999-1`);
      expect(paystack.verifyCalls).toBe(before);
      // A notification without Paystack's signature is refused; one that is signed but untrue is not believed.
      expect((await hook(charge(c.payRef), false)).status).toBe(401);
      expect((await hook(charge(c.payRef))).status).toBe(200);
      const r = await get(c.id);
      expect(r.status).toBe('awaiting_payment');
      expect(r.business_id).toBeNull();
    });

    it('a wrong amount or currency is kept and flagged, and confirms nothing', async () => {
      const short = await toCheckout({ businessName: 'Short Pay' });
      paystack.pay(short.payRef, { amount: 24_999_999 });
      expect((await hook(charge(short.payRef))).status).toBe(200);
      let r = await get(short.id);
      expect(r.status).toBe('awaiting_payment');
      expect(r.business_id).toBeNull();
      expect(r.payments[0]).toMatchObject({ status: 'flagged', paid_amount: 24_999_999 });
      expect(r.payments[0].flag_reason).toContain('NGN 249,999.99 was paid where NGN 250,000.00 was due');
      expect(r.attention).toContain(short.payRef);
      expect((await h.call('GET', '/v1/requests?status=attention', { token: admin.token })).body.items.map((i: any) => i.id)).toContain(short.id);
      const notes = await h.call('GET', '/v1/notifications', { token: admin.token });
      expect(notes.body.items.some((n: any) => n.event === 'request_attention' && n.payload.requestId === short.id)).toBe(true);

      const wrong = await toCheckout({ businessName: 'Wrong Currency' });
      paystack.pay(wrong.payRef, { currency: 'USD' });
      await hook(charge(wrong.payRef));
      r = await get(wrong.id);
      expect(r.status).toBe('awaiting_payment');
      expect(r.payments[0].flag_reason).toContain('paid in USD, not NGN');
    });

    it('a payment for a request that is no longer approved is kept and flagged', async () => {
      const c = await toCheckout({ businessName: 'Late Payer' });
      const r0 = await get(c.id);
      await h.call('POST', `/v1/requests/${c.id}/status`, { token: admin.token, body: { rowVersion: r0.row_version, to: 'declined', note: 'Declined after all' } });
      paystack.pay(c.payRef);
      await hook(charge(c.payRef));
      const r = await get(c.id);
      expect(r.status).toBe('declined');
      expect(r.business_id).toBeNull();
      expect(r.payments[0]).toMatchObject({ status: 'flagged', paid_amount: 25_000_000 });
      expect(r.payments[0].flag_reason).toContain('the request is declined');
    });

    it('a payment that matches no request is recorded and flagged for someone to resolve', async () => {
      const r = await hook(charge('FCR-88888-1'));
      expect(r.status).toBe(200);
      expect(r.body.outcome).toBe('unmatched');
      await hook(charge('FCR-88888-1'));
      const list = await h.call('GET', '/v1/requests', { token: admin.token });
      const open = list.body.unmatched.filter((e: any) => e.reference === 'FCR-88888-1');
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ outcome: 'unmatched', deliveries: 2, amount: 25_000_000, currency: 'NGN' });
      const notes = await h.call('GET', '/v1/notifications', { token: admin.token });
      expect(notes.body.items.filter((n: any) => n.event === 'payment_unmatched' && n.payload.summary.includes('FCR-88888-1'))).toHaveLength(1);
      expect((await h.call('POST', `/v1/payment-events/${open[0].id}/resolve`, { token: admin.token, body: { note: 'Refunded in the Paystack dashboard' } })).status).toBe(200);
      expect((await h.call('GET', '/v1/requests', { token: admin.token })).body.unmatched.some((e: any) => e.reference === 'FCR-88888-1')).toBe(false);
    });

    it('when Paystack cannot be reached nothing is concluded, and the timer settles it later', async () => {
      const c = await toCheckout({ businessName: 'Outage Eatery' });
      paystack.pay(c.payRef);
      paystack.down = true;
      // The notification is answered with an error, so it is sent again.
      expect((await hook(charge(c.payRef))).status).toBe(503);
      expect((await h.call('GET', `/v1/pay/${c.token}?reference=${c.payRef}`)).body).toMatchObject({ state: 'due', lastAttempt: 'unavailable' });
      let r = await get(c.id);
      expect(r.status).toBe('awaiting_payment');
      expect(r.payments[0].status).toBe('initialised');
      paystack.down = false;
      const run = await reconcileRequests(h.deps, { minAgeSeconds: 0, retryAfterSeconds: 0 });
      expect(run.confirmed).toBeGreaterThanOrEqual(1);
      r = await get(c.id);
      expect(r.status).toBe('payment_confirmed');
      expect(r.business_id).toBeTruthy();
    });

    it('an incomplete answer from Paystack is refused, not guessed at', async () => {
      expect(() => parseVerification({ status: 'success', currency: 'NGN', reference: 'FCR-1-1' })).toThrow(PaystackUnavailable);
      expect(() => parseVerification({ status: 'success', amount: '25000', currency: 'NGN', reference: 'FCR-1-1' })).toThrow(PaystackUnavailable);
      expect(() => parseVerification(null)).toThrow(PaystackUnavailable);
      const answer = (status: number, body: unknown) => new PaystackClient(PAYSTACK_KEY, (async () => new Response(body === undefined ? 'oops' : JSON.stringify(body), { status })) as typeof fetch);
      await expect(answer(200, { status: true, data: { status: 'success' } }).verify('FCR-1-1')).rejects.toThrow(PaystackUnavailable);
      await expect(answer(502, undefined).verify('FCR-1-1')).rejects.toThrow(PaystackUnavailable);
      await expect(answer(200, undefined).verify('FCR-1-1')).rejects.toThrow(PaystackUnavailable);
      expect(await answer(400, { status: false, message: 'Transaction reference not found' }).verify('FCR-1-1')).toBeNull();
      expect(await answer(200, { status: true, data: { status: 'success', amount: 5000, currency: 'ngn', reference: 'FCR-1-1' } }).verify('FCR-1-1')).toMatchObject({ status: 'success', amount: 5000, currency: 'NGN' });
    });

    it('a checkout that could not be started is kept as a failed attempt, and the client can try again', async () => {
      const body = submission({ businessName: 'Try Again Foods' });
      const made = await send(body);
      const r = await get(made.body.id);
      await h.call('POST', `/v1/requests/${made.body.id}/approve`, { token: admin.token, body: { rowVersion: r.row_version, feeAmount: '1000', feeCurrency: 'NGN' } });
      const token = (await h.call('POST', `/v1/requests/${made.body.id}/payment-link`, { token: admin.token })).body.url.split('/pay/')[1];
      paystack.failStart = true;
      expect((await h.call('POST', `/v1/pay/${token}/start`)).status).toBe(502);
      paystack.failStart = false;
      const second = await h.call('POST', `/v1/pay/${token}/start`);
      expect(second.status).toBe(200);
      const after = await get(made.body.id);
      expect(after.payments.map((p: any) => [p.reference, p.status])).toEqual([[`${after.reference}-1`, 'failed'], [`${after.reference}-2`, 'initialised']]);
      // Opening the page again picks up the open checkout instead of starting a third.
      expect((await h.call('POST', `/v1/pay/${token}/start`)).body.authorizationUrl).toBe(second.body.authorizationUrl);
      expect((await get(made.body.id)).payments).toHaveLength(2);
    });

    it('a payment that is good while the account cannot be created is kept, flagged, and retried without paying again', async () => {
      // The contact email already signs in to another business, so the account cannot be created.
      const taken = `taken-${randomUUID().slice(0, 8)}@client.test`;
      expect((await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Existing', businessName: 'Existing Foods', contactEmail: taken } })).status).toBe(201);
      const c = await toCheckout({ businessName: 'Second Branch', email: taken });
      paystack.pay(c.payRef);
      expect((await hook(charge(c.payRef))).status).toBe(200);

      let r = await get(c.id);
      expect(r.status).toBe('payment_confirmed'); // the payment is not lost
      expect(r.payments[0].status).toBe('success');
      expect(r.business_id).toBeNull();
      expect(r.provisioning_attempts).toBe(1);
      expect(r.provisioning_error).toContain('already signs in to another business');
      expect(r.attention).toBe(r.provisioning_error);
      // Retrying while the cause remains fails again, safely.
      const retry = await h.call('POST', `/v1/requests/${c.id}/provision`, { token: admin.token });
      expect(retry.status).toBe(409);
      expect(retry.body.code).toBe('PROVISIONING_FAILED');
      // Staff correct the email on the request; the timer (or the Retry button) then creates the business.
      r = await get(c.id);
      const fixed = `branch-${randomUUID().slice(0, 8)}@client.test`;
      expect((await h.call('PATCH', `/v1/requests/${c.id}`, { token: admin.token, body: { rowVersion: r.row_version, contactEmail: fixed } })).status).toBe(200);
      const run = await reconcileRequests(h.deps, { minAgeSeconds: 0, retryAfterSeconds: 0 });
      expect(run.provisioned).toBe(1);
      r = await get(c.id);
      expect(r.business_id).toBeTruthy();
      expect(r.provisioning_error).toBeNull();
      expect(r.attention).toBeNull();
      expect(r.payments).toHaveLength(1); // one payment, never a second
      const b = (await h.call('GET', `/v1/businesses/${r.business_id}`, { token: admin.token })).body;
      expect(b).toMatchObject({ contact_email: fixed, review_status: 'pending_review' });
      // Asking again does not make another.
      expect((await provisionBusiness(h.deps, c.id)).created).toBe(false);
      expect((await h.call('POST', `/v1/requests/${c.id}/provision`, { token: admin.token })).body).toMatchObject({ created: false, businessId: r.business_id });
    });

    it('a second payment against a request already paid is flagged for refund', async () => {
      const c = await toCheckout({ businessName: 'Paid Twice' });
      // A second attempt exists, then both are paid.
      await sys((q) => q.query(`INSERT INTO request_payments (request_id, reference, amount, currency, authorization_url) VALUES ($1, $2, 25000000, 'NGN', 'https://x.test')`, [c.id, `${c.reference}-2`]));
      paystack.held.set(`${c.reference}-2`, { status: 'success', amount: 25_000_000, currency: 'NGN' });
      paystack.pay(c.payRef);
      await hook(charge(c.payRef));
      expect((await checkPayment(h.deps, `${c.reference}-2`, 'reconcile')).outcome).toBe('flagged');
      const r = await get(c.id);
      expect(r.status).toBe('payment_confirmed');
      expect(r.payments.map((p: any) => p.status)).toEqual(['success', 'flagged']);
      expect(r.payments[1].flag_reason).toContain('may need refunding');
      expect(r.attention).toContain('may need refunding');
    });
  });

  describe('Business ID and settings', () => {
    it('no ID is issued until the Super Admin sets the format; the format then applies to new businesses only', async () => {
      const before = await h.call('POST', '/v1/businesses', { token: admin.token, body: { clientName: 'A', businessName: 'Before Format', contactEmail: `bf-${randomUUID().slice(0, 6)}@c.test` } });
      expect(before.status).toBe(201);
      expect(before.body.business_code).toBeNull();
      expect(before.body.review_status).toBe('reviewed'); // added by hand: no review needed

      // Only the Super Admin changes the format, here and in the database.
      expect((await h.call('PUT', '/v1/settings', { token: admin.token, body: { codeEnabled: true } })).status).toBe(403);
      await expect(withContext(h.db, { role: 'admin', actorId: admin.id, businessId: null }, async (q) => {
        const r = await q.query(`UPDATE system_settings SET code_prefix = 'HACK'`);
        if (!r.rowCount) throw new Error('refused');
      })).rejects.toThrow();
      expect((await h.call('PUT', '/v1/settings', { token: h.superToken, body: { codeNext: 12345, codeDigits: 3 } })).status).toBe(400);

      const set = await h.call('PUT', '/v1/settings', { token: h.superToken, body: { codeEnabled: true, codePrefix: 'tst', codeSeparator: '-', codeDigits: 4, codeNext: 7 } });
      expect(set.status).toBe(200);
      expect(set.body).toMatchObject({ code_enabled: true, code_prefix: 'TST', next_code: 'TST-0007' });

      // By hand (as an Admin) and from a paid request: both draw from the same sequence.
      const manual = await h.call('POST', '/v1/businesses', { token: admin.token, body: { clientName: 'B', businessName: 'After Format', contactEmail: `af-${randomUUID().slice(0, 6)}@c.test` } });
      expect(manual.body.business_code).toBe('TST-0007');
      const c = await toCheckout({ businessName: 'Coded Kitchen' });
      paystack.pay(c.payRef);
      await hook(charge(c.payRef));
      const auto = await get(c.id);
      expect(auto.business_code).toBe('TST-0008');

      // A new format applies from the next business on; IDs already given stay as they are.
      await h.call('PUT', '/v1/settings', { token: h.superToken, body: { codePrefix: 'EG', codeSeparator: '', codeDigits: 5 } });
      const later = await h.call('POST', '/v1/businesses', { token: admin.token, body: { clientName: 'C', businessName: 'New Format', contactEmail: `nf-${randomUUID().slice(0, 6)}@c.test` } });
      expect(later.body.business_code).toBe('EG00009');
      expect((await h.call('GET', `/v1/businesses/${manual.body.id}`, { token: admin.token })).body.business_code).toBe('TST-0007');
      expect((await h.call('GET', '/v1/businesses?search=TST-0008', { token: admin.token })).body.items.map((b: any) => b.business_name)).toEqual(['Coded Kitchen']);

      // Businesses from before the format can be given an ID in one step; none is ever replaced.
      const assigned = await h.call('POST', '/v1/settings/business-ids/assign', { token: h.superToken });
      expect(assigned.body.assigned).toBeGreaterThan(0);
      expect(assigned.body.settings.without_code).toBe(0);
      expect((await h.call('GET', `/v1/businesses/${before.body.id}`, { token: admin.token })).body.business_code).toMatch(/^EG\d{5}$/);
      expect((await h.call('GET', `/v1/businesses/${manual.body.id}`, { token: admin.token })).body.business_code).toBe('TST-0007');
      const codes = await sys(async (q) => (await q.query('SELECT business_code FROM businesses')).rows.map((x: any) => x.business_code));
      expect(new Set(codes).size).toBe(codes.length);
    });

    it('a number already in use is skipped, never issued twice', async () => {
      const next = (await h.call('GET', '/v1/settings', { token: h.superToken })).body.code_next;
      await h.call('PUT', '/v1/settings', { token: h.superToken, body: { codeNext: next - 1 } }); // points at an ID already given
      const b = await h.call('POST', '/v1/businesses', { token: admin.token, body: { clientName: 'D', businessName: 'Skips Used', contactEmail: `su-${randomUUID().slice(0, 6)}@c.test` } });
      expect(b.status).toBe(201);
      expect(b.body.business_code).toBe(`EG${String(next).padStart(5, '0')}`);
    });

    it('the costing currency of a created business is the system default, not the currency paid in', async () => {
      await h.call('PUT', '/v1/settings', { token: h.superToken, body: { defaultCostingCurrency: 'GHS', defaultFeeAmount: '150000', defaultFeeCurrency: 'NGN' } });
      const made = await send(submission({ businessName: 'Accra Bites' }));
      let r = await get(made.body.id);
      expect(r.defaults).toEqual({ default_fee_amount: 15_000_000, default_fee_currency: 'NGN' });
      await h.call('POST', `/v1/requests/${made.body.id}/approve`, { token: admin.token, body: { rowVersion: r.row_version, feeAmount: '900', feeCurrency: 'USD' } });
      const token = (await h.call('POST', `/v1/requests/${made.body.id}/payment-link`, { token: admin.token })).body.url.split('/pay/')[1];
      await h.call('POST', `/v1/pay/${token}/start`);
      r = await get(made.body.id);
      paystack.pay(r.payments[0].reference);
      await hook(charge(r.payments[0].reference, { amount: 90_000, currency: 'USD' }));
      r = await get(made.body.id);
      expect(r.payments[0]).toMatchObject({ status: 'success', paid_currency: 'USD' });
      const b = (await h.call('GET', `/v1/businesses/${r.business_id}`, { token: admin.token })).body;
      expect(b.currency).toBe('GHS');
      await h.call('PUT', '/v1/settings', { token: h.superToken, body: { defaultCostingCurrency: 'NGN' } });
    });
  });

  it('amounts are converted without floating point', () => {
    expect(toMinor('250000')).toBe(25_000_000);
    expect(toMinor('0.07')).toBe(7);
    expect(toMinor('1234.5')).toBe(123_450);
    expect(toMinor('12.345')).toBeNull();
    expect(toMinor('-5')).toBeNull();
    expect(toMinor('abc')).toBeNull();
    expect(formatMinor(25_000_050, 'NGN')).toBe('NGN 250,000.50');
    expect(formatMinor('7', 'USD')).toBe('USD 0.07');
  });
});

describe('task B: before it is configured', () => {
  let h: Harness;
  beforeAll(async () => { h = await setup(); }, 120_000);
  afterAll(() => teardown(h));

  it('requests and notifications are refused, and no payment link can be issued', async () => {
    expect((await h.call('POST', '/v1/intake/food-costing-requests', { body: {} })).status).toBe(503);
    expect((await h.call('POST', '/v1/hooks/paystack', { body: { event: 'charge.success' } })).status).toBe(503);
    const s = await h.call('GET', '/v1/settings', { token: h.superToken });
    expect(s.body).toMatchObject({ paymentsConfigured: false, intakeConfigured: false, code_enabled: false, next_code: null });
  });

  it('adding a business by hand works exactly as before', async () => {
    const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Manual Owner', businessName: 'Manual Foods', contactEmail: 'manual@client.test', currency: 'GHS' } });
    expect(b.status).toBe(201);
    expect(b.body).toMatchObject({ business_name: 'Manual Foods', currency: 'GHS', review_status: 'reviewed', business_code: null, source_request_id: null, engagement_status: 'new_client' });
    const got = await h.call('GET', `/v1/businesses/${b.body.id}`, { token: h.superToken });
    expect(got.body.clientAccount).toMatchObject({ email: 'manual@client.test', status: 'invited' });
    expect(got.body.sourceRequest).toBeNull();
  });
});
