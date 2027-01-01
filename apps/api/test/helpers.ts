import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp, type AppDeps } from '../src/app';
import { loadConfig } from '../src/config';
import { createPgliteDatabase } from '../src/db/pglite';
import { migrate } from '../src/db/migrate';
import { seedSuperAdmin } from '../src/db/seed';
import { currentTotp } from '../src/auth/totp';
import { OutboxMailer } from '../src/lib/mailer';
import { LocalStorage } from '../src/lib/storage';
import type { Database } from '../src/db/types';

/** Answers that pass the submit check for each onboarding section, with `extra` merged in. */
export const ANSWERS: Record<string, Record<string, unknown>> = {
  business_profile: { businessType: 'Restaurant', operatingModels: ['Dine-in', 'Takeaway'], country: 'NG', region: 'Lagos', city: 'Ikeja', address: '1 Test Road', currency: 'NGN' },
  ingredients: { ingredients: [{ name: 'Test ingredient', category: 'Vegetables', purchaseQty: '1', purchaseUnit: 'Kilogram (kg)', price: '500' }] },
  ingredient_yield: { yields: [] },
  packaging: { items: [] },
  // A recipe picks its ingredients from the client's own list, so that list is sent first.
  recipes: { recipes: [{ name: 'Test dish', category: 'Main Meals', ingredients: [{ ingredient: 'Test ingredient', qty: '1', unit: 'Kilogram (kg)' }], batchQty: 'one pot', outputQty: '10', outputUnit: 'Portion', saleableQty: '10', sellingPrice: '1000', priceFor: 'One portion' }] },
  direct_costs: { none: 'yes', costs: [] },
  operating_costs: { expenses: [{ category: 'Rent', description: 'Shop rent', amount: '100000', frequency: 'Monthly', period: '2026-10' }], projected: [] },
  sales_history: { productSales: [{ product: 'Test dish', qtySold: '50', revenue: '50000', period: '2026-10' }] },
  projected_figures: { figures: [] },
};
export const answers = (section: string, extra: Record<string, unknown> = {}) => ({ ...ANSWERS[section], ...extra });

export const PASSWORD = 'correct-horse-battery-9';
export const SUPER_EMAIL = 'owner@example.test';

export type Harness = Awaited<ReturnType<typeof setup>>;

export async function setup(opts: { rateLimit?: boolean; env?: Record<string, string>; /** Stand in for a working mail provider. */ mailDelivers?: boolean; /** Host header sent when a call gives none. */ host?: string; /** Stands in for Paystack. */ paystack?: import('../src/lib/paystack').Paystack } = {}) {
  const config = loadConfig({
    NODE_ENV: 'test',
    API_BASE_URL: 'http://api.test',
    STORAGE_DIR: mkdtempSync(path.join(tmpdir(), 'egf-storage-')),
    ...opts.env,
  });
  const db: Database = createPgliteDatabase();
  await migrate(db);
  await seedSuperAdmin(db, SUPER_EMAIL, 'Owner', PASSWORD);
  const mailer = new OutboxMailer(() => {}, { delivers: opts.mailDelivers });
  const storage = new LocalStorage(config.STORAGE_DIR, config.URL_SIGNING_SECRET, config.API_BASE_URL);
  const { app, deps } = await buildApp({ config, db, mailer, storage, rateLimit: opts.rateLimit, paystack: opts.paystack });
  await app.ready();

  const totpSecrets = new Map<string, string>();
  const defaultHost = opts.host;

  async function call(method: InjectOptions['method'], url: string, opts: { token?: string; body?: unknown; headers?: Record<string, string>; payload?: string | Buffer } = {}) {
    const headers: Record<string, string> = { ...(defaultHost ? { host: defaultHost } : {}), ...(opts.headers ?? {}) };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const res = await app.inject({ method, url, headers, ...(opts.payload !== undefined ? { payload: opts.payload } : opts.body !== undefined ? { payload: opts.body as object } : {}) });
    let json: any = null;
    try {
      json = res.body ? JSON.parse(res.body) : null;
    } catch {
      json = res.body;
    }
    return { status: res.statusCode, body: json, raw: res };
  }

  async function staffLogin(email: string, password = PASSWORD): Promise<string> {
    const r1 = await call('POST', '/v1/auth/staff/login', { body: { email, password } });
    if (r1.status !== 200) throw new Error(`login failed ${r1.status} ${JSON.stringify(r1.body)}`);
    if (r1.body.secret) totpSecrets.set(email, r1.body.secret);
    const secret = totpSecrets.get(email)!;
    const r2 = await call('POST', '/v1/auth/staff/2fa', { body: { challengeToken: r1.body.challengeToken, code: currentTotp(secret) } });
    if (r2.status !== 200) throw new Error(`2fa failed ${r2.status} ${JSON.stringify(r2.body)}`);
    return r2.body.accessToken;
  }

  function lastTokenFor(email: string): string {
    const mail = [...mailer.outbox].reverse().find((m) => m.to === email && /token=/.test(m.text));
    if (!mail) throw new Error(`no token mail for ${email}`);
    return /token=([\w-]+)/.exec(mail.text)![1]!;
  }

  const superToken = await staffLogin(SUPER_EMAIL);

  async function createStaff(role: 'admin' | 'consultant', email: string, perms?: { canApproveReports?: boolean; canAssignConsultants?: boolean; canManageWorkspaces?: boolean }) {
    const r = await call('POST', '/v1/staff', { token: superToken, body: { email, fullName: email.split('@')[0], role } });
    if (r.status !== 201) throw new Error(`create staff ${r.status} ${JSON.stringify(r.body)}`);
    const reset = await call('POST', '/v1/auth/password/reset', { body: { token: lastTokenFor(email), password: PASSWORD } });
    if (reset.status !== 204) throw new Error(`reset ${reset.status} ${JSON.stringify(reset.body)}`);
    if (perms) {
      await call('PUT', `/v1/staff/${r.body.id}/permissions`, {
        token: superToken,
        body: { canApproveReports: false, canAssignConsultants: false, canManageWorkspaces: false, ...perms },
      });
    }
    return { id: r.body.id as string, token: await staffLogin(email) };
  }

  /** Business taken all the way to an active, licensed workspace with a logged-in client. */
  async function activeBusiness(name: string, consultantId: string | null) {
    const email = `${name.toLowerCase().replace(/\W/g, '')}@client.test`;
    const b = await call('POST', '/v1/businesses', { token: superToken, body: { clientName: `${name} Owner`, businessName: name, contactEmail: email, internalNotes: `INTERNAL-${name}` } });
    if (b.status !== 201) throw new Error(`business ${b.status} ${JSON.stringify(b.body)}`);
    const id = b.body.id as string;
    if (consultantId) await call('PUT', `/v1/businesses/${id}/assignment`, { token: superToken, body: { consultantId } });
    const link = await call('POST', `/v1/businesses/${id}/onboarding-link`, { token: superToken });
    const onboardingToken = link.body.url.split('/onboard/')[1]!;
    // What a client submits at onboarding becomes ingredient, recipe, expense and sales records
    // by itself (phase 2A). These businesses start with an empty workspace, so the client gives
    // the profile only and the team marks the other sections as not applicable.
    const forms = await call('GET', '/v1/onboarding/forms', { headers: { 'x-onboarding-token': onboardingToken } });
    for (const f of forms.body.forms) {
      if (f.section === 'business_profile') await call('PUT', `/v1/onboarding/submissions/${f.section}`, { headers: { 'x-onboarding-token': onboardingToken }, body: { payload: answers(f.section), submit: true } });
      else await call('POST', `/v1/businesses/${id}/submissions/${f.section}/waive`, { token: superToken, body: { reason: 'Entered by the team in the workspace' } });
    }
    const subs = await call('GET', `/v1/businesses/${id}/submissions`, { token: superToken });
    for (const s of subs.body.submissions) if (s.status === 'submitted') await call('POST', `/v1/submissions/${s.id}/validate`, { token: superToken });
    const act = await call('POST', `/v1/businesses/${id}/activate`, { token: superToken, body: { licence: { startsOn: '2026-01-01', expiresOn: '2099-12-31' } } });
    if (act.status !== 200) throw new Error(`activate ${act.status} ${JSON.stringify(act.body)}`);
    await call('POST', '/v1/auth/password/reset', { body: { token: lastTokenFor(email), password: PASSWORD } });
    const login = await call('POST', '/v1/auth/client/login', { body: { email, password: PASSWORD } });
    if (login.status !== 200) throw new Error(`client login ${login.status} ${JSON.stringify(login.body)}`);
    return { id, email, clientToken: login.body.accessToken as string, onboardingToken };
  }

  return { app, db, deps: deps as AppDeps, mailer, config, call, staffLogin, superToken, createStaff, activeBusiness, lastTokenFor };
}

/** The refresh-token cookie a sign-in or refresh set, as a Cookie header (fix list M11). */
export function refreshCookie(res: { raw: { headers: Record<string, unknown> } }, kind: 'staff' | 'client' = 'client') {
  const set = ([] as string[]).concat((res.raw.headers['set-cookie'] as string | string[] | undefined) ?? []);
  const c = set.map((x) => x.split(';')[0]!).find((x) => x.startsWith(`egf_rt_${kind}=`) && x.length > `egf_rt_${kind}=`.length);
  if (!c) throw new Error(`no ${kind} refresh cookie in the response`);
  return { cookie: c };
}

export async function teardown(h: { app: FastifyInstance; db: Database }) {
  await h.app.close();
  await h.db.close();
}
