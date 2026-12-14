/**
 * One test per entry in the developer fix list of 11 December 2026, named by its ID.
 * Each runs the entry's own "done when" check through the API.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { setup, teardown, PASSWORD, type Harness } from './helpers';

let h: Harness;
let consultant: { id: string; token: string };
let A: Awaited<ReturnType<Harness['activeBusiness']>>;

beforeAll(async () => {
  h = await setup();
  consultant = await h.createStaff('consultant', 'cons@staff.test', { canApproveReports: true });
  A = await h.activeBusiness('Alpha Kitchen', consultant.id);
});
afterAll(() => teardown(h));

const B = () => `/v1/businesses/${A.id}`;
const ingredient = async (body: Record<string, unknown>, token = consultant.token) =>
  h.call('POST', `${B()}/ingredients`, { token, body: { packCount: '1', ...body } });
const recipeWith = async (name: string, lines: { ingredientId: string; qty: string; unit: string }[], extra: Record<string, unknown> = {}) =>
  h.call('POST', `${B()}/recipes`, { token: consultant.token, body: { name, expectedOutput: '1', expectedSaleableOutput: '1', lines, ...extra } });

async function downloadExport(path: string, token: string, body?: unknown) {
  const job = await h.call('POST', path, { token, body });
  expect(job.status).toBe(202);
  await h.deps.queue.drain();
  const statusUrl = path.startsWith('/v1/me') ? `/v1/me/exports/${job.body.id}` : `/v1/exports/${job.body.id}`;
  const status = await h.call('GET', statusUrl, { token });
  expect(status.body.status).toBe('done');
  return status.body as { url: string | null; files: { table: string; rows: number; url: string }[] | null };
}
const fetchFile = async (signed: string) => {
  const url = new URL(signed);
  return (await h.call('GET', url.pathname + url.search)).raw.body;
};

describe('H1: email', () => {
  it('refuses to start in production without a mail decision', () => {
    const prod = { NODE_ENV: 'production', DATABASE_URL: 'postgres://x', JWT_SECRET: 'j'.repeat(40), URL_SIGNING_SECRET: 'u'.repeat(40) };
    expect(() => loadConfig(prod)).toThrow(/MAIL_DRIVER/);
    expect(() => loadConfig({ ...prod, MAIL_DRIVER: 'log' })).toThrow(/MAIL_DRIVER/);
    expect(() => loadConfig({ ...prod, MAIL_DRIVER: 'smtp' })).toThrow(/SMTP_HOST/);
    expect(loadConfig({ ...prod, MAIL_DRIVER: 'off' }).MAIL_DRIVER).toBe('off');
    expect(loadConfig({ ...prod, MAIL_DRIVER: 'smtp', SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'a@example.com' }).SMTP_PORT).toBe(587);
  });

  it('with the provider switched off, the SuperAdmin copies the set-password link from the response', async () => {
    const r = await h.call('POST', '/v1/staff', { token: h.superToken, body: { email: 'new-admin@staff.test', fullName: 'New Admin', role: 'admin' } });
    expect(r.status).toBe(201);
    expect(r.body.emailDelivered).toBe(false);
    const token = new URL(r.body.setPasswordUrl).searchParams.get('token')!;
    expect((await h.call('POST', '/v1/auth/password/reset', { body: { token, password: PASSWORD } })).status).toBe(204);
    await h.staffLogin('new-admin@staff.test'); // throws if the new Admin cannot sign in
    expect((await h.call('GET', '/v1/config')).body.emailEnabled).toBe(false);
  });

  it('a new link can be issued for staff and for the client, and the old screen text is never needed', async () => {
    const staff = await h.call('POST', `/v1/staff/${consultant.id}/password-link`, { token: h.superToken });
    expect(staff.status).toBe(200);
    expect(staff.body.setPasswordUrl).toContain('/reset-password?token=');
    const client = await h.call('POST', `${B()}/client-account/password-link`, { token: h.superToken });
    expect(client.body.setPasswordUrl).toContain('/reset-password?token=');
    expect(client.body.sentTo).toBe(A.email);
    // A consultant cannot mint a sign-in link for a client.
    expect((await h.call('POST', `${B()}/client-account/password-link`, { token: consultant.token })).status).toBe(403);
  });

  it('activation and the onboarding link report whether the email went out, and the log records it', async () => {
    const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Mail Owner', businessName: 'Mail Test', contactEmail: 'mail@client.test' } });
    const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
    expect(link.body.emailDelivered).toBe(false);
    expect(link.body.url).toContain('/onboarding?token=');
    const rows = (await h.db.transaction((q) => q.query(`SELECT status, sent_at FROM notifications WHERE business_id = '${b.body.id}' AND template = 'onboarding_link'`))).rows;
    expect(rows).toEqual([{ status: 'skipped', sent_at: null }]);
    const forgot = await h.call('POST', '/v1/auth/password/forgot', { body: { email: 'nobody@example.test', accountType: 'client' } });
    expect(forgot.body.emailEnabled).toBe(false);
    expect(forgot.body.message).not.toMatch(/has been sent/);
  });

  it('with a working provider the link stays out of the response', async () => {
    const live = await setup({ mailDelivers: true });
    try {
      const r = await live.call('POST', '/v1/staff', { token: live.superToken, body: { email: 'emailed@staff.test', fullName: 'Emailed', role: 'admin' } });
      expect(r.body.emailDelivered).toBe(true);
      expect(r.body.setPasswordUrl).toBeNull();
      expect(live.mailer.outbox.at(-1)!.to).toBe('emailed@staff.test');
      expect((await live.call('GET', '/v1/config')).body.emailEnabled).toBe(true);
    } finally {
      await teardown(live);
    }
  });
});

describe('H2: client export is built from an allowlist', () => {
  it('no staff-only field appears in the client file, in JSON or CSV', async () => {
    const ing = (await ingredient({ name: 'Export rice', purchaseUnit: 'kg', qtyPerPack: '50', standardUnit: 'g', price: '90000' })).body.ingredient;
    const recipe = (await recipeWith('Export jollof', [{ ingredientId: ing.id, qty: '200', unit: 'g' }])).body.recipe;
    const plant = [
      await h.call('POST', `/v1/recipes/${recipe.id}/competitors`, { token: consultant.token, body: { product: 'Jollof', competitor: 'SECRET-COMPETITOR', price: '2500', notes: 'SECRET-COMPETITOR-NOTE' } }),
      await h.call('POST', `${B()}/expenses`, { token: consultant.token, body: { description: 'Rent', amount: '100000', period: '2026-09', classification: 'overhead', notes: 'SECRET-EXPENSE-NOTE' } }),
      await h.call('PUT', `${B()}/revenue/2026-09`, { token: consultant.token, body: { revenue: '1000000' } }),
      await h.call('POST', `${B()}/overhead-rate/calculate`, { token: consultant.token, body: { fromPeriod: '2026-09', toPeriod: '2026-09', notes: 'SECRET-RATE-NOTE', assumptions: 'SECRET-ASSUMPTION' } }),
      await h.call('PUT', `${B()}/licence`, { token: h.superToken, body: { startsOn: '2026-01-01', expiresOn: '2099-12-31', status: 'active', note: 'SECRET-LICENCE-NOTE' } }),
    ];
    expect(plant.map((p) => p.status)).toEqual([201, 201, 200, 201, 200]);

    const json = await fetchFile((await downloadExport('/v1/me/export', A.clientToken)).url!);
    const csv = await downloadExport('/v1/me/export', A.clientToken, { format: 'csv' });
    const csvText = (await Promise.all(csv.files!.map((f) => fetchFile(f.url)))).join('\n');
    for (const text of [json, csvText]) {
      for (const secret of ['SECRET-', 'INTERNAL-', 'internal_notes', 'storage_key', 'created_by', 'validated_by', 'approved_by', 'uploaded_by', 'assigned_consultant_id', consultant.id]) {
        expect(text, secret).not.toContain(secret);
      }
    }
    const data = JSON.parse(json).data;
    expect(Object.keys(data)).not.toContain('competitors');
    expect(Object.keys(data)).not.toContain('analyses');
    expect(Object.keys(data.licences[0]).sort()).toEqual(['expires_on', 'starts_on', 'status']); // no history, no ids
    expect(data.ingredients.some((i: any) => i.name === 'Export rice')).toBe(true);
    expect(csv.files!.map((f) => f.table)).toContain('ingredients');
  });

  it('the staff export still carries the internal records, with the activity log', async () => {
    const text = await fetchFile((await downloadExport(`${B()}/export`, h.superToken)).url!);
    expect(text).toContain('SECRET-COMPETITOR-NOTE');
    const data = JSON.parse(text).data;
    expect(data.audit_log.length).toBeGreaterThan(0);
    expect(data).toHaveProperty('menu_observations');
  });
});

describe('H6: pack and custom units', () => {
  it('"1 carton of 4 x 5 L" and "1 tin" both save, and 0.5 tin costs correctly', async () => {
    const oil = await ingredient({ name: 'Vegetable oil', purchaseUnit: 'carton', qtyPerPack: '1', standardUnit: 'ml', price: '52000', customUnit: 'carton', customUnitQty: '20', customUnitContent: 'l' });
    expect(oil.status).toBe(201);
    expect(oil.body.ingredient.cost_per_standard_unit).toBe('2.600000');
    const tin = await ingredient({ name: 'Tomato paste', purchaseUnit: 'tin', qtyPerPack: '1', standardUnit: 'pc', price: '1200', customUnit: 'tin', customUnitQty: '1', customUnitContent: 'pc' });
    expect(tin.status).toBe(201);
    const r = await recipeWith('Stew', [
      { ingredientId: tin.body.ingredient.id, qty: '0.5', unit: 'tin' },
      { ingredientId: oil.body.ingredient.id, qty: '0.01', unit: 'Carton' },
    ]);
    expect(r.status).toBe(201);
    const costs = Object.fromEntries(r.body.recipe.lines.map((l: any) => [l.ingredient_name, l.line_cost]));
    expect(costs).toEqual({ 'Tomato paste': '600.0000', 'Vegetable oil': '520.0000' });

    // A pack name the ingredient does not define is still refused, on the ingredient and on a recipe line.
    expect((await ingredient({ name: 'Salt', purchaseUnit: 'sachet', qtyPerPack: '1', standardUnit: 'g', price: '100' })).status).toBe(400);
    expect((await recipeWith('Wrong unit', [{ ingredientId: oil.body.ingredient.id, qty: '1', unit: 'tin' }])).status).toBe(400);
    // Renaming the pack while a recipe still measures in it is refused.
    const rename = await h.call('PATCH', `/v1/ingredients/${tin.body.ingredient.id}`, { token: consultant.token, body: { rowVersion: tin.body.ingredient.row_version + 1, customUnit: 'can', purchaseUnit: 'can' } });
    expect(rename.status).toBe(409);
  });

  it('every pack word in the specification can be used', async () => {
    for (const name of ['pack', 'bag', 'carton', 'bottle', 'tin', 'sachet', 'container']) {
      const r = await ingredient({ name: `Item in a ${name}`, purchaseUnit: name, qtyPerPack: '2', standardUnit: 'g', price: '1000', customUnit: name, customUnitQty: '500', customUnitContent: 'g' });
      expect(r.status, name).toBe(201);
      expect(r.body.ingredient.cost_per_standard_unit, name).toBe('1.000000');
    }
  });
});

describe('M3: line costs keep full precision', () => {
  it('N100 for 3 kg, measured in mg, costs 3 kg at N100.00', async () => {
    const ing = (await ingredient({ name: 'Saffron', purchaseUnit: 'kg', qtyPerPack: '3', standardUnit: 'mg', price: '100' })).body.ingredient;
    expect(ing.usable_unit_cost).toBe('0.000033'); // the stored figure is for display only
    const r = await recipeWith('Precision', [{ ingredientId: ing.id, qty: '3', unit: 'kg' }]);
    expect(r.body.recipe.lines[0].line_cost).toBe('100.0000');
    expect(r.body.recipe.direct_cost_per_unit).toBe('100.0000');
  });
});
