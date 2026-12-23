import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, setup, teardown, type Harness } from './helpers';
import { withContext } from '../src/db/context';

/**
 * Owner's request, 23 Dec 2026: the Super Admin decides what the other roles may do, and
 * sign-in locks for longer each time it is locked again.
 */
describe('rights per role, set by the Super Admin', () => {
  let h: Harness;
  let admin: { id: string; token: string };
  let op: { id: string; token: string };
  let A: Awaited<ReturnType<Harness['activeBusiness']>>;

  const set = (role: string, right: string, allowed: boolean, token = h.superToken) =>
    h.call('PUT', '/v1/role-rights', { token, body: { role, right, allowed } });
  const exportAs = (token: string) => h.call('POST', `/v1/businesses/${A.id}/export`, { token, body: {} });

  beforeAll(async () => {
    h = await setup();
    admin = await h.createStaff('admin', 'rights-admin@staff.test');
    op = await h.createStaff('consultant', 'rights-op@staff.test');
    A = await h.activeBusiness('Rights Kitchen', op.id);
  }, 120_000);
  afterAll(() => teardown(h));

  it('only the Super Admin can read or change the switches', async () => {
    const list = await h.call('GET', '/v1/role-rights', { token: h.superToken });
    expect(list.status).toBe(200);
    expect(list.body.roles.map((r: any) => r.key)).toEqual(['admin', 'consultant', 'client']);
    const exp = list.body.rights.find((r: any) => r.key === 'data.export');
    expect(exp.roles).toEqual({ admin: { allowed: true, default: true }, consultant: { allowed: true, default: true }, client: null });
    for (const token of [admin.token, op.token]) {
      expect((await h.call('GET', '/v1/role-rights', { token })).status).toBe(403);
      expect((await set('consultant', 'data.export', false, token)).status).toBe(403);
    }
    expect((await h.call('GET', '/v1/role-rights', { token: A.clientToken })).status).toBe(403);
  });

  it('the database itself refuses a change by anyone but a Super Admin', async () => {
    await expect(
      withContext(h.db, { role: 'admin', actorId: admin.id, businessId: null }, (q) =>
        q.query(`INSERT INTO role_rights (role, right_key, allowed) VALUES ('admin', 'audit.view', true)`)),
    ).rejects.toThrow();
  });

  it('a right switched off for a role is refused at once, for that role only', async () => {
    expect((await exportAs(op.token)).status).toBe(202);
    expect((await set('consultant', 'data.export', false)).status).toBe(200);
    const refused = await exportAs(op.token); // the same session: no new sign-in needed
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('RIGHT_OFF');
    expect((await exportAs(admin.token)).status).toBe(202);
    expect((await exportAs(h.superToken)).status).toBe(202);
    expect((await h.call('GET', '/v1/me', { token: op.token })).body.rights).not.toContain('data.export');
    expect((await set('consultant', 'data.export', true)).status).toBe(200);
    expect((await exportAs(op.token)).status).toBe(202);
    expect((await h.call('GET', '/v1/me', { token: op.token })).body.rights).toContain('data.export');
  });

  it('"Edit costing" covers every change to costing, but not reading or previews', async () => {
    await set('consultant', 'costing.edit', false);
    expect((await h.call('POST', `/v1/businesses/${A.id}/ingredients`, { token: op.token, body: {} })).status).toBe(403);
    expect((await h.call('POST', `/v1/businesses/${A.id}/expenses`, { token: op.token, body: {} })).status).toBe(403);
    expect((await h.call('POST', `/v1/businesses/${A.id}/sales`, { token: op.token, body: {} })).status).toBe(403);
    expect((await h.call('GET', `/v1/businesses/${A.id}/ingredients`, { token: op.token })).status).toBe(200);
    expect((await h.call('POST', `/v1/businesses/${A.id}/recipes/preview`, { token: op.token, body: {} })).status).toBe(400);
    await set('consultant', 'costing.edit', true);
    expect((await h.call('POST', `/v1/businesses/${A.id}/ingredients`, { token: op.token, body: {} })).status).toBe(400); // allowed again: now it is the empty form that is refused
  });

  it('the activity log, onboarding and reports follow their switches', async () => {
    for (const [right, method, url] of [
      ['audit.view', 'GET', '/v1/audit'],
      ['onboarding.manage', 'POST', `/v1/businesses/${A.id}/onboarding-import`],
      ['reports.prepare', 'POST', '/v1/reports'],
    ] as const) {
      const body = url === '/v1/reports' ? { businessId: A.id } : method === 'POST' ? {} : undefined;
      const before = (await h.call(method, url, { token: admin.token, body })).status;
      expect(before).not.toBe(403);
      await set('admin', right, false);
      expect((await h.call(method, url, { token: admin.token, body })).status).toBe(403);
      await set('admin', right, true);
    }
  });

  it('client rights are set the same way', async () => {
    expect((await h.call('POST', '/v1/me/sales', { token: A.clientToken, body: {} })).status).toBe(400);
    await set('client', 'client.sales', false);
    const refused = await h.call('POST', '/v1/me/sales', { token: A.clientToken, body: {} });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('RIGHT_OFF');
    expect((await h.call('GET', '/v1/me/sales', { token: A.clientToken })).status).toBe(200);
    expect((await h.call('GET', '/v1/me', { token: A.clientToken })).body.rights).not.toContain('client.sales');
    // Staff are not affected by a client switch.
    expect((await h.call('POST', `/v1/businesses/${A.id}/sales`, { token: op.token, body: {} })).status).toBe(400);
    await set('client', 'client.sales', true);
  });

  it('a right cannot be given to a role it does not apply to', async () => {
    expect((await set('consultant', 'businesses.manage', true)).status).toBe(400);
    expect((await set('admin', 'client.sales', true)).status).toBe(400);
    expect((await set('admin', 'no.such.right', true)).status).toBe(400);
  });

  it('each change is in the activity log', async () => {
    const log = (await h.call('GET', '/v1/audit?action=role.rights&limit=100', { token: h.superToken })).body.items;
    expect(log.length).toBeGreaterThan(0);
    expect(log.find((e: any) => e.after.right === 'data.export' && e.after.allowed === false)).toMatchObject({ before: { role: 'consultant', allowed: true }, outcome: 'success' });
  });
});

describe('sign-in lock that grows', () => {
  let h: Harness;
  let A: Awaited<ReturnType<Harness['activeBusiness']>>;
  const login = async (ip: string, email: string, password: string) => {
    const r = await h.app.inject({ method: 'POST', url: '/v1/auth/client/login', remoteAddress: ip, payload: { email, password } });
    return { status: r.statusCode, body: r.json() };
  };
  const expireLocks = () => h.db.transaction((q) => q.query(`UPDATE login_throttle SET locked_until = now() - interval '1 second' WHERE locked_until IS NOT NULL`));

  beforeAll(async () => {
    h = await setup();
    A = await h.activeBusiness('Lock Diner', null);
  }, 120_000);
  afterAll(() => teardown(h));

  it('counts down the attempts, locks for 15 minutes, then for twice as long each time', async () => {
    const ip = '198.51.100.20';
    for (const left of [4, 3, 2, 1]) {
      const r = await login(ip, A.email, 'wrong-password-1');
      expect(r.status).toBe(401);
      expect(r.body.details).toEqual({ attemptsLeft: left });
    }
    const fifth = await login(ip, A.email, 'wrong-password-1');
    expect(fifth.status).toBe(401);
    expect(fifth.body.details.attemptsLeft).toBe(0);
    expect(fifth.body.details.retryAfterSeconds).toBeGreaterThan(14 * 60);
    expect(fifth.body.details.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);

    // Locked: even the right password is refused, and the answer says for how long.
    const during = await login(ip, A.email, PASSWORD);
    expect(during.status).toBe(423);
    expect(during.body.details.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
    expect(during.body.message).toContain('15 minutes');

    for (const minutes of [30, 60, 120]) {
      await expireLocks();
      let last = await login(ip, A.email, 'wrong-password-1');
      for (let i = 0; i < 4; i++) last = await login(ip, A.email, 'wrong-password-1');
      expect(last.body.details.retryAfterSeconds).toBeGreaterThan((minutes - 1) * 60);
      expect(last.body.details.retryAfterSeconds).toBeLessThanOrEqual(minutes * 60);
    }
    expect((await login(ip, A.email, PASSWORD)).body.message).toContain('about 2 hours');

    // Someone else, somewhere else, is not affected.
    expect((await login('192.0.2.44', A.email, PASSWORD)).status).toBe(200);
  });

  it('a successful sign-in clears the history, so the next lock is 15 minutes again', async () => {
    const ip = '198.51.100.20';
    await expireLocks();
    expect((await login(ip, A.email, PASSWORD)).status).toBe(200);
    let last = await login(ip, A.email, 'wrong-password-1');
    for (let i = 0; i < 4; i++) last = await login(ip, A.email, 'wrong-password-1');
    expect(last.body.details.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
  });

  it('an email with no account is counted and locked in exactly the same way', async () => {
    const ip = '198.51.100.21';
    for (const left of [4, 3, 2, 1]) {
      expect((await login(ip, 'nobody@client.test', 'wrong-password-1')).body.details).toEqual({ attemptsLeft: left });
    }
    expect((await login(ip, 'nobody@client.test', 'wrong-password-1')).body.details.attemptsLeft).toBe(0);
    expect((await login(ip, 'nobody@client.test', 'wrong-password-1')).status).toBe(423);
  });

  it('a second lock in a row is reported to the Super Admin', async () => {
    const ip = '198.51.100.22';
    for (let i = 0; i < 5; i++) await login(ip, A.email, 'wrong-password-1');
    await expireLocks();
    for (let i = 0; i < 5; i++) await login(ip, A.email, 'wrong-password-1');
    const inbox = (await h.call('GET', '/v1/notifications?limit=100', { token: h.superToken })).body.items;
    expect(inbox.find((n: any) => n.event === 'account_locked' && n.payload.repeated)).toMatchObject({ payload: { email: A.email } });
  });

  it('a password reset lifts the lock', async () => {
    const ip = '198.51.100.22';
    expect((await login(ip, A.email, PASSWORD)).status).toBe(423);
    await h.call('POST', '/v1/auth/password/forgot', { body: { email: A.email, accountType: 'client' } });
    expect((await h.call('POST', '/v1/auth/password/reset', { body: { token: h.lastTokenFor(A.email), password: 'a-brand-new-password-7' } })).status).toBe(204);
    expect((await login(ip, A.email, 'a-brand-new-password-7')).status).toBe(200);
  });
});
