/**
 * Staff and clients on separate addresses (STAFF_BASE_URL). The staff console answers only at
 * the staff host; the client portal, onboarding and client sign-in only at the client host.
 * The other side's routes answer "not found", whatever token is presented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answers, setup, teardown, PASSWORD, SUPER_EMAIL, type Harness } from './helpers';
import { loadConfig } from '../src/config';

let h: Harness;
const STAFF = { host: 'staff.test' };
const PORTAL = { host: 'portal.test' };

beforeAll(async () => {
  h = await setup({ env: { APP_BASE_URL: 'https://portal.test', STAFF_BASE_URL: 'https://staff.test' }, host: STAFF.host });
});
afterAll(() => teardown(h));

describe('separate staff and client addresses', () => {
  it('each address says which side it serves', async () => {
    expect((await h.call('GET', '/v1/config', { headers: STAFF })).body.area).toBe('staff');
    expect((await h.call('GET', '/v1/config', { headers: PORTAL })).body.area).toBe('client');
    // An address that is neither (for example the host's own default name) is treated as the client side.
    expect((await h.call('GET', '/v1/config', { headers: { host: 'ellen-great.onrender.com' } })).body.area).toBe('client');
  });

  it('staff sign-in and staff tokens do not work at the client address', async () => {
    expect((await h.call('POST', '/v1/auth/staff/login', { headers: PORTAL, body: { email: SUPER_EMAIL, password: PASSWORD } })).status).toBe(404);
    expect((await h.call('GET', '/v1/businesses', { headers: PORTAL, token: h.superToken })).status).toBe(404);
    expect((await h.call('GET', '/v1/me', { headers: PORTAL, token: h.superToken })).status).toBe(404);
    expect((await h.call('GET', '/v1/businesses', { headers: STAFF, token: h.superToken })).status).toBe(200);
    const denied = (await h.call('GET', '/v1/audit?action=access.denied&limit=50', { token: h.superToken })).body.items;
    expect(denied.some((e: any) => e.after?.reason === 'client address')).toBe(true);
  });

  it('links point at the right address, and a set-password link works only at its own', async () => {
    const created = await h.call('POST', '/v1/staff', { token: h.superToken, body: { email: 'kemi@staff.test', fullName: 'Kemi', role: 'consultant' } });
    expect(created.status).toBe(201);
    const mail = [...h.mailer.outbox].reverse().find((m) => m.to === 'kemi@staff.test')!;
    expect(mail.text).toContain('https://staff.test/reset-password?token=');
    expect(mail.text).toContain('&for=staff');
    const token = h.lastTokenFor('kemi@staff.test');
    // Opened at the client address it is refused, and not used up.
    expect((await h.call('POST', '/v1/auth/password/reset', { headers: PORTAL, body: { token, password: PASSWORD } })).status).toBe(400);
    expect((await h.call('POST', '/v1/auth/password/reset', { headers: STAFF, body: { token, password: PASSWORD } })).status).toBe(204);

    expect((await h.call('POST', '/v1/auth/password/forgot', { headers: PORTAL, body: { email: 'kemi@staff.test', accountType: 'staff' } })).status).toBe(404);
    expect((await h.call('POST', '/v1/auth/password/forgot', { headers: STAFF, body: { email: 'kemi@staff.test', accountType: 'staff' } })).status).toBe(202);
    expect([...h.mailer.outbox].reverse().find((m) => m.to === 'kemi@staff.test')!.text).toContain('https://staff.test/reset-password?token=');
  });

  it('onboarding, client sign-in and client tokens work only at the client address', async () => {
    const email = 'owner@portal-grill.test';
    const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Owner', businessName: 'Portal Grill', contactEmail: email } });
    const id = b.body.id as string;
    const link = await h.call('POST', `/v1/businesses/${id}/onboarding-link`, { token: h.superToken });
    expect(link.body.url.startsWith('https://portal.test/onboarding?token=')).toBe(true);
    const onb = { 'x-onboarding-token': new URL(link.body.url).searchParams.get('token')! };
    expect((await h.call('GET', '/v1/onboarding/forms', { headers: { ...STAFF, ...onb } })).status).toBe(404);
    const forms = await h.call('GET', '/v1/onboarding/forms', { headers: { ...PORTAL, ...onb } });
    expect(forms.status).toBe(200);
    for (const f of forms.body.forms) {
      await h.call('PUT', `/v1/onboarding/submissions/${f.section}`, { headers: { ...PORTAL, ...onb }, body: { payload: answers(f.section), submit: true } });
    }
    for (const s of (await h.call('GET', `/v1/businesses/${id}/submissions`, { token: h.superToken })).body.submissions) {
      await h.call('POST', `/v1/submissions/${s.id}/validate`, { token: h.superToken });
    }
    expect((await h.call('POST', `/v1/businesses/${id}/activate`, { token: h.superToken, body: { licence: { startsOn: '2026-01-01', expiresOn: '2099-12-31' } } })).status).toBe(200);
    const activation = [...h.mailer.outbox].reverse().find((m) => m.to === email)!;
    expect(activation.text).toContain('https://portal.test/reset-password?token=');
    expect(activation.text).not.toContain('for=staff');
    const token = h.lastTokenFor(email);
    expect((await h.call('POST', '/v1/auth/password/reset', { headers: STAFF, body: { token, password: PASSWORD } })).status).toBe(400);
    expect((await h.call('POST', '/v1/auth/password/reset', { headers: PORTAL, body: { token, password: PASSWORD } })).status).toBe(204);

    expect((await h.call('POST', '/v1/auth/client/login', { headers: STAFF, body: { email, password: PASSWORD } })).status).toBe(404);
    const login = await h.call('POST', '/v1/auth/client/login', { headers: PORTAL, body: { email, password: PASSWORD } });
    expect(login.status).toBe(200);
    const clientToken = login.body.accessToken;
    expect((await h.call('GET', '/v1/me', { headers: PORTAL, token: clientToken })).status).toBe(200);
    expect((await h.call('GET', '/v1/me', { headers: STAFF, token: clientToken })).status).toBe(404);
    expect((await h.call('GET', '/v1/me/reports', { headers: STAFF, token: clientToken })).status).toBe(404);
  });

  it('production needs both addresses on https once they are separate', () => {
    const prod = { NODE_ENV: 'production', DATABASE_URL: 'postgres://x', JWT_SECRET: 'j'.repeat(40), URL_SIGNING_SECRET: 'u'.repeat(40), MAIL_DRIVER: 'off' };
    expect(() => loadConfig({ ...prod, APP_BASE_URL: 'https://portal.test', STAFF_BASE_URL: 'http://staff.test' })).toThrow(/https/);
    expect(loadConfig({ ...prod, APP_BASE_URL: 'https://portal.test', STAFF_BASE_URL: 'https://staff.test' }).STAFF_BASE_URL).toBe('https://staff.test');
  });
});
