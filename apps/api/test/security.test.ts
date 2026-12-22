/**
 * Phase 1 security demonstration (spec 1.20/1.21, milestone M3):
 * cross-client access is refused through URLs, API calls and file links.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answers, setup, teardown, PASSWORD, type Harness } from './helpers';

let h: Harness;
let consultantA: { id: string; token: string };
let consultantB: { id: string; token: string };
let adminNoPerms: { id: string; token: string };
let A: Awaited<ReturnType<Harness['activeBusiness']>>;
let B: Awaited<ReturnType<Harness['activeBusiness']>>;
let docB: string;
let ingredientB: string;
let recipeB: string;

beforeAll(async () => {
  h = await setup();
  consultantA = await h.createStaff('consultant', 'ca@staff.test');
  consultantB = await h.createStaff('consultant', 'cb@staff.test');
  adminNoPerms = await h.createStaff('admin', 'admin@staff.test');
  A = await h.activeBusiness('Alpha Kitchen', consultantA.id);

  // Business B: upload a document during onboarding, before activation.
  const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Beta', businessName: 'Beta Bakery', contactEmail: 'beta@client.test' } });
  const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
  const tok = link.body.url.split('/onboard/')[1]!;
  const boundary = '----egf';
  const payload =
    `--${boundary}\r\nContent-Disposition: form-data; name="section"\r\n\r\nbusiness_profile\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="menu.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 secret beta menu\r\n--${boundary}--\r\n`;
  const up = await h.call('POST', '/v1/onboarding/documents', { headers: { 'x-onboarding-token': tok, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
  expect(up.status).toBe(201);
  docB = up.body.id;
  B = await (async () => {
    await h.call('PUT', `/v1/businesses/${b.body.id}/assignment`, { token: h.superToken, body: { consultantId: consultantB.id } });
    for (const f of (await h.call('GET', '/v1/onboarding/forms', { headers: { 'x-onboarding-token': tok } })).body.forms) {
      await h.call('PUT', `/v1/onboarding/submissions/${f.section}`, { headers: { 'x-onboarding-token': tok }, body: { payload: answers(f.section), submit: true } });
    }
    for (const s of (await h.call('GET', `/v1/businesses/${b.body.id}/submissions`, { token: h.superToken })).body.submissions) {
      await h.call('POST', `/v1/submissions/${s.id}/validate`, { token: consultantB.token });
    }
    await h.call('PUT', `/v1/businesses/${b.body.id}/licence`, { token: h.superToken, body: { startsOn: '2026-01-01', expiresOn: '2099-12-31', status: 'active' } });
    expect((await h.call('POST', `/v1/businesses/${b.body.id}/activate`, { token: h.superToken })).status).toBe(200);
    await h.call('POST', '/v1/auth/password/reset', { body: { token: h.lastTokenFor('beta@client.test'), password: PASSWORD } });
    const login = await h.call('POST', '/v1/auth/client/login', { body: { email: 'beta@client.test', password: PASSWORD } });
    return { id: b.body.id as string, email: 'beta@client.test', clientToken: login.body.accessToken as string, onboardingToken: tok };
  })();

  const ing = await h.call('POST', `/v1/businesses/${B.id}/ingredients`, {
    token: consultantB.token,
    body: { name: 'Flour', purchaseUnit: 'kg', qtyPerPack: '25', standardUnit: 'g', price: '30000' },
  });
  ingredientB = ing.body.ingredient.id;
  const rec = await h.call('POST', `/v1/businesses/${B.id}/recipes`, {
    token: consultantB.token,
    body: { name: 'Bread', expectedOutput: '10', expectedSaleableOutput: '10', lines: [{ ingredientId: ingredientB, qty: '500', unit: 'g' }] },
  });
  recipeB = rec.body.recipe.id;
});
afterAll(() => teardown(h));

describe('authentication', () => {
  it('rejects unauthenticated calls', async () => {
    expect((await h.call('GET', '/v1/businesses')).status).toBe(401);
    expect((await h.call('GET', '/v1/me/reports')).status).toBe(401);
  });
  it('rejects a forged token', async () => {
    expect((await h.call('GET', '/v1/businesses', { token: 'eyJhbGciOiJIUzI1NiJ9.eyJ0eXAiOiJzdGFmZiJ9.x' })).status).toBe(401);
  });
  it('requires a TOTP code after the password for staff', async () => {
    const r = await h.call('POST', '/v1/auth/staff/login', { body: { email: 'ca@staff.test', password: PASSWORD } });
    expect(r.body.accessToken).toBeUndefined();
    expect(r.body.twoFactor).toBe('verify');
    const bad = await h.call('POST', '/v1/auth/staff/2fa', { body: { challengeToken: r.body.challengeToken, code: '000000' } });
    expect(bad.status).toBe(401);
  });
  it('locks an account after repeated failures, and the counter survives the failed request', async () => {
    for (let i = 0; i < 5; i++) {
      await h.call('POST', '/v1/auth/client/login', { body: { email: B.email, password: 'wrong-password-1' } });
    }
    const r = await h.call('POST', '/v1/auth/client/login', { body: { email: B.email, password: PASSWORD } });
    expect(r.status).toBe(423);
  });
});

describe('consultant scope', () => {
  it('lists only assigned businesses', async () => {
    const r = await h.call('GET', '/v1/businesses', { token: consultantA.token });
    expect(r.body.items.map((b: any) => b.id)).toEqual([A.id]);
  });
  it.each([
    ['GET', () => `/v1/businesses/${B.id}`],
    ['GET', () => `/v1/businesses/${B.id}/submissions`],
    ['GET', () => `/v1/businesses/${B.id}/ingredients`],
    ['GET', () => `/v1/recipes/${recipeB}`],
    ['GET', () => `/v1/documents/${docB}/download-url`],
    ['POST', () => `/v1/businesses/${B.id}/onboarding-link`],
  ])('gets 404 for %s %s on another tenant', async (method, url) => {
    const r = await h.call(method as 'GET', url(), { token: consultantA.token, body: method === 'POST' ? {} : undefined });
    expect(r.status).toBe(404);
  });
  it('cannot change another tenant’s ingredient', async () => {
    const r = await h.call('PATCH', `/v1/ingredients/${ingredientB}`, { token: consultantA.token, body: { rowVersion: 1, price: '1' } });
    expect(r.status).toBe(404);
  });
  it('cannot build a recipe from another tenant’s ingredient id', async () => {
    const r = await h.call('POST', `/v1/businesses/${A.id}/recipes`, {
      token: consultantA.token,
      body: { name: 'Stolen', expectedOutput: '1', expectedSaleableOutput: '1', lines: [{ ingredientId: ingredientB, qty: '1', unit: 'g' }] },
    });
    expect(r.status).toBe(400);
  });
  it('cannot manage staff, licences or archive', async () => {
    expect((await h.call('GET', '/v1/staff', { token: consultantA.token })).status).toBe(403);
    expect((await h.call('PUT', `/v1/businesses/${A.id}/licence`, { token: consultantA.token, body: { startsOn: '2026-01-01', expiresOn: '2027-01-01', status: 'active' } })).status).toBe(403);
    expect((await h.call('POST', `/v1/businesses/${A.id}/archive`, { token: consultantA.token })).status).toBe(403);
  });
  it('records denied attempts in the audit log', async () => {
    const r = await h.call('GET', `/v1/audit?business_id=${B.id}`, { token: h.superToken });
    expect(r.body.items.some((e: any) => e.action === 'access.denied' && e.outcome === 'denied')).toBe(true);
  });
});

describe('client scope', () => {
  it('cannot reach any internal route', async () => {
    for (const url of ['/v1/businesses', '/v1/staff', '/v1/audit', `/v1/businesses/${A.id}`, `/v1/businesses/${A.id}/submissions`]) {
      const r = await h.call('GET', url, { token: A.clientToken });
      expect(r.status, url).toBe(403);
    }
  });
  it('cannot read another tenant’s records by id', async () => {
    expect((await h.call('GET', `/v1/recipes/${recipeB}`, { token: A.clientToken })).status).toBe(404);
    expect((await h.call('GET', `/v1/recipes/${recipeB}/cost`, { token: A.clientToken })).status).toBe(404);
    expect((await h.call('PATCH', `/v1/ingredients/${ingredientB}`, { token: A.clientToken, body: { rowVersion: 1, price: '1' } })).status).toBe(404);
  });
  it('cannot get a link to another tenant’s file', async () => {
    expect((await h.call('GET', `/v1/documents/${docB}/download-url`, { token: A.clientToken })).status).toBe(404);
  });
  it('/me routes ignore any business id supplied by the client', async () => {
    const r = await h.call('GET', `/v1/me/ingredients?business_id=${B.id}`, { token: A.clientToken });
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([]);
  });
  it('cannot change fields outside the permitted set', async () => {
    const ing = await h.call('POST', '/v1/me/ingredients', { token: A.clientToken, body: { name: 'Salt', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '500' } });
    expect(ing.status).toBe(201);
    const r = await h.call('PATCH', `/v1/ingredients/${ing.body.ingredient.id}`, { token: A.clientToken, body: { rowVersion: ing.body.ingredient.row_version, standardUnit: 'kg' } });
    expect(r.status).toBe(403);
    const ok = await h.call('PATCH', `/v1/ingredients/${ing.body.ingredient.id}`, { token: A.clientToken, body: { rowVersion: ing.body.ingredient.row_version, price: '600' } });
    expect(ok.status).toBe(200);
  });
  it('never sees internal notes', async () => {
    const r = await h.call('GET', '/v1/me', { token: A.clientToken });
    expect(JSON.stringify(r.body)).not.toContain('INTERNAL-');
  });
  it('cannot use the onboarding link after activation', async () => {
    const r = await h.call('GET', '/v1/onboarding/forms', { headers: { 'x-onboarding-token': A.onboardingToken } });
    expect([401, 403]).toContain(r.status);
  });
});

describe('file links', () => {
  it('serves a file through a valid signed link and refuses a tampered one', async () => {
    const link = await h.call('GET', `/v1/documents/${docB}/download-url`, { token: consultantB.token });
    expect(link.status).toBe(200);
    const url = new URL(link.body.url);
    const ok = await h.call('GET', url.pathname + url.search);
    expect(ok.status).toBe(200);
    expect(ok.raw.body).toContain('secret beta menu');

    const tampered = new URL(link.body.url);
    tampered.searchParams.set('key', tampered.searchParams.get('key')!.replace(B.id, A.id));
    expect((await h.call('GET', tampered.pathname + tampered.search)).status).toBe(403);

    const expired = new URL(link.body.url);
    expired.searchParams.set('exp', '1000');
    expect((await h.call('GET', expired.pathname + expired.search)).status).toBe(403);
  });
});

describe('role and permission rules', () => {
  it('the SuperAdmin cannot be deactivated or demoted through the API', async () => {
    const me = await h.call('GET', '/v1/me', { token: h.superToken });
    expect((await h.call('POST', `/v1/staff/${me.body.id}/deactivate`, { token: h.superToken })).status).toBe(403);
    expect((await h.call('PATCH', `/v1/staff/${me.body.id}`, { token: h.superToken, body: { rowVersion: me.body.row_version ?? 1, role: 'admin' } })).status).toBe(403);
  });
  it('an Admin without the flag cannot approve reports or assign consultants', async () => {
    await h.call('PUT', `/v1/businesses/${A.id}/assignment`, { token: h.superToken, body: { consultantId: consultantA.id, adminIds: [adminNoPerms.id] } });
    const rep = await h.call('POST', '/v1/reports', { token: adminNoPerms.token, body: { businessId: A.id, type: 'costing', title: 'Q1' } });
    expect(rep.status).toBe(201);
    await h.call('POST', `/v1/reports/${rep.body.id}/submit`, { token: adminNoPerms.token });
    expect((await h.call('POST', `/v1/reports/${rep.body.id}/approve`, { token: adminNoPerms.token })).status).toBe(403);
    expect((await h.call('PUT', `/v1/businesses/${A.id}/assignment`, { token: adminNoPerms.token, body: { consultantId: null } })).status).toBe(403);
  });
  // Owner's decision, 22 Dec 2026 (task 01): an Admin sees every business; only Operators are limited.
  it('an Admin sees every business, an Operator only their own', async () => {
    const r = await h.call('GET', '/v1/businesses?limit=200', { token: adminNoPerms.token });
    expect(r.body.items.map((b: any) => b.id)).toEqual(expect.arrayContaining([A.id, B.id]));
    expect((await h.call('GET', '/v1/businesses', { token: consultantA.token })).body.items.map((b: any) => b.id)).toEqual([A.id]);
  });
});
