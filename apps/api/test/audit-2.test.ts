/**
 * Regression tests for the second audit against the master specification (21 Dec 2026):
 * the schema check that would have caught the missing migrations, failed actions in the
 * activity log, yield from a usable quantity, and expenses paid every month.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { missingMigrations } from '../src/db/schema-check';
import { footer } from '../src/lib/mailer';
import { seedSuperAdmin } from '../src/db/seed';
import { PASSWORD } from './helpers';
import { setup, teardown, type Harness } from './helpers';

let h: Harness;
let A: Awaited<ReturnType<Harness['activeBusiness']>>;

beforeAll(async () => {
  h = await setup();
  A = await h.activeBusiness('Second Audit Kitchen', null);
});
afterAll(() => teardown(h));

describe('schema check', () => {
  it('reports nothing missing, and /health passes, when every migration is applied', async () => {
    expect(await missingMigrations(h.db)).toEqual([]);
    const res = await h.call('GET', '/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('fails /health while the database is behind the code, so the deploy is not switched over', async () => {
    const name = '017_client_session_limit.sql';
    await h.db.execAsOwner(`DELETE FROM schema_migrations WHERE name = '${name}'`);
    try {
      expect(await missingMigrations(h.db)).toEqual([name]);
      const { app } = await buildApp({ config: h.config, db: h.db, mailer: h.mailer });
      try {
        const res = await app.inject({ method: 'GET', url: '/health' });
        expect(res.statusCode).toBe(503);
        // The count only: file names go to the log, not to anyone who asks.
        expect(res.json()).toEqual({ ok: false, reason: 'database migrations pending', missing: 1 });
      } finally {
        await app.close();
      }
    } finally {
      await h.db.execAsOwner(`INSERT INTO schema_migrations (name) VALUES ('${name}')`);
    }
    expect(await missingMigrations(h.db)).toEqual([]);
  });
});

describe('activity log (spec 1.11)', () => {
  it('records a change that fails with a server error, as failed', async () => {
    // Stand in for a fault the API did not expect (here, a missing column).
    await h.db.execAsOwner('ALTER TABLE expenses RENAME COLUMN notes TO notes_moved');
    try {
      const res = await h.call('POST', `/v1/businesses/${A.id}/expenses`, {
        token: h.superToken, body: { description: 'Gas', amount: '20000', period: '2026-11', classification: 'overhead', notes: 'x' },
      });
      expect(res.status).toBe(500);
      expect(res.body.message).toBe('Something went wrong');
    } finally {
      await h.db.execAsOwner('ALTER TABLE expenses RENAME COLUMN notes_moved TO notes');
    }
    const log = (await h.call('GET', `/v1/audit?action=request.failed`, { token: h.superToken })).body.items;
    const entry = log.find((e: any) => e.after?.url === '/v1/businesses/:id/expenses');
    expect(entry).toBeTruthy();
    expect(entry.outcome).toBe('failed');
    expect(entry.actor_type).toBe('staff');
    expect(entry.business_id).toBe(A.id);
    expect(entry.after.method).toBe('POST');
  });

  it('shows the Super Admin how the caller’s address arrives, and no one else', async () => {
    const res = await h.call('GET', '/v1/staff/diagnostics/address', { token: h.superToken, headers: { 'x-forwarded-for': '203.0.113.9' } });
    expect(res.status).toBe(200);
    expect(res.body.xForwardedFor).toBe('203.0.113.9');
    expect(res.body).toHaveProperty('recorded');
    expect(res.body).toHaveProperty('trustProxy');
    const c = await h.createStaff('consultant', 'diag-consultant@example.test');
    expect((await h.call('GET', '/v1/staff/diagnostics/address', { token: c.token })).status).toBe(403);
  });
});

describe('costing', () => {
  it('works the yield out from a weighed usable quantity under yield-adjusted costing (spec 2.1.6)', async () => {
    const res = await h.call('POST', `/v1/businesses/${A.id}/ingredients`, {
      token: h.superToken,
      body: { name: 'Chicken', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '3000', usableQty: '800', costingMethod: 'yield_adjusted' },
    });
    expect(res.status).toBe(201);
    const i = res.body.ingredient;
    expect(i.costing_method).toBe('yield_adjusted');
    expect(i.calc_errors).toBeNull();
    expect(i.yield_pct).toBe('80.000000');
    expect(i.loss_pct).toBe('20.000000');
    expect(Number(i.usable_unit_cost)).toBe(3.75);
  });

  it('previews line costs and the batch total of an unsaved recipe, and keeps nothing (spec 2.2.5)', async () => {
    const ing = (await h.call('GET', `/v1/businesses/${A.id}/ingredients`, { token: h.superToken })).body.items.find((i: any) => i.name === 'Chicken');
    const count = async () => (await h.call('GET', `/v1/businesses/${A.id}/recipes`, { token: h.superToken })).body.items.length;
    const before = await count();
    const logBefore = (await h.call('GET', `/v1/audit?business_id=${A.id}`, { token: h.superToken })).body.items.length;
    const res = await h.call('POST', `/v1/businesses/${A.id}/recipes/preview`, {
      token: h.superToken,
      body: {
        expectedOutput: '2', expectedSaleableOutput: '2',
        lines: [{ ingredientId: ing.id, qty: '0.4', unit: 'kg' }],
        directCosts: [{ kind: 'packaging', description: 'Container', qty: '6', purchaseQty: '100', purchasePrice: '15000' }],
      },
    });
    expect(res.status).toBe(200);
    // 400 g at ₦3.75 = ₦1,500; 6 containers at ₦150 = ₦900; over 2 saleable units.
    expect(Number(res.body.lineCosts[0])).toBe(1500);
    expect(Number(res.body.directCosts[0])).toBe(900);
    expect(Number(res.body.batchDirectCost)).toBe(2400);
    expect(Number(res.body.directCostPerUnit)).toBe(1200);
    expect(res.body.errors).toBeNull();
    expect(await count()).toBe(before);
    expect((await h.call('GET', `/v1/audit?business_id=${A.id}`, { token: h.superToken })).body.items.length).toBe(logBefore);
  });

  it('counts an "every month" expense in each month from its own, and "this month only" once (spec 2.4.2)', async () => {
    const B = await h.activeBusiness('Monthly Rent Kitchen', null);
    const post = (body: object) => h.call('POST', `/v1/businesses/${B.id}/expenses`, { token: h.superToken, body });
    const rent = await post({ description: 'Rent', amount: '100000', period: '2026-01', frequency: 'every_month', classification: 'overhead', costBehaviour: 'fixed' });
    expect(rent.status).toBe(201);
    expect(rent.body.monthly_amount).toBe('100000.0000');
    expect((await post({ description: 'Repairs', amount: '50000', period: '2026-02', frequency: 'monthly', classification: 'overhead' })).status).toBe(201);
    for (const p of ['2026-01', '2026-02', '2026-03']) {
      await h.call('PUT', `/v1/businesses/${B.id}/revenue/${p}`, { token: h.superToken, body: { revenue: '1000000' } });
    }
    const rate = await h.call('POST', `/v1/businesses/${B.id}/overhead-rate/calculate`, { token: h.superToken, body: { fromPeriod: '2026-01', toPeriod: '2026-03' } });
    expect(rate.status).toBe(201);
    // Rent in all three months (300,000) and repairs once (50,000), over 3,000,000.
    expect(rate.body.overheadRate.total_overhead).toBe('350000.0000');
    expect(rate.body.overheadRate.total_revenue).toBe('3000000.0000');
  });
});

describe('email from a no-reply address', () => {
  it('ends every email with where to get help', () => {
    expect(footer('pricing@ellengreat.com')).toContain('This address does not receive replies. For help, contact pricing@ellengreat.com.');
    expect(footer(undefined)).toContain('contact your Ellen Great Consulting consultant');
  });
});

describe('a second SuperAdmin added by the database owner (020)', () => {
  it('gets a first set-password link from the Team page, and once signed in nobody else can reset it', async () => {
    const email = 'pricing@ellengreat.test';
    const s = await seedSuperAdmin(h.db, email, 'Ellen Great Consulting', `unusable-${Date.now()}-password`);
    const link = await h.call('POST', `/v1/staff/${s.id}/password-link`, { token: h.superToken });
    expect(link.status).toBe(200);
    const reset = await h.call('POST', '/v1/auth/password/reset', { body: { token: h.lastTokenFor(email), password: PASSWORD } });
    expect(reset.status).toBe(204);
    const token = await h.staffLogin(email);
    expect(token).toBeTruthy();
    const again = await h.call('POST', `/v1/staff/${s.id}/password-link`, { token: h.superToken });
    expect(again.status).toBe(403);
    expect(again.body.message).toContain('Forgot password');
  });
});
