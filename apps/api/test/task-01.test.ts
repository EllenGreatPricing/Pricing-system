import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, refreshCookie, setup, teardown, type Harness } from './helpers';
import { currentTotp } from '../src/auth/totp';
import { brandedAddressRedirect } from '../src/lib/area';
import { withContext } from '../src/db/context';

/**
 * Development task 01: internal user management, access control and branding.
 * Each test names the acceptance criterion (section 11) it demonstrates.
 */
describe('task 01: internal users, access control and branding', () => {
  let h: Harness;
  let manager: { id: string; token: string }; // Admin the Super Admin lets manage Operators
  let admin: { id: string; token: string }; // Admin without that permission
  let opA: { id: string; token: string };
  let opB: { id: string; token: string };
  let A: Awaited<ReturnType<Harness['activeBusiness']>>;
  let B: Awaited<ReturnType<Harness['activeBusiness']>>;

  const inbox = async (token: string) => (await h.call('GET', '/v1/notifications?limit=100', { token })).body.items as { event: string; payload: any }[];
  const actions = async (action: string) =>
    (await h.call('GET', `/v1/audit?action=${action}&limit=100`, { token: h.superToken })).body.items as { action: string; actor_id: string; entity_id: string; at: string; outcome: string }[];

  beforeAll(async () => {
    h = await setup({ env: { APP_BASE_URL: 'https://app.ellengreat.com', API_BASE_URL: 'https://app.ellengreat.com' } });
    manager = await h.createStaff('admin', 'manager@staff.test');
    await h.call('PUT', `/v1/staff/${manager.id}/permissions`, { token: h.superToken, body: { canApproveReports: false, canAssignConsultants: false, canManageWorkspaces: false, canManageOperators: true } });
    admin = await h.createStaff('admin', 'plain-admin@staff.test');
    opA = await h.createStaff('consultant', 'op-a@staff.test');
    opB = await h.createStaff('consultant', 'op-b@staff.test');
    A = await h.activeBusiness('Alpha Foods', opA.id);
    B = await h.activeBusiness('Beta Bakes', opB.id);
  }, 120_000);
  afterAll(() => teardown(h));

  it('1. the Super Admin creates, edits and lists internal accounts', async () => {
    const made = await h.call('POST', '/v1/staff', { token: h.superToken, body: { email: 'new-admin@staff.test', fullName: 'New Admin', role: 'admin' } });
    expect(made.status).toBe(201);
    const edit = await h.call('PATCH', `/v1/staff/${made.body.id}`, { token: h.superToken, body: { rowVersion: made.body.row_version, fullName: 'Renamed Admin' } });
    expect(edit.status).toBe(200);
    expect(edit.body.full_name).toBe('Renamed Admin');
    const list = await h.call('GET', '/v1/staff?limit=200', { token: h.superToken });
    expect(list.body.items.map((s: any) => s.role).sort()).toEqual(expect.arrayContaining(['super_admin', 'admin', 'consultant']));
  });

  it('2, 3. Admin and Operator have different permissions; an Admin manages Operators only where permitted', async () => {
    // Without the permission, an Admin cannot open or change the team at all.
    expect((await h.call('GET', '/v1/staff', { token: admin.token })).status).toBe(403);
    expect((await h.call('POST', '/v1/staff', { token: admin.token, body: { email: 'x@staff.test', fullName: 'X', role: 'consultant' } })).status).toBe(403);
    // With it, an Admin sees Operator accounts only, and can add one.
    const list = await h.call('GET', '/v1/staff?limit=200', { token: manager.token });
    expect(list.status).toBe(200);
    expect(new Set(list.body.items.map((s: any) => s.role))).toEqual(new Set(['consultant']));
    const made = await h.call('POST', '/v1/staff', { token: manager.token, body: { email: 'op-c@staff.test', fullName: 'Operator C', role: 'consultant' } });
    expect(made.status).toBe(201);
    expect(list.body.items.find((s: any) => s.id === opA.id).assigned_businesses).toBe(1);
    // An Admin views and manages every business, with or without extra permissions.
    for (const t of [manager.token, admin.token]) {
      expect((await h.call('GET', `/v1/businesses/${A.id}`, { token: t })).status).toBe(200);
      expect((await h.call('GET', '/v1/businesses?limit=200', { token: t })).body.items.map((b: any) => b.id)).toEqual(expect.arrayContaining([A.id, B.id]));
    }
    // But never an Admin, a role change, a permission, or anything on an Admin or Super Admin account.
    expect((await h.call('POST', '/v1/staff', { token: manager.token, body: { email: 'y@staff.test', fullName: 'Y', role: 'admin' } })).status).toBe(403);
    expect((await h.call('PATCH', `/v1/staff/${made.body.id}`, { token: manager.token, body: { rowVersion: made.body.row_version, role: 'admin' } })).status).toBe(403);
    expect((await h.call('PUT', `/v1/staff/${made.body.id}/permissions`, { token: manager.token, body: { canApproveReports: true, canAssignConsultants: false, canManageWorkspaces: false } })).status).toBe(403);
    expect((await h.call('POST', `/v1/staff/${admin.id}/deactivate`, { token: manager.token })).status).toBe(404);
    const superId = (await h.call('GET', '/v1/me', { token: h.superToken })).body.id;
    expect((await h.call('POST', `/v1/staff/${superId}/reset-2fa`, { token: manager.token })).status).toBe(404);
    expect((await h.call('POST', `/v1/staff/${manager.id}/deactivate`, { token: manager.token })).status).toBe(404);
    // An Operator cannot manage anyone.
    expect((await h.call('POST', `/v1/staff/${made.body.id}/deactivate`, { token: opA.token })).status).toBe(403);
  });

  it('3, 8. the database refuses a role or permission change that does not come from the Super Admin', async () => {
    const asStaff = (role: 'admin' | 'consultant', actorId: string, sql: string, params: unknown[]) =>
      withContext(h.db, { role, actorId, businessId: null }, (q) => q.query(sql, params)).then(() => 'ok', (e) => (e as { code?: string }).code);
    // Even the Admin who manages Operators cannot promote one, grant a flag, or touch an Admin.
    expect(await asStaff('admin', manager.id, `UPDATE staff_accounts SET role = 'admin' WHERE id = $1`, [opA.id])).toBe('42501');
    expect(await asStaff('admin', manager.id, `UPDATE staff_accounts SET can_approve_reports = true WHERE id = $1`, [opA.id])).toBe('42501');
    expect(await asStaff('admin', manager.id, `UPDATE staff_accounts SET full_name = 'Hacked' WHERE id = $1`, [admin.id])).toBe('42501');
    expect(await asStaff('admin', manager.id, `UPDATE staff_accounts SET can_manage_workspaces = true WHERE id = $1`, [manager.id])).toBe('42501');
    // An Admin without the permission, and any Operator, can change nobody else's account or their own role.
    expect(await asStaff('admin', admin.id, `UPDATE staff_accounts SET full_name = 'Hacked' WHERE id = $1`, [opA.id])).toBe('42501');
    expect(await asStaff('consultant', opA.id, `UPDATE staff_accounts SET role = 'admin' WHERE id = $1`, [opA.id])).toBe('42501');
    expect(await asStaff('consultant', opA.id, `UPDATE staff_accounts SET status = 'deactivated' WHERE id = $1`, [opB.id])).toBe('42501');
    expect(await asStaff('admin', admin.id, `INSERT INTO staff_accounts (email, full_name, password_hash, role) VALUES ('z@staff.test', 'Z', 'x', 'consultant')`, [])).toBe('42501');
    expect(await asStaff('admin', manager.id, `INSERT INTO staff_accounts (email, full_name, password_hash, role) VALUES ('z@staff.test', 'Z', 'x', 'admin')`, [])).toBe('42501');
  });

  it('4. an Operator cannot open a business that is not assigned to them, by any address', async () => {
    expect((await h.call('GET', `/v1/businesses/${A.id}`, { token: opA.token })).status).toBe(200);
    for (const url of [`/v1/businesses/${B.id}`, `/v1/businesses/${B.id}/ingredients`, `/v1/businesses/${B.id}/recipes`, `/v1/businesses/${B.id}/submissions`, `/v1/businesses/${B.id}/reports`]) {
      expect((await h.call('GET', url, { token: opA.token })).status, url).toBe(404);
    }
    const list = await h.call('GET', '/v1/businesses?limit=200', { token: opA.token });
    expect(list.body.items.map((b: any) => b.id)).toEqual([A.id]);
    expect((await h.call('POST', `/v1/businesses/${B.id}/ingredients`, { token: opA.token, body: { name: 'Salt' } })).status).toBe(404);
  });

  it('5, 8. an Operator cannot reach Super Admin functions, and each refusal is recorded', async () => {
    const before = (await actions('access.denied')).length;
    const tries: [any, string, object?][] = [
      ['GET', '/v1/staff'],
      ['POST', '/v1/staff', { email: 'q@staff.test', fullName: 'Q', role: 'consultant' }],
      ['PUT', `/v1/staff/${opB.id}/permissions`, { canApproveReports: true, canAssignConsultants: false, canManageWorkspaces: false }],
      ['POST', `/v1/staff/${opB.id}/deactivate`],
      ['GET', '/v1/staff/diagnostics/address'],
      ['POST', `/v1/businesses/${A.id}/archive`],
      ['POST', '/v1/businesses', { clientName: 'C', businessName: 'C', contactEmail: 'c@client.test' }],
    ];
    for (const [method, url, body] of tries) {
      expect((await h.call(method, url, { token: opA.token, body })).status, `${method} ${url}`).toBe(403);
    }
    // No session at all: nothing is served.
    expect((await h.call('GET', '/v1/staff')).status).toBe(401);
    expect((await h.call('GET', `/v1/businesses/${A.id}`)).status).toBe(401);
    expect((await actions('access.denied')).length).toBeGreaterThanOrEqual(before + tries.length);
  });

  it('6. a deactivated user is signed out at once and cannot sign in or recover a password', async () => {
    const leaver = await h.createStaff('consultant', 'leaver@staff.test');
    expect((await h.call('GET', '/v1/me', { token: leaver.token })).status).toBe(200);
    expect((await h.call('POST', `/v1/staff/${leaver.id}/deactivate`, { token: manager.token })).status).toBe(200);
    expect((await h.call('GET', '/v1/me', { token: leaver.token })).status).toBe(401);
    expect((await h.call('POST', '/v1/auth/staff/login', { body: { email: 'leaver@staff.test', password: PASSWORD } })).status).toBe(401);
    const sent = h.mailer.outbox.length;
    await h.call('POST', '/v1/auth/password/forgot', { body: { email: 'leaver@staff.test', accountType: 'staff' } });
    expect(h.mailer.outbox.length).toBe(sent);
    // Reactivated: they can sign in again.
    expect((await h.call('POST', `/v1/staff/${leaver.id}/reactivate`, { token: manager.token })).status).toBe(200);
    expect(await h.staffLogin('leaver@staff.test')).toBeTruthy();
  });

  it('7. role and permission changes take effect on the next request', async () => {
    const p = await h.createStaff('consultant', 'promoted@staff.test');
    expect((await h.call('POST', '/v1/businesses', { token: p.token, body: { clientName: 'N', businessName: 'N', contactEmail: 'n@client.test' } })).status).toBe(403);
    const row = (await h.call('GET', '/v1/staff?limit=200', { token: h.superToken })).body.items.find((s: any) => s.id === p.id);
    // Operator to Admin: the same access token now carries Admin rights, with no flags yet.
    expect((await h.call('PATCH', `/v1/staff/${p.id}`, { token: h.superToken, body: { rowVersion: row.row_version, role: 'admin' } })).status).toBe(200);
    expect((await h.call('POST', '/v1/businesses', { token: p.token, body: { clientName: 'N', businessName: 'N', contactEmail: 'n@client.test' } })).status).toBe(201);
    expect((await h.call('GET', '/v1/staff', { token: p.token })).status).toBe(403);
    // Granting the flag opens Operator management; withdrawing it closes it again.
    const flags = { canApproveReports: false, canAssignConsultants: false, canManageWorkspaces: false };
    await h.call('PUT', `/v1/staff/${p.id}/permissions`, { token: h.superToken, body: { ...flags, canManageOperators: true } });
    expect((await h.call('GET', '/v1/staff', { token: p.token })).status).toBe(200);
    await h.call('PUT', `/v1/staff/${p.id}/permissions`, { token: h.superToken, body: { ...flags, canManageOperators: false } });
    expect((await h.call('GET', '/v1/staff', { token: p.token })).status).toBe(403);
    // Back to Operator: Admin rights go, and flags granted as Admin do not survive the change.
    await h.call('PUT', `/v1/staff/${p.id}/permissions`, { token: h.superToken, body: { ...flags, canManageOperators: true } });
    const again = (await h.call('GET', '/v1/staff?limit=200', { token: h.superToken })).body.items.find((s: any) => s.id === p.id);
    const back = await h.call('PATCH', `/v1/staff/${p.id}`, { token: h.superToken, body: { rowVersion: again.row_version, role: 'consultant' } });
    expect(back.body.can_manage_operators).toBe(false);
    expect((await h.call('POST', '/v1/businesses', { token: p.token, body: { clientName: 'M', businessName: 'M', contactEmail: 'm@client.test' } })).status).toBe(403);
    expect((await h.call('GET', '/v1/staff', { token: p.token })).status).toBe(403);
  });

  it('9. the activity log records who did what and when', async () => {
    const t = await h.createStaff('consultant', 'logged@staff.test');
    const row = (await h.call('GET', '/v1/staff?limit=200', { token: h.superToken })).body.items.find((s: any) => s.id === t.id);
    await h.call('PATCH', `/v1/staff/${t.id}`, { token: h.superToken, body: { rowVersion: row.row_version, role: 'admin' } });
    await h.call('PUT', `/v1/staff/${t.id}/permissions`, { token: h.superToken, body: { canApproveReports: true, canAssignConsultants: false, canManageWorkspaces: false } });
    await h.call('POST', `/v1/staff/${t.id}/deactivate`, { token: h.superToken });
    await h.call('POST', `/v1/staff/${t.id}/reactivate`, { token: h.superToken });
    const superId = (await h.call('GET', '/v1/me', { token: h.superToken })).body.id;
    for (const action of ['staff.create', 'staff.role_change', 'staff.permissions', 'staff.deactivate', 'staff.reactivate']) {
      const hit = (await actions(action)).find((e) => e.entity_id === t.id);
      expect(hit, action).toBeTruthy();
      expect(hit!.actor_id).toBe(superId);
      expect(new Date(hit!.at).getTime()).toBeGreaterThan(Date.now() - 600_000);
    }
    // Sign-in and sign-out, business records, ingredients and reports are logged too.
    expect((await actions('staff.login')).some((e) => e.actor_id === t.id && e.outcome === 'success')).toBe(true);
    const ing = await h.call('POST', `/v1/businesses/${A.id}/ingredients`, { token: opA.token, body: { name: 'Logged salt', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '100' } });
    expect(ing.status).toBe(201);
    expect((await actions('ingredient.create')).some((e) => e.entity_id === ing.body.ingredient.id && e.actor_id === opA.id)).toBe(true);
    for (const prefix of ['business.', 'onboarding.']) {
      expect((await h.call('GET', `/v1/audit?action=${prefix}&limit=5`, { token: h.superToken })).body.items.length, prefix).toBeGreaterThan(0);
    }
    // An Operator sees their own actions only.
    const own = (await h.call('GET', '/v1/audit?limit=100', { token: opA.token })).body.items;
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((e: any) => e.actor_id === opA.id)).toBe(true);
  });

  it('9. sign-out is recorded', async () => {
    // A first sign-in done by hand, to hold the session cookie that sign-out ends.
    const made = await h.call('POST', '/v1/staff', { token: h.superToken, body: { email: 'signout@staff.test', fullName: 'Sign Out', role: 'consultant' } });
    await h.call('POST', '/v1/auth/password/reset', { body: { token: h.lastTokenFor('signout@staff.test'), password: PASSWORD } });
    const r1 = await h.call('POST', '/v1/auth/staff/login', { body: { email: 'signout@staff.test', password: PASSWORD } });
    const r2 = await h.call('POST', '/v1/auth/staff/2fa', { body: { challengeToken: r1.body.challengeToken, code: currentTotp(r1.body.secret) } });
    expect(r2.status).toBe(200);
    const who = made.body.id as string;
    const before = (await actions('staff.logout')).filter((e) => e.actor_id === who).length;
    expect((await h.call('POST', '/v1/auth/staff/logout', { headers: refreshCookie(r2, 'staff') })).status).toBe(204);
    expect((await actions('staff.logout')).filter((e) => e.actor_id === who).length).toBe(before + 1);
  });

  it('10. account notifications reach the right people and nobody else', async () => {
    const made = await h.call('POST', '/v1/staff', { token: h.superToken, body: { email: 'noted@staff.test', fullName: 'Noted Person', role: 'consultant' } });
    const created = (n: { event: string; payload: any }) => n.event === 'staff_account_created' && n.payload.staffId === made.body.id;
    // The Admin who manages Operators hears; the Super Admin who did it, a plain Admin and Operators do not.
    expect((await inbox(manager.token)).some(created)).toBe(true);
    expect((await inbox(h.superToken)).some(created)).toBe(false);
    expect((await inbox(admin.token)).some(created)).toBe(false);
    expect((await inbox(opA.token)).some(created)).toBe(false);
    // An account the manager deactivates: every Super Admin hears.
    await h.call('POST', `/v1/staff/${made.body.id}/deactivate`, { token: manager.token });
    expect((await inbox(h.superToken)).some((n) => n.event === 'staff_deactivated' && n.payload.staffId === made.body.id)).toBe(true);
    // A role or permission change: the person concerned is told.
    await h.call('PUT', `/v1/staff/${opB.id}/permissions`, { token: h.superToken, body: { canApproveReports: true, canAssignConsultants: false, canManageWorkspaces: false } });
    const mine = await inbox(opB.token);
    expect(mine.some((n) => n.event === 'staff_permissions_changed')).toBe(true);
    expect((await inbox(opA.token)).some((n) => n.event === 'staff_permissions_changed')).toBe(false);
    // Business notifications stay with the people on that business.
    expect((await inbox(opA.token)).every((n: any) => !n.business_id || n.business_id === A.id)).toBe(true);
  });

  it('15, 16, 17. onboarding and client links use the branded address and belong to one business', async () => {
    const mk = async (name: string) => {
      const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: `${name} Owner`, businessName: name, contactEmail: `${name.toLowerCase()}@client.test` } });
      const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
      return { id: b.body.id as string, url: link.body.url as string };
    };
    const one = await mk('Gamma');
    const two = await mk('Delta');
    for (const l of [one, two]) expect(l.url).toMatch(/^https:\/\/app\.ellengreat\.com\/onboard\/[\w-]{40,}$/);
    expect(one.url).not.toBe(two.url);
    // Each link opens its own business and no other.
    const forms = (url: string) => h.call('GET', '/v1/onboarding/forms', { headers: { 'x-onboarding-token': url.split('/onboard/')[1]! } });
    expect((await forms(one.url)).body.businessName).toBe('Gamma');
    expect((await forms(two.url)).body.businessName).toBe('Delta');
    // A guessed or altered token opens nothing.
    expect((await forms(one.url.slice(0, -4) + 'AAAA')).status).toBe(401);
    // A new link replaces the old one.
    const fresh = await h.call('POST', `/v1/businesses/${one.id}/onboarding-link`, { token: h.superToken });
    expect((await forms(one.url)).status).toBe(401);
    expect((await forms(fresh.body.url)).status).toBe(200);
    // Staff follow progress on the business's own page.
    expect((await h.call('GET', `/v1/businesses/${one.id}/submissions`, { token: h.superToken })).status).toBe(200);
    // Every link that was emailed or shown uses the branded address, never the hosting one.
    const texts = h.mailer.outbox.map((m) => m.text).filter((t) => /https?:\/\//.test(t));
    expect(texts.length).toBeGreaterThan(5);
    for (const t of texts) {
      expect(t).not.toMatch(/onrender\.com/);
      for (const u of t.match(/https?:\/\/[^\s)]+/g) ?? []) expect(new URL(u).host).toBe('app.ellengreat.com');
    }
  });

  it('17. a page opened at the hosting address is sent to the branded address', () => {
    const to = brandedAddressRedirect({ APP_BASE_URL: 'https://app.ellengreat.com', STAFF_BASE_URL: undefined });
    expect(to('ellen-great.onrender.com', '/login')).toBe('https://app.ellengreat.com/login');
    expect(to('ellen-great.onrender.com', '/onboard/abc?x=1')).toBe('https://app.ellengreat.com/onboard/abc?x=1');
    expect(to('app.ellengreat.com', '/login')).toBeNull();
    expect(to('app.ellengreat.com:443', '/login')).toBeNull();
    // The API and the health check stay where they are.
    expect(to('ellen-great.onrender.com', '/health')).toBeNull();
    expect(to('ellen-great.onrender.com', '/v1/config')).toBeNull();
    // Never to another site.
    expect(to('ellen-great.onrender.com', '//evil.example/x')).toBe('https://app.ellengreat.com/');
    const split = brandedAddressRedirect({ APP_BASE_URL: 'https://app.ellengreat.com', STAFF_BASE_URL: 'https://team.ellengreat.com' });
    expect(split('ellen-great.onrender.com', '/staff/login')).toBe('https://team.ellengreat.com/staff/login');
    expect(split('team.ellengreat.com', '/staff/login')).toBeNull();
  });
});
