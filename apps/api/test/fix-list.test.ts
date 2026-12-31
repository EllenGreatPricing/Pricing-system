/**
 * One test per entry in the developer fix list of 11 December 2026, named by its ID.
 * Each runs the entry's own "done when" check through the API.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { refreshCookie, answers, setup, teardown, PASSWORD, type Harness } from './helpers';
import { runLicenceReminders } from '../src/services/licence-reminders';
import { openSecret, sealSecret } from '../src/lib/secretbox';
import { withContext } from '../src/db/context';

let h: Harness;
let consultant: { id: string; token: string };
let A: Awaited<ReturnType<Harness['activeBusiness']>>;
let rentId: string;
let rateId: string;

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
    expect(link.body.url).toContain('/onboard/');
    const rows = (await h.db.transaction((q) => q.query(`SELECT status, sent_at FROM notifications WHERE business_id = '${b.body.id}' AND template = 'onboarding_link'`))).rows;
    expect(rows).toEqual([{ status: 'skipped', sent_at: null }]);
    // The invitation uses the client's wording, greets the business and carries its link in both bodies.
    const invite = h.mailer.outbox.find((m) => m.to === 'mail@client.test' && m.template === 'onboarding_link')!;
    expect(invite.subject).toBe('Your food costing onboarding with Ellen Great Consulting');
    expect(invite.text.startsWith('Hello Mail Test,\n\nWe are pleased to begin your food costing engagement with Ellen Great Consulting.')).toBe(true);
    expect(invite.text).toContain(`Start Your Onboarding: ${link.body.url}`);
    expect(invite.html).toContain(`<a href="${link.body.url}"`);
    expect(invite.html).toContain('>Start Your Onboarding</a>');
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
    rentId = plant[1]!.body.id;
    rateId = plant[3]!.body.overheadRate.id;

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

describe('M8, F3: retire and restore', () => {
  let uncosted: any;
  let reportId: string;

  it('F3: an uncosted product blocks a report until it is retired, then the report names it as not included', async () => {
    uncosted = (await recipeWith('Uncosted moi-moi', [])).body.recipe;
    expect(uncosted.calc_errors[0].code).toBe('NO_INGREDIENTS');
    const before = (await h.call('GET', `${B()}/analysis/dashboard?period=2026-11`, { token: consultant.token })).body.overview.products;
    const report = await h.call('POST', '/v1/reports', { token: consultant.token, body: { businessId: A.id, type: 'costing', title: 'Costing report' } });
    reportId = report.body.id;
    const blocked = await h.call('POST', `/v1/reports/${reportId}/submit`, { token: consultant.token });
    expect(blocked.status).toBe(409);
    expect(blocked.body.fields.blockers).toContain('Uncosted moi-moi');

    const retire = await h.call('POST', `/v1/recipes/${uncosted.id}/retire`, { token: consultant.token, body: { reason: 'Not sold any more' } });
    expect(retire.status).toBe(200);
    const submitted = await h.call('POST', `/v1/reports/${reportId}/submit`, { token: consultant.token });
    expect(submitted.status).toBe(200);
    expect(submitted.body.content.notIncluded).toEqual([{ name: 'Uncosted moi-moi', reason: 'Retired' }]);
    expect(submitted.body.content.warnings.join(' ')).toContain('Uncosted moi-moi');
    expect(submitted.body.content.recipes.map((r: any) => r.name)).not.toContain('Uncosted moi-moi');
    // It no longer counts on the dashboard or shows in the list, for staff or the client.
    expect((await h.call('GET', `${B()}/analysis/dashboard?period=2026-11`, { token: consultant.token })).body.overview.products).toBe(before - 1);
    expect((await h.call('GET', `${B()}/recipes`, { token: consultant.token })).body.items.map((r: any) => r.name)).not.toContain('Uncosted moi-moi');
    expect((await h.call('GET', '/v1/me/recipes', { token: A.clientToken })).body.items.map((r: any) => r.name)).not.toContain('Uncosted moi-moi');
    expect((await h.call('GET', `${B()}/recipes?retired=true`, { token: consultant.token })).body.items.map((r: any) => r.name)).toEqual(['Uncosted moi-moi']);
    const log = await h.call('GET', `/v1/audit?business_id=${A.id}&entity=recipes`, { token: h.superToken });
    expect(log.body.items.find((e: any) => e.action === 'recipe.retire').after.reason).toBe('Not sold any more');
  });

  it('a retired record cannot be edited, and can be restored', async () => {
    const current = (await h.call('GET', `/v1/recipes/${uncosted.id}`, { token: consultant.token })).body;
    const edit = await h.call('PATCH', `/v1/recipes/${uncosted.id}`, { token: consultant.token, body: { rowVersion: current.row_version, name: 'Renamed' } });
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe('RETIRED');
    expect((await h.call('POST', `/v1/recipes/${uncosted.id}/restore`, { token: consultant.token })).status).toBe(200);
    expect((await h.call('GET', `${B()}/recipes`, { token: consultant.token })).body.items.map((r: any) => r.name)).toContain('Uncosted moi-moi');
    await h.call('POST', `/v1/recipes/${uncosted.id}/retire`, { token: consultant.token }); // leave it out of later reports
    // A client cannot retire anything.
    expect((await h.call('POST', `/v1/recipes/${uncosted.id}/restore`, { token: A.clientToken })).status).toBe(403);
  });

  it('an ingredient a live recipe uses cannot be retired; expenses and competitor records can', async () => {
    const ing = (await ingredient({ name: 'Onion', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '900' })).body.ingredient;
    const r = (await recipeWith('Onion rings', [{ ingredientId: ing.id, qty: '100', unit: 'g' }])).body.recipe;
    const refused = await h.call('POST', `/v1/ingredients/${ing.id}/retire`, { token: consultant.token });
    expect(refused.status).toBe(409);
    expect(refused.body.fields.recipes).toContain('Onion rings');
    await h.call('POST', `/v1/recipes/${r.id}/retire`, { token: consultant.token });
    expect((await h.call('POST', `/v1/ingredients/${ing.id}/retire`, { token: consultant.token })).status).toBe(200);
    // The recipe cannot come back while its ingredient is retired.
    expect((await h.call('POST', `/v1/recipes/${r.id}/restore`, { token: consultant.token })).status).toBe(409);
    expect((await h.call('GET', `${B()}/ingredients`, { token: consultant.token })).body.items.map((i: any) => i.name)).not.toContain('Onion');

    const exp = (await h.call('POST', `${B()}/expenses`, { token: consultant.token, body: { description: 'Old generator', amount: '5000', period: '2026-10', classification: 'overhead' } })).body;
    expect((await h.call('POST', `/v1/expenses/${exp.id}/retire`, { token: consultant.token })).status).toBe(200);
    expect((await h.call('GET', `${B()}/expenses`, { token: consultant.token })).body.items.map((e: any) => e.description)).not.toContain('Old generator');
    expect((await h.call('GET', `${B()}/expenses?retired=true`, { token: consultant.token })).body.items.map((e: any) => e.description)).toEqual(['Old generator']);
  });

  it('L14: a report marks each costing approved or draft, and keeps the content of a rejected submission', async () => {
    const report = (await h.call('GET', `/v1/reports/${reportId}`, { token: consultant.token })).body;
    expect(report.content.recipes.every((r: any) => r.costing_status === 'draft')).toBe(true);
    expect(report.content.warnings.join(' ')).toMatch(/not yet approved/);
    const names = report.content.recipes.map((r: any) => r.name);
    expect((await h.call('POST', `/v1/reports/${reportId}/reject`, { token: h.superToken, body: { reason: 'Check the stew' } })).status).toBe(200);
    expect((await h.call('POST', `/v1/reports/${reportId}/submit`, { token: consultant.token })).body.version_no).toBe(2);
    const kept = await h.call('GET', `/v1/reports/${reportId}/rejected-versions`, { token: consultant.token });
    expect(kept.body.items).toHaveLength(1);
    expect(kept.body.items[0]).toMatchObject({ version_no: 1, reason: 'Check the stew' });
    expect(kept.body.items[0].content.recipes.map((r: any) => r.name)).toEqual(names);
    expect((await h.call('GET', `/v1/reports/${reportId}/rejected-versions`, { token: A.clientToken })).status).toBe(403);
  });
});

describe('U4: merging duplicate ingredients', () => {
  it('merging two "Rice" records leaves one, with every recipe line pointing at it', async () => {
    const keep = (await ingredient({ name: 'Rice', purchaseUnit: 'kg', qtyPerPack: '50', standardUnit: 'g', price: '90000' })).body.ingredient;
    // A second "Rice" is refused now, so this stands for a pair recorded before that check existed.
    expect((await ingredient({ name: 'rice ', purchaseUnit: 'kg', qtyPerPack: '25', standardUnit: 'g', price: '46000' })).body.code).toBe('DUPLICATE_NAME');
    const dup = (await ingredient({ name: 'Rice, old entry', purchaseUnit: 'kg', qtyPerPack: '25', standardUnit: 'g', price: '46000' })).body.ingredient;
    await h.db.execAsOwner(`UPDATE ingredients SET name = 'rice ' WHERE id = '${dup.id}'`);
    const r1 = (await recipeWith('Fried rice', [{ ingredientId: dup.id, qty: '1', unit: 'kg' }])).body.recipe;
    const r2 = (await recipeWith('White rice', [{ ingredientId: keep.id, qty: '500', unit: 'g' }])).body.recipe;
    expect(r1.lines[0].line_cost).toBe('1840.0000');
    expect((await h.call('GET', `${B()}/ingredients/duplicates`, { token: consultant.token })).body.groups.map((g: any) => g.normalized)).toContain('rice');

    const merged = await h.call('POST', `/v1/ingredients/${dup.id}/merge-into`, { token: consultant.token, body: { targetId: keep.id } });
    expect(merged.status).toBe(200);
    expect(merged.body.linesMoved).toBe(1);
    expect((await h.call('GET', `${B()}/ingredients/duplicates`, { token: consultant.token })).body.groups.map((g: any) => g.normalized)).not.toContain('rice');
    const live = (await h.call('GET', `${B()}/ingredients?search=rice`, { token: consultant.token })).body.items.filter((i: any) => i.name.trim().toLowerCase() === 'rice');
    expect(live.map((i: any) => i.id)).toEqual([keep.id]);
    for (const id of [r1.id, r2.id]) {
      const recipe = (await h.call('GET', `/v1/recipes/${id}`, { token: consultant.token })).body;
      expect(recipe.lines.map((l: any) => l.ingredient_id)).toEqual([keep.id]);
    }
    // Recosted at the kept record's price: 1 kg at 90,000 per 50 kg.
    expect((await h.call('GET', `/v1/recipes/${r1.id}`, { token: consultant.token })).body.lines[0].line_cost).toBe('1800.0000');
    const gone = (await h.call('GET', `${B()}/ingredients?retired=true`, { token: consultant.token })).body.items.find((i: any) => i.id === dup.id);
    expect(gone.merged_into_id).toBe(keep.id);
  });

  it('refuses a merge that would leave a recipe line in a unit the kept ingredient cannot use', async () => {
    const solid = (await ingredient({ name: 'Stock cube', purchaseUnit: 'pc', qtyPerPack: '50', standardUnit: 'pc', price: '2500' })).body.ingredient;
    const liquid = (await ingredient({ name: 'Stock', purchaseUnit: 'l', qtyPerPack: '1', standardUnit: 'ml', price: '1000' })).body.ingredient;
    await recipeWith('Broth', [{ ingredientId: liquid.id, qty: '200', unit: 'ml' }]);
    const r = await h.call('POST', `/v1/ingredients/${liquid.id}/merge-into`, { token: consultant.token, body: { targetId: solid.id } });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('INCOMPATIBLE_UNITS');
  });
});

describe('M6: an approved overhead rate whose inputs change', () => {
  it('editing September rent flags the rate on the overhead list and on each recipe', async () => {
    expect((await h.call('POST', `${B()}/overhead-rate/approve`, { token: consultant.token, body: { overheadRateId: rateId } })).status).toBe(200);
    const recipes = () => h.call('GET', `${B()}/recipes`, { token: consultant.token });
    expect((await recipes()).body.overheadRate).toMatchObject({ id: rateId, inputsChanged: false });

    const rent = (await h.call('GET', `${B()}/expenses`, { token: consultant.token })).body.items.find((e: any) => e.id === rentId);
    // A note is not an input: no flag.
    const note = await h.call('PATCH', `/v1/expenses/${rentId}`, { token: consultant.token, body: { rowVersion: rent.row_version, notes: 'Landlord called' } });
    expect(note.body.overheadRateInputsChanged).toBe(false);
    const edit = await h.call('PATCH', `/v1/expenses/${rentId}`, { token: consultant.token, body: { rowVersion: note.body.row_version, amount: '120000' } });
    expect(edit.body.overheadRateInputsChanged).toBe(true);

    const rates = (await h.call('GET', `${B()}/overhead-rates`, { token: consultant.token })).body.items;
    expect(rates.find((r: any) => r.id === rateId).inputs_changed_at).not.toBeNull();
    const list = await recipes();
    expect(list.body.overheadRate.inputsChanged).toBe(true);
    expect((await h.call('GET', `/v1/recipes/${list.body.items[0].id}`, { token: consultant.token })).body.overheadRate.inputsChanged).toBe(true);
    // The old rate stays in use until a new one is approved.
    expect(list.body.overheadRate.rate).toBe('0.100000');

    const next = await h.call('POST', `${B()}/overhead-rate/calculate`, { token: consultant.token, body: { fromPeriod: '2026-09', toPeriod: '2026-09' } });
    await h.call('POST', `${B()}/overhead-rate/approve`, { token: consultant.token, body: { overheadRateId: next.body.overheadRate.id } });
    expect((await recipes()).body.overheadRate).toMatchObject({ rate: '0.120000', inputsChanged: false });
  });

  it('a change outside the rate period raises no flag; revenue inside it does', async () => {
    const outside = await h.call('POST', `${B()}/expenses`, { token: consultant.token, body: { description: 'December diesel', amount: '9000', period: '2026-12', classification: 'overhead' } });
    expect(outside.body.overheadRateInputsChanged).toBe(false);
    const revenue = await h.call('PUT', `${B()}/revenue/2026-09`, { token: consultant.token, body: { revenue: '1200000' } });
    expect(revenue.body.overheadRateInputsChanged).toBe(true);
  });
});

// ── Phase 3: workflow ──────────────────────────────────────────────────
const LICENCE = { licence: { startsOn: '2026-01-01', expiresOn: '2099-12-31' } };
/** A business whose client has submitted `submit` and saved `draft` as drafts; the rest are never started. */
async function onboarding(name: string, email: string, submit: string[], draft: string[] = []) {
  const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: `${name} Owner`, businessName: name, contactEmail: email } });
  const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
  const headers = { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! };
  for (const s of submit) await h.call('PUT', `/v1/onboarding/submissions/${s}`, { headers, body: { payload: answers(s), submit: true } });
  for (const s of draft) await h.call('PUT', `/v1/onboarding/submissions/${s}`, { headers, body: { payload: { note: 'half done' } } });
  const url = `/v1/businesses/${b.body.id}`;
  const sections = async () => (await h.call('GET', `${url}/submissions`, { token: h.superToken })).body.sections as any[];
  for (const s of await sections()) if (s.status === 'submitted') await h.call('POST', `/v1/submissions/${s.submissionId}/validate`, { token: h.superToken });
  return { id: b.body.id as string, url, headers, sections };
}
const FOUR = ['business_profile', 'ingredients', 'ingredient_yield', 'packaging', 'recipes', 'direct_costs', 'operating_costs'];

describe('F2: the activation gate counts the full list of sections', () => {
  let biz: Awaited<ReturnType<typeof onboarding>>;

  it('an unstarted section and a draft both block activation, and the review lists every section', async () => {
    biz = await onboarding('Start-up Grill', 'startup@client.test', [...FOUR.slice(0, 6), 'projected_figures'], ['operating_costs']);
    expect((await biz.sections()).map((s) => [s.section, s.status])).toEqual([
      ['business_profile', 'validated'], ['ingredients', 'validated'], ['ingredient_yield', 'validated'], ['packaging', 'validated'], ['recipes', 'validated'],
      ['direct_costs', 'validated'], ['operating_costs', 'pending'], ['sales_history', 'not_started'], ['projected_figures', 'validated'],
    ]);
    const act = await h.call('POST', `${biz.url}/activate`, { token: h.superToken, body: LICENCE });
    expect(act.status).toBe(409);
    expect(act.body.code).toBe('ONBOARDING_INCOMPLETE');
    expect(act.body.message).toContain('Operating Expenses, Product Sales Information');
    expect(act.body.fields).toBeUndefined();
    expect(act.body.details).toEqual({ sections: { operating_costs: 'pending', sales_history: 'not_started' } });
  });

  it('after each is waived with a reason activation succeeds, and the reason is in the audit log', async () => {
    expect((await h.call('POST', `${biz.url}/submissions/sales_history/waive`, { token: consultant.token, body: { reason: 'x' } })).status).toBe(404); // not their business
    expect((await h.call('POST', `${biz.url}/submissions/sales_history/waive`, { token: h.superToken, body: {} })).status).toBe(400);
    const w = await h.call('POST', `${biz.url}/submissions/sales_history/waive`, { token: h.superToken, body: { reason: 'Start-up: no sales history yet' } });
    expect(w.status).toBe(200);
    expect(w.body).toMatchObject({ status: 'waived', waived_reason: 'Start-up: no sales history yet' });
    // The client can no longer fill in a waived section.
    const put = await h.call('PUT', '/v1/onboarding/submissions/sales_history', { headers: biz.headers, body: { payload: {}, submit: true } });
    expect(put.body.code).toBe('SECTION_WAIVED');
    // A draft can be waived too, and a waiver can be taken back while onboarding is open.
    expect((await h.call('POST', `${biz.url}/submissions/operating_costs/waive`, { token: h.superToken, body: { reason: 'Costs to be gathered on site' } })).status).toBe(200);
    expect((await h.call('POST', `${biz.url}/submissions/operating_costs/unwaive`, { token: h.superToken })).body.status).toBe('pending');
    expect((await h.call('POST', `${biz.url}/activate`, { token: h.superToken, body: LICENCE })).body.code).toBe('ONBOARDING_INCOMPLETE');
    await h.call('POST', `${biz.url}/submissions/operating_costs/waive`, { token: h.superToken, body: { reason: 'Costs to be gathered on site' } });
    expect((await h.call('GET', biz.url, { token: h.superToken })).body.engagement_status).toBe('assessment_in_progress');

    const act = await h.call('POST', `${biz.url}/activate`, { token: h.superToken, body: LICENCE });
    expect(act.status).toBe(200);
    const log = await h.call('GET', `/v1/audit?business_id=${biz.id}&entity=submissions`, { token: h.superToken });
    const waived = log.body.items.filter((e: any) => e.action === 'submission.waive').map((e: any) => e.after.reason);
    expect(waived).toContain('Start-up: no sales history yet');
    expect((await h.call('POST', `${biz.url}/submissions/sales_history/unwaive`, { token: h.superToken })).status).toBe(409);
  });

  it('F7: a suspended workspace shows as suspended in the business list, beside its engagement status', async () => {
    expect((await h.call('POST', `${biz.url}/suspend`, { token: h.superToken })).status).toBe(200);
    const row = (await h.call('GET', '/v1/businesses?search=Start-up', { token: h.superToken })).body.items[0];
    expect(row).toMatchObject({ workspace_status: 'suspended', engagement_status: 'client_workspace_activated' });
    // Suspended and Archived are workspace states, not engagement values someone sets by hand.
    const cur = (await h.call('GET', biz.url, { token: h.superToken })).body;
    expect((await h.call('PATCH', biz.url, { token: h.superToken, body: { rowVersion: cur.row_version, engagementStatus: 'suspended' } })).status).toBe(400);
  });
});

describe('F4: activation and the licence', () => {
  it('is refused with a clear message when there is no licence, and creates one when the SuperAdmin gives dates', async () => {
    const biz = await onboarding('Licence Cafe', 'licence@client.test', [...FOUR, 'sales_history', 'projected_figures']);
    const admin = await h.createStaff('admin', 'ws-admin@staff.test', { canManageWorkspaces: true, canAssignConsultants: true });
    await h.call('PUT', `${biz.url}/assignment`, { token: h.superToken, body: { consultantId: null, adminIds: [admin.id] } });

    const none = await h.call('POST', `${biz.url}/activate`, { token: admin.token });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('LICENCE_REQUIRED');
    expect(none.body.message).toContain('Ask the SuperAdmin to set the licence');
    // Setting the licence stays with the SuperAdmin until Ellen Great decides otherwise.
    expect((await h.call('POST', `${biz.url}/activate`, { token: admin.token, body: LICENCE })).status).toBe(403);
    expect((await h.call('GET', biz.url, { token: h.superToken })).body.workspace_status).toBe('pending');
    expect((await h.call('POST', `${biz.url}/activate`, { token: h.superToken, body: { licence: { startsOn: '2026-06-01', expiresOn: '2026-01-01' } } })).status).toBe(400);

    const act = await h.call('POST', `${biz.url}/activate`, { token: h.superToken, body: LICENCE });
    expect(act.status).toBe(200);
    const after = (await h.call('GET', biz.url, { token: h.superToken })).body;
    expect(after).toMatchObject({ workspace_status: 'active', licence_status: 'active' });
    expect(after.licence.status).toBe('active');
  });

  it('an Admin activates once the SuperAdmin has set the licence', async () => {
    const biz = await onboarding('Licensed Bakery', 'bakery@client.test', [...FOUR, 'sales_history', 'projected_figures']);
    const admin = await h.staffLogin('ws-admin@staff.test');
    const adminId = (await h.call('GET', '/v1/staff', { token: h.superToken })).body.items.find((s: any) => s.email === 'ws-admin@staff.test').id;
    await h.call('PUT', `${biz.url}/assignment`, { token: h.superToken, body: { consultantId: null, adminIds: [adminId] } });
    await h.call('PUT', `${biz.url}/licence`, { token: h.superToken, body: { startsOn: '2026-01-01', expiresOn: '2099-12-31', status: 'active' } });
    expect((await h.call('POST', `${biz.url}/activate`, { token: admin })).status).toBe(200);
  });
});

describe('F5: deactivating an assigned consultant', () => {
  it('lists their businesses, and each shows no active consultant until reassigned', async () => {
    const leaver = await h.createStaff('consultant', 'leaver@staff.test');
    const biz = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Owner', businessName: 'Orphan Diner', contactEmail: 'orphan@client.test' } });
    await h.call('PUT', `/v1/businesses/${biz.body.id}/assignment`, { token: h.superToken, body: { consultantId: leaver.id } });
    const team = () => h.call('GET', '/v1/staff', { token: h.superToken });
    expect((await team()).body.items.find((s: any) => s.id === leaver.id).assigned_businesses).toBe(1);

    const off = await h.call('POST', `/v1/staff/${leaver.id}/deactivate`, { token: h.superToken });
    expect(off.status).toBe(200);
    expect(off.body.affectedBusinesses).toEqual([{ id: biz.body.id, business_name: 'Orphan Diner' }]);
    const row = async () => (await h.call('GET', '/v1/businesses?search=Orphan', { token: h.superToken })).body.items[0];
    expect(await row()).toMatchObject({ assigned_consultant_id: leaver.id, consultant_name: expect.any(String), consultant_active: false });
    expect((await h.call('GET', `/v1/businesses/${biz.body.id}`, { token: h.superToken })).body.consultant_active).toBe(false);
    // Businesses with an active consultant are not flagged.
    expect((await h.call('GET', '/v1/businesses?search=Alpha', { token: h.superToken })).body.items[0].consultant_active).toBe(true);

    await h.call('PUT', `/v1/businesses/${biz.body.id}/assignment`, { token: h.superToken, body: { consultantId: consultant.id } });
    expect((await row()).consultant_active).toBe(true);
  });
});

describe('F6: menu engineering needs two products to compare', () => {
  const csv = (rows: string[]) => ['period,product,qty_sold,revenue', ...rows].join('\n') + '\n';
  const sell = async (row: string) => {
    const r = await h.call('POST', `${B()}/sales/import`, { token: consultant.token, headers: { 'content-type': 'text/csv' }, payload: csv([row]) });
    expect(r.status).toBe(201);
    const lines = (await h.call('GET', `${B()}/sales?period=2026-08`, { token: consultant.token })).body.items;
    for (const l of lines.filter((x: any) => !x.reviewed)) {
      await h.call('PATCH', `/v1/sales/${l.id}`, { token: consultant.token, body: { rowVersion: l.row_version, reviewed: true } });
    }
  };
  const menu = () => h.call('GET', `${B()}/analysis/menu-engineering?period=2026-08`, { token: consultant.token });

  it('with one reviewed, costed product the analysis is unavailable and says why', async () => {
    const yam = await ingredient({ name: 'Yam', purchaseUnit: 'kg', qtyPerPack: '10', standardUnit: 'g', price: '8000' });
    await recipeWith('Yam porridge', [{ ingredientId: yam.body.ingredient.id, qty: '500', unit: 'g' }]);
    await recipeWith('Fried yam', [{ ingredientId: yam.body.ingredient.id, qty: '300', unit: 'g' }]);
    await sell('2026-08,Yam porridge,40,120000');

    const one = await menu();
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ available: false, items: [], counts: { star: 0 } });
    expect(one.body.reason).toMatch(/^Not enough products to compare: only Yam porridge /);
    const dash = await h.call('GET', `${B()}/analysis/dashboard?period=2026-08`, { token: consultant.token });
    expect(dash.body.menuEngineering).toMatchObject({ available: false, reason: one.body.reason });
    // A menu engineering report for that month cannot be submitted either.
    const rep = await h.call('POST', '/v1/reports', { token: consultant.token, body: { businessId: A.id, type: 'menu_engineering', title: 'August menu', period: '2026-08' } });
    const sub = await h.call('POST', `/v1/reports/${rep.body.id}/submit`, { token: consultant.token });
    expect(sub.status).toBe(409);
    expect(JSON.stringify(sub.body)).toContain('Not enough products to compare');
  });

  it('a second product makes the comparison possible', async () => {
    await sell('2026-08,Fried yam,10,20000');
    const two = await menu();
    expect(two.body.available).toBe(true);
    expect(two.body.items.map((i: any) => i.name).sort()).toEqual(['Fried yam', 'Yam porridge']);
  });
});

describe('L2: manual engagement changes', () => {
  it('only Completed can be set by hand, from a point the workflow allows, and reopened', async () => {
    const fresh = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Owner', businessName: 'Fresh Start', contactEmail: 'fresh@client.test' } });
    const early = await h.call('PATCH', `/v1/businesses/${fresh.body.id}`, { token: h.superToken, body: { rowVersion: fresh.body.row_version, engagementStatus: 'completed' } });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('INVALID_TRANSITION');
    const a = (await h.call('GET', B(), { token: h.superToken })).body;
    expect(a.engagement_status).toBe('client_workspace_activated');
    // An active workspace cannot be sent back to New Client.
    expect((await h.call('PATCH', B(), { token: h.superToken, body: { rowVersion: a.row_version, engagementStatus: 'new_client' } })).status).toBe(400);
    const done = await h.call('PATCH', B(), { token: h.superToken, body: { rowVersion: a.row_version, engagementStatus: 'completed' } });
    expect(done.body.engagement_status).toBe('completed');
    const reopened = await h.call('PATCH', B(), { token: h.superToken, body: { rowVersion: done.body.row_version, engagementStatus: 'client_workspace_activated' } });
    expect(reopened.body.engagement_status).toBe('client_workspace_activated');
  });
});

// ── Phase 4: costing ───────────────────────────────────────────────────
describe('M4: break-even and unclassified expenses', () => {
  const be = (extra = '') => h.call('GET', `${B()}/analysis/break-even?period=2026-08${extra}`, { token: consultant.token });

  it('says so instead of showing 0 units, and warns once a fixed cost exists', async () => {
    const loose = await h.call('POST', `${B()}/expenses`, { token: consultant.token, body: { description: 'Generator hire', amount: '50000', period: '2026-08', classification: 'direct' } });
    expect(loose.body.cost_behaviour).toBe('unclassified');
    const refused = await be();
    expect(refused.body).toMatchObject({ code: 'UNCLASSIFIED_EXPENSES', unclassifiedExpenses: { count: 1, total: '50000.00' }, recordedFixedCosts: '0.00' });
    expect(refused.body.error).toContain('not yet classified as fixed or variable');
    expect(refused.body.breakEvenQuantity).toBeUndefined();
    // A what-if with a stated fixed cost still runs.
    expect((await be('&fixedCosts=10000')).body.breakEvenQuantity).toBeDefined();

    await h.call('POST', `${B()}/expenses`, { token: consultant.token, body: { description: 'Stall rent', amount: '20000', period: '2026-08', classification: 'direct', costBehaviour: 'fixed' } });
    const warned = await be();
    expect(warned.body.fixedCosts).toBe('20000.00');
    expect(warned.body.warnings).toContain('UNCLASSIFIED_EXPENSES');
    expect(warned.body.unclassifiedExpenses.count).toBe(1);

    await h.call('PATCH', `/v1/expenses/${loose.body.id}`, { token: consultant.token, body: { rowVersion: loose.body.row_version, costBehaviour: 'fixed' } });
    const clean = await be();
    expect(clean.body.fixedCosts).toBe('70000.00');
    expect(clean.body.warnings).not.toContain('UNCLASSIFIED_EXPENSES');
  });
});

describe('L8, M5, M13, L9: pricing', () => {
  let akara: any;
  const pricing = async () => (await h.call('GET', `/v1/recipes/${akara.id}`, { token: consultant.token })).body.pricing;

  it('L8: a recipe has a suggested price at the 20% default as soon as it is costed', async () => {
    const beans = await ingredient({ name: 'Beans', purchaseUnit: 'kg', qtyPerPack: '10', standardUnit: 'g', price: '20000' });
    const r = await recipeWith('Akara', [{ ingredientId: beans.body.ingredient.id, qty: '500', unit: 'g' }], { expectedOutput: '4', expectedSaleableOutput: '4' });
    akara = r.body.recipe;
    expect(akara.direct_cost_per_unit).toBe('250.0000');
    expect(akara.pricing).toMatchObject({ target_margin: '0.200000', overhead_rate: '0.120000', calc_errors: null });
    expect(akara.pricing.suggested_price).toBe('367.6471'); // 250 ÷ (1 − 0.12 − 0.20)
  });

  it('M5: saving a proposed price shows its profit and margin beside the other two, and the assessed price stays', async () => {
    const before = await pricing();
    const put = await h.call('PUT', `/v1/recipes/${akara.id}/pricing`, { token: consultant.token, body: { currentPrice: '400', proposedPrice: '500' } });
    expect(put.status).toBe(200);
    const p = put.body.pricing;
    expect(p).toMatchObject({ evaluated_price_type: 'rounded', evaluated_price: before.evaluated_price });
    expect(p.price_assessments.proposed).toMatchObject({
      price: '500.0000', overhead: '60.0000', totalCost: '310.0000', profit: '190.0000', marginPct: '38.0000',
      foodCostPct: '50.0000', overheadPct: '12.0000', directCostPct: '50.0000', totalCostPct: '62.0000', status: 'profit',
    });
    expect(p.price_assessments.current).toMatchObject({ price: '400.0000', overhead: '48.0000', totalCost: '298.0000', profit: '102.0000', marginPct: '25.5000', foodCostPct: '62.5000' });
    expect(p.price_assessments.suggested).toMatchObject({ price: '367.6500', marginPct: expect.any(String), foodCostPct: expect.any(String) });
    // The automatic row needed no version for its first save; every later save does.
    expect((await h.call('PUT', `/v1/recipes/${akara.id}/pricing`, { token: consultant.token, body: { proposedPrice: '550' } })).status).toBe(400);
  });

  it('M13: overhead and total cost per batch are stored, and total per batch ÷ saleable output is the total per unit', async () => {
    const p = await pricing();
    expect(Number(p.overhead_per_batch)).toBeCloseTo(Number(p.overhead_amount) * 4, 3);
    expect(Number(p.total_cost_per_batch) / 4).toBeCloseTo(Number(p.total_cost), 3);
    expect(Number(p.total_cost_per_batch)).toBeGreaterThan(1000); // direct cost of the batch is 1,000
  });

  it('L9: when pricing cannot be calculated no earlier figure stays beside the error', async () => {
    const p = await pricing();
    const bad = await h.call('PUT', `/v1/recipes/${akara.id}/pricing`, { token: consultant.token, body: { rowVersion: p.row_version, proposedPrice: null, evaluatedPriceType: 'proposed' } });
    expect(bad.body.pricing.calc_errors[0].code).toBe('NO_EVALUATED_PRICE');
    expect(bad.body.pricing).toMatchObject({
      suggested_price: null, rounded_price: null, evaluated_price: null, total_cost: null, profit: null, actual_margin_pct: null,
      profitability_status: null, current_profit: null, price_assessments: null, total_cost_per_batch: null,
    });
    const fixed = await h.call('PUT', `/v1/recipes/${akara.id}/pricing`, { token: consultant.token, body: { rowVersion: bad.body.pricing.row_version, evaluatedPriceType: 'rounded' } });
    expect(fixed.body.pricing.suggested_price).toBe('367.6471');
  });
});

describe('M7: shared packaging items', () => {
  it('changing one container price updates every recipe that uses it and lists them as recalculated', async () => {
    const bowl = await h.call('POST', `${B()}/packaging-items`, { token: consultant.token, body: { name: 'Takeaway bowl', purchaseUnit: 'sleeve', unitsPerPack: '50', price: '5000', supplier: 'Idumota' } });
    expect(bowl.status).toBe(201);
    expect(bowl.body.cost_per_unit).toBe('100.000000');
    expect((await h.call('POST', `${B()}/packaging-items`, { token: consultant.token, body: { name: 'takeaway bowl', unitsPerPack: '10', price: '1' } })).status).toBe(409);
    expect((await h.call('GET', '/v1/me/packaging-items', { token: A.clientToken })).status).toBe(404);

    const salt = await ingredient({ name: 'Salt', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '1000' });
    const line = [{ ingredientId: salt.body.ingredient.id, qty: '100', unit: 'g' }];
    const pack = (qty: string) => ({ directCosts: [{ kind: 'packaging', description: 'Takeaway bowl', qty, packagingItemId: bowl.body.id }] });
    const one = await recipeWith('Bowl meal', line, pack('1'));
    const two = await recipeWith('Family bowl', line, pack('2'));
    expect(one.body.recipe).toMatchObject({ packaging_cost: '100.0000', direct_cost_per_unit: '200.0000' });
    expect(two.body.recipe.packaging_cost).toBe('200.0000');
    // Labour cannot borrow a packaging record.
    expect((await recipeWith('Wrong kind', line, { directCosts: [{ kind: 'labour', description: 'x', qty: '1', packagingItemId: bowl.body.id }] })).status).toBe(400);

    const dearer = await h.call('PATCH', `/v1/packaging-items/${bowl.body.id}`, { token: consultant.token, body: { rowVersion: bowl.body.row_version, price: '6000' } });
    expect(dearer.status).toBe(200);
    expect(dearer.body.packagingItem.cost_per_unit).toBe('120.000000');
    expect(dearer.body.recipes.map((r: any) => r.name)).toEqual(['Bowl meal', 'Family bowl']);
    expect(dearer.body.recalculated.filter((r: any) => r.entity === 'recipes' && r.ok).map((r: any) => r.id).sort()).toEqual([one.body.recipe.id, two.body.recipe.id].sort());
    expect((await h.call('GET', `/v1/recipes/${one.body.recipe.id}`, { token: consultant.token })).body).toMatchObject({ packaging_cost: '120.0000', direct_cost_per_unit: '220.0000' });
    expect((await h.call('GET', `/v1/recipes/${two.body.recipe.id}`, { token: consultant.token })).body.packaging_cost).toBe('240.0000');

    const list = await h.call('GET', `${B()}/packaging-items`, { token: consultant.token });
    expect(list.body.items[0]).toMatchObject({ name: 'Takeaway bowl', used_in_recipes: 2 });
    // In use, so it cannot be retired from under the recipes.
    expect((await h.call('POST', `/v1/packaging_items/${bowl.body.id}/retire`, { token: consultant.token, body: {} })).body.code).toBe('IN_USE');
  });
});

describe('Audit 2: Phase 3 uses the approved direct cost (spec 3.3.2, 3.8)', () => {
  const PERIOD = '2026-07';
  const sell = async (rows: string[]) => {
    const csv = ['period,product,qty_sold,revenue', ...rows].join('\n') + '\n';
    expect((await h.call('POST', `${B()}/sales/import`, { token: consultant.token, headers: { 'content-type': 'text/csv' }, payload: csv })).status).toBe(201);
    for (const l of (await h.call('GET', `${B()}/sales?period=${PERIOD}`, { token: consultant.token })).body.items.filter((x: any) => !x.reviewed)) {
      await h.call('PATCH', `/v1/sales/${l.id}`, { token: consultant.token, body: { rowVersion: l.row_version, reviewed: true } });
    }
  };
  const contribution = async () => (await h.call('GET', `${B()}/analysis/contribution?period=${PERIOD}`, { token: consultant.token })).body;
  const item = (c: any, name: string) => c.items.find((i: any) => i.name === name);

  it('a price change after approval does not move contribution until the costing is approved again', async () => {
    const beans = (await ingredient({ name: 'Approved beans', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '2000' })).body.ingredient;
    const moi = (await recipeWith('Approved moi moi', [{ ingredientId: beans.id, qty: '500', unit: 'g' }])).body.recipe;
    await recipeWith('Draft akara', [{ ingredientId: beans.id, qty: '250', unit: 'g' }]);
    expect((await h.call('POST', `/v1/recipes/${moi.id}/approve`, { token: consultant.token })).status).toBe(200);
    await sell([`${PERIOD},Approved moi moi,10,20000`, `${PERIOD},Draft akara,10,10000`]);

    let c = await contribution();
    expect(item(c, 'Approved moi moi')).toMatchObject({ variableCost: '1000.00', costSource: 'approved', costVersion: 1 });
    // Never approved: its draft costing is used and says so.
    expect(item(c, 'Draft akara')).toMatchObject({ variableCost: '500.00', costSource: 'draft', costVersion: null });
    expect(c.costBasis).toBe('mixed');
    expect(c.costBasisNote).toMatch(/1 product has no approved costing yet/);

    // Beans double in price: the recipe recalculates and is flagged, but the analysis keeps the approved figure.
    const upd = await h.call('PATCH', `/v1/ingredients/${beans.id}`, { token: consultant.token, body: { rowVersion: beans.row_version, price: '4000' } });
    expect(upd.status).toBe(200);
    expect((await h.call('GET', `/v1/recipes/${moi.id}`, { token: consultant.token })).body.changed_since_approval).toBe(true);
    c = await contribution();
    expect(item(c, 'Approved moi moi')).toMatchObject({ variableCost: '1000.00', costSource: 'approved', costVersion: 1 });
    expect(item(c, 'Draft akara')).toMatchObject({ variableCost: '1000.00', costSource: 'draft' });

    // Approving again makes version 2 the basis.
    expect((await h.call('POST', `/v1/recipes/${moi.id}/approve`, { token: consultant.token })).status).toBe(200);
    c = await contribution();
    expect(item(c, 'Approved moi moi')).toMatchObject({ variableCost: '2000.00', costSource: 'approved', costVersion: 2 });

    const be = await h.call('GET', `${B()}/analysis/break-even?period=${PERIOD}&productId=${moi.id}`, { token: consultant.token });
    expect(be.body).toMatchObject({ variableCost: '2000.00', sources: { variableCost: 'approved_costing' } });
    const dash = (await h.call('GET', `${B()}/analysis/dashboard?period=${PERIOD}`, { token: consultant.token })).body;
    expect(dash.dataStatus.costing).toBe('mixed');
    expect(dash.costingPricing.productsOnDraftCosting).toBeGreaterThan(0);
  });
});

describe('L15: sales performance over a range of months', () => {
  it('accepts a from-to range and adds the months together', async () => {
    const csv = 'period,product,qty_sold,revenue\n2026-09,Fried yam,5,10000\n';
    expect((await h.call('POST', `${B()}/sales/import`, { token: consultant.token, headers: { 'content-type': 'text/csv' }, payload: csv })).status).toBe(201);
    const month = await h.call('GET', `${B()}/analysis/sales-performance?period=2026-08`, { token: consultant.token });
    const range = await h.call('GET', `${B()}/analysis/sales-performance?period=2026-08&toPeriod=2026-09`, { token: consultant.token });
    expect(range.body).toMatchObject({ period: '2026-08', toPeriod: '2026-09' });
    expect(Number(range.body.totalRevenue)).toBe(Number(month.body.totalRevenue) + 10000);
    expect(range.body.items.find((i: any) => i.name === 'Fried yam').qtySold).toBe('15');
    expect((await h.call('GET', `${B()}/analysis/sales-performance?period=2026-09&toPeriod=2026-08`, { token: consultant.token })).status).toBe(400);
  });
});

describe('L17: expense frequencies', () => {
  it('daily, fortnightly and one-off each carry a monthly equivalent, and a one-off counts in its own month only', async () => {
    const add = async (description: string, amount: string, frequency: string) =>
      (await h.call('POST', `${B()}/expenses`, { token: consultant.token, body: { description, amount, frequency, period: '2026-06', classification: 'direct', costBehaviour: 'fixed' } })).body;
    expect((await add('Security guard', '1200', 'daily')).monthly_amount).toBe('36500.0000');
    expect((await add('Waste collection', '6000', 'fortnightly')).monthly_amount).toBe('13000.0000');
    expect((await add('Signboard', '90000', 'one_off')).monthly_amount).toBe('90000.0000');
    expect((await h.call('POST', `${B()}/expenses`, { token: consultant.token, body: { description: 'x', amount: '1', frequency: 'hourly', period: '2026-06', classification: 'direct' } })).status).toBe(400);
    const fixed = async (period: string) => (await h.call('GET', `${B()}/analysis/break-even?period=${period}`, { token: consultant.token })).body.recordedFixedCosts;
    expect(await fixed('2026-06')).toBe('139500.00');
    expect(await fixed('2026-07')).toBe('49500.00');
  });
});

// ── Phase 5: security and operations ───────────────────────────────────
describe('M2: the caller address is not taken from X-Forwarded-For', () => {
  it('a forged header is limited after 20 attempts, and the audit log shows the real address', async () => {
    const r = await setup({ rateLimit: true });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 25; i++) {
        codes.push((await r.call('POST', '/v1/auth/client/login', { headers: { 'x-forwarded-for': `203.0.113.${i}` }, body: { email: 'nobody@client.test', password: 'x' } })).status);
      }
      // Five wrong attempts lock this address out (migration 022: an email with no account is
      // counted like any other), and the forged header does not get round that either.
      expect(codes.slice(0, 5).every((c) => c === 401)).toBe(true);
      expect(codes.slice(5, 20).every((c) => c === 423)).toBe(true);
      expect(codes.slice(20).every((c) => c === 429)).toBe(true);
      const denied = (await r.call('GET', '/v1/audit', { token: r.superToken })).body.items.filter((e: any) => e.action === 'client.login');
      expect(denied.length).toBe(5);
      expect(denied.every((e: any) => !String(e.ip).startsWith('203.0.113.'))).toBe(true);
    } finally {
      await teardown(r);
    }
  });

  it('proxies are trusted only as configured', () => {
    const base = { NODE_ENV: 'test' };
    expect(loadConfig(base).TRUST_PROXY).toBe(false);
    expect(loadConfig({ ...base, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(loadConfig({ ...base, TRUST_PROXY: '10.0.0.0/8, 192.168.1.4' }).TRUST_PROXY).toEqual(['10.0.0.0/8', '192.168.1.4']);
    expect(() => loadConfig({ ...base, TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/);
  });
});

describe('M11: the refresh token is an httpOnly cookie', () => {
  it('is never in the response body, and refresh and sign-out work through the cookie', async () => {
    const login = await h.call('POST', '/v1/auth/client/login', { body: { email: A.email, password: PASSWORD } });
    expect(login.status).toBe(200);
    expect(login.body.refreshToken).toBeUndefined();
    const set = String(login.raw.headers['set-cookie']);
    expect(set).toMatch(/^egf_rt_client=[^;]+; Max-Age=\d+; Path=\/v1\/auth; HttpOnly; SameSite=Strict/);
    const r = await h.call('POST', '/v1/auth/client/refresh', { headers: refreshCookie(login) });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ accessToken: expect.any(String) });
    // No cookie, no refresh; a token in the body is no longer read.
    expect((await h.call('POST', '/v1/auth/client/refresh', { body: { refreshToken: 'x'.repeat(40) } })).status).toBe(401);
    const out = await h.call('POST', '/v1/auth/client/logout', { headers: refreshCookie(r) });
    expect(out.status).toBe(204);
    expect(String(out.raw.headers['set-cookie'])).toContain('egf_rt_client=; Max-Age=0');
    expect((await h.call('POST', '/v1/auth/client/refresh', { headers: refreshCookie(r) })).status).toBe(401);
  });
});

describe('M12: recalculations and report downloads are in the audit trail', () => {
  it('changing a price adds a recalculate entry naming what it recalculated, and a CSV download adds report.download', async () => {
    const recipe = (await h.call('GET', `${B()}/recipes`, { token: consultant.token })).body.items.find((r: any) => r.name === 'Akara');
    await h.call('PUT', `/v1/recipes/${recipe.id}/pricing`, { token: consultant.token, body: { rowVersion: recipe.pricing.row_version, currentPrice: '420' } });
    const log = (await h.call('GET', `/v1/audit?business_id=${A.id}&entity=recipes`, { token: h.superToken })).body.items;
    const entry = log.find((e: any) => e.action === 'recalculate' && e.entity_id === recipe.id);
    expect(entry).toMatchObject({ actor_type: 'staff', actor_id: consultant.id });
    expect(entry.after).toMatchObject({ trigger: 'pricing', affected: [{ entity: 'pricing', ok: true }] });

    const reports = (await h.call('GET', `${B()}/reports`, { token: consultant.token })).body.items;
    const csv = await h.call('POST', `/v1/reports/${reports[0].id}/download`, { token: consultant.token, body: { format: 'csv' } });
    expect(csv.status).toBe(200);
    const downloads = (await h.call('GET', `/v1/audit?business_id=${A.id}&entity=reports`, { token: h.superToken })).body.items.filter((e: any) => e.action === 'report.download');
    expect(downloads[0].after).toMatchObject({ format: 'csv' });
    expect((await h.call('POST', `/v1/reports/${reports[0].id}/download`, { token: consultant.token, body: { format: 'pdf' } })).status).toBe(400);
  });
});

describe('M9: notifications', () => {
  it('a submitted section appears in the assigned consultant\'s notification list', async () => {
    const watcher = await h.createStaff('consultant', 'watcher@staff.test');
    const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Owner', businessName: 'Notice Kitchen', contactEmail: 'notice@client.test' } });
    await h.call('PUT', `/v1/businesses/${b.body.id}/assignment`, { token: h.superToken, body: { consultantId: watcher.id } });
    const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
    const headers = { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! };
    await h.call('PUT', '/v1/onboarding/submissions/business_profile', { headers, body: { payload: answers('business_profile', { city: 'Notice' }), submit: true } });

    const inbox = await h.call('GET', '/v1/notifications', { token: watcher.token });
    expect(inbox.status).toBe(200);
    expect(inbox.body.items.map((n: any) => n.event)).toEqual(['information_submitted', 'client_assigned']);
    expect(inbox.body.items[0]).toMatchObject({ business_name: 'Notice Kitchen', payload: { sectionTitle: 'Business Profile' }, read_at: null });
    expect(inbox.body.unread).toBe(2);
    // Nobody else's inbox, and nothing internal in the payload.
    expect((await h.call('GET', '/v1/notifications', { token: consultant.token })).body.items.some((n: any) => n.business_id === b.body.id)).toBe(false);
    expect(JSON.stringify(inbox.body.items)).not.toContain('internal');
    expect((await h.call('POST', `/v1/notifications/${inbox.body.items[0].id}/read`, { token: consultant.token })).status).toBe(404);
    expect((await h.call('POST', `/v1/notifications/${inbox.body.items[0].id}/read`, { token: watcher.token })).body.read_at).not.toBeNull();
    expect((await h.call('GET', '/v1/notifications?unread=true', { token: watcher.token })).body.items).toHaveLength(1);
    // A client registered by an Admin is announced to the SuperAdmin; nobody is told of their own action.
    const admin = await h.staffLogin('ws-admin@staff.test');
    const byAdmin = await h.call('POST', '/v1/businesses', { token: admin, body: { clientName: 'Owner', businessName: 'Admin Grill', contactEmail: 'admingrill@client.test' } });
    const sa = (await h.call('GET', '/v1/notifications', { token: h.superToken })).body.items;
    expect(sa.some((n: any) => n.event === 'client_registered' && n.business_id === byAdmin.body.id)).toBe(true);
    expect(sa.some((n: any) => n.event === 'client_registered' && n.business_id === b.body.id)).toBe(false);
  });

  it('a licence 14 days from expiry produces a reminder, once', async () => {
    const before = h.mailer.outbox.length;
    const sent = await runLicenceReminders(h.db, h.deps.mailer, h.config, '2099-12-17');
    expect(sent).toContainEqual({ businessId: A.id, step: 14 });
    const inbox = (await h.call('GET', '/v1/notifications', { token: consultant.token })).body.items;
    expect(inbox.find((n: any) => n.event === 'licence_expiring' && n.business_id === A.id).payload).toMatchObject({ expiresOn: '2099-12-31', daysLeft: 14 });
    const mail = h.mailer.outbox.slice(before).find((m) => m.to === A.email);
    expect(mail).toMatchObject({ template: 'licence_expiring' });
    expect(mail!.text).toContain('2099-12-31');
    expect((await runLicenceReminders(h.db, h.deps.mailer, h.config, '2099-12-18')).some((s) => s.businessId === A.id)).toBe(false);
    expect(await runLicenceReminders(h.db, h.deps.mailer, h.config, '2099-12-24')).toContainEqual({ businessId: A.id, step: 7 });
  });
});

describe('L3: changing the client\'s sign-in email', () => {
  it('tells the old address and writes its own audit entry', async () => {
    const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Owner', businessName: 'Moving Diner', contactEmail: 'old@client.test' } });
    const r = await h.call('PATCH', `/v1/businesses/${b.body.id}`, { token: h.superToken, body: { rowVersion: b.body.row_version, contactEmail: 'new@client.test' } });
    expect(r.status).toBe(200);
    const mail = [...h.mailer.outbox].reverse().find((m) => m.to === 'old@client.test');
    expect(mail).toMatchObject({ template: 'sign_in_email_changed' });
    expect(mail!.text).toContain('new@client.test');
    const log = (await h.call('GET', `/v1/audit?business_id=${b.body.id}&entity=client_accounts`, { token: h.superToken })).body.items;
    expect(log.find((e: any) => e.action === 'client_account.email_change')).toMatchObject({ before: { email: 'old@client.test' }, after: { email: 'new@client.test' } });
  });
});

describe('L4: lockout is per account and address', () => {
  const login = (ip: string, password: string) =>
    h.app.inject({ method: 'POST', url: '/v1/auth/client/login', remoteAddress: ip, payload: { email: A.email, password } });

  it('five wrong passwords from one address lock that address out, not the account owner', async () => {
    for (let i = 0; i < 5; i++) expect((await login('198.51.100.7', 'wrong-password')).statusCode).toBe(401);
    expect((await login('198.51.100.7', PASSWORD)).statusCode).toBe(423);
    expect((await login('192.0.2.10', PASSWORD)).statusCode).toBe(200);
  });
});

describe('L5: authenticator secrets are encrypted', () => {
  it('stores the secret sealed and still accepts the codes', async () => {
    await h.createStaff('admin', 'sealed@staff.test'); // enrols through the 2FA flow
    const row = (await h.db.transaction((q) => q.query<{ totp_secret: string }>(`SELECT totp_secret FROM staff_accounts WHERE email = 'sealed@staff.test'`))).rows[0]!;
    expect(row.totp_secret).toMatch(/^enc1:/);
    await h.staffLogin('sealed@staff.test'); // signs in again with a code from the same secret
    const sealed = sealSecret('k'.repeat(40), 'JBSWY3DPEHPK3PXP');
    expect(openSecret('k'.repeat(40), sealed)).toBe('JBSWY3DPEHPK3PXP');
    expect(() => openSecret('x'.repeat(40), sealed)).toThrow();
  });
});

describe('L6: uploads are checked by content and extension', () => {
  const upload = (headers: Record<string, string>, filename: string, type: string, body: string) => {
    const boundary = '----egf';
    const payload = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n${body}\r\n--${boundary}--\r\n`;
    return h.call('POST', '/v1/onboarding/documents', { headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
  };
  it('refuses run.exe sent as a PDF, and a PDF name over other contents', async () => {
    const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Owner', businessName: 'Upload Cafe', contactEmail: 'upload@client.test' } });
    const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
    const headers = { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! };
    expect((await upload(headers, 'run.exe', 'application/pdf', '%PDF-1.4 x')).status).toBe(400);
    const disguised = await upload(headers, 'menu.pdf', 'application/pdf', 'MZ\x90 not a pdf');
    expect(disguised.status).toBe(400);
    expect(disguised.body.message).toContain('not a PDF');
    expect((await upload(headers, 'menu.pdf', 'application/pdf', '%PDF-1.4 menu')).status).toBe(201);
    expect((await upload(headers, 'prices.csv', 'text/csv', 'item,price\nrice,4500')).status).toBe(201);
  });
});

describe('L7: the unused analyses table is gone', () => {
  it('is not in the schema', async () => {
    const r = await h.db.transaction((q) => q.query(`SELECT to_regclass('public.analyses') AS t`));
    expect(r.rows[0].t).toBeNull();
  });
});

// ── Phase 6: what the screens need from the API ───────────────────────
describe('U7, U9, L16: documents', () => {
  const pdf = (name = 'invoice.pdf', fields: Record<string, string> = {}) => {
    const boundary = '----egf';
    const extra = Object.entries(fields).map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('');
    return {
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: `${extra}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 x\r\n--${boundary}--\r\n`,
    };
  };
  const clientDocs = async () => (await h.call('GET', '/v1/me/documents', { token: A.clientToken })).body.items.map((d: any) => d.filename) as string[];

  it('U9: an Admin uploads a document for a business they are authorised for', async () => {
    const up = await h.call('POST', `${B()}/documents`, { token: consultant.token, ...pdf('staff-upload.pdf') });
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ filename: 'staff-upload.pdf', uploaded_by_type: 'staff', client_visible: false });
    const other = await h.createStaff('consultant', 'outsider@staff.test');
    expect((await h.call('POST', `${B()}/documents`, { token: other.token, ...pdf() })).status).toBe(404);
  });

  it('L16: the client lists, uploads and downloads their own documents', async () => {
    const up = await h.call('POST', '/v1/me/documents', { token: A.clientToken, ...pdf('receipt.pdf') });
    expect(up.status).toBe(201);
    expect(up.body.uploaded_by_type).toBe('client');
    const list = await h.call('GET', '/v1/me/documents', { token: A.clientToken });
    expect(list.body.items.map((d: any) => d.filename)).toContain('receipt.pdf');
    expect(JSON.stringify(list.body)).not.toContain('storage_key');
    const url = await h.call('GET', `/v1/documents/${up.body.id}/download-url`, { token: A.clientToken });
    expect(url.status).toBe(200);
  });

  it('a staff upload stays internal: not listed, not downloadable, not exported, not readable in the database', async () => {
    const staffDoc = (await h.call('GET', `${B()}/submissions`, { token: consultant.token })).body.documents.find((d: any) => d.filename === 'staff-upload.pdf');
    expect(staffDoc.client_visible).toBe(false);
    expect(await clientDocs()).not.toContain('staff-upload.pdf');
    expect((await h.call('GET', `/v1/documents/${staffDoc.id}/download-url`, { token: A.clientToken })).status).toBe(404);
    expect((await h.call('GET', `/v1/documents/${staffDoc.id}/download-url`, { token: consultant.token })).status).toBe(200);
    const exported = JSON.parse(await fetchFile((await downloadExport('/v1/me/export', A.clientToken)).url!)).data;
    expect(exported.documents.map((d: any) => d.filename)).not.toContain('staff-upload.pdf');
    // Whatever query a route might run, the database keeps the row from the client and the onboarding link.
    for (const role of ['client', 'onboarding'] as const) {
      const rows = await withContext(h.db, { role, actorId: null, businessId: A.id }, async (q) => (await q.query('SELECT id FROM documents WHERE id = $1', [staffDoc.id])).rows);
      expect(rows, role).toHaveLength(0);
    }
    // Nor can they plant a hidden document.
    await expect(withContext(h.db, { role: 'client', actorId: null, businessId: A.id }, (q) =>
      q.query(`INSERT INTO documents (business_id, storage_key, filename, mime, size, uploaded_by_type, client_visible) VALUES ($1, 'k-hidden', 'x.pdf', 'application/pdf', 1, 'client', false)`, [A.id]),
    )).rejects.toThrow();
  });

  it('staff share a document with the client and can take it back; each change is logged', async () => {
    const shared = await h.call('POST', `${B()}/documents`, { token: consultant.token, ...pdf('price-list.pdf', { clientVisible: 'true' }) });
    expect(shared.body).toMatchObject({ uploaded_by_type: 'staff', client_visible: true });
    expect(await clientDocs()).toContain('price-list.pdf');

    const staffDoc = (await h.call('GET', `${B()}/submissions`, { token: consultant.token })).body.documents.find((d: any) => d.filename === 'staff-upload.pdf');
    expect((await h.call('POST', `/v1/documents/${staffDoc.id}/visibility`, { token: A.clientToken, body: { clientVisible: true } })).status).toBe(403);
    const on = await h.call('POST', `/v1/documents/${staffDoc.id}/visibility`, { token: consultant.token, body: { clientVisible: true } });
    expect(on.body).toMatchObject({ client_visible: true, shared_by: consultant.id });
    expect(await clientDocs()).toContain('staff-upload.pdf');
    expect((await h.call('GET', `/v1/documents/${staffDoc.id}/download-url`, { token: A.clientToken })).status).toBe(200);

    const off = await h.call('POST', `/v1/documents/${staffDoc.id}/visibility`, { token: consultant.token, body: { clientVisible: false } });
    expect(off.body).toMatchObject({ client_visible: false, shared_by: null });
    expect(await clientDocs()).not.toContain('staff-upload.pdf');

    const log = (await h.call('GET', `/v1/audit?business_id=${A.id}&entity=documents&action=document.`, { token: h.superToken })).body.items.map((e: any) => e.action);
    expect(log).toEqual(expect.arrayContaining(['document.share', 'document.unshare']));

    // The client's own upload is always theirs to see.
    const own = (await h.call('GET', '/v1/me/documents', { token: A.clientToken })).body.items.find((d: any) => d.filename === 'receipt.pdf');
    const hide = await h.call('POST', `/v1/documents/${own.id}/visibility`, { token: consultant.token, body: { clientVisible: false } });
    expect(hide.status).toBe(409);
    expect(hide.body.error?.code ?? hide.body.code).toBe('CLIENT_DOCUMENT');
  });

  it('U7: a removed document is restored by the SuperAdmin, and the log says who removed it', async () => {
    const doc = (await h.call('GET', '/v1/me/documents', { token: A.clientToken })).body.items.find((d: any) => d.filename === 'receipt.pdf');
    expect((await h.call('POST', `/v1/documents/${doc.id}/delete`, { token: consultant.token })).status).toBe(200);
    expect((await h.call('GET', '/v1/me/documents', { token: A.clientToken })).body.items.some((d: any) => d.id === doc.id)).toBe(false);
    expect((await h.call('POST', `/v1/documents/${doc.id}/restore`, { token: consultant.token })).status).toBe(403);
    const back = await h.call('POST', `/v1/documents/${doc.id}/restore`, { token: h.superToken });
    expect(back.body.deleted_at).toBeNull();
    const log = (await h.call('GET', `/v1/audit?business_id=${A.id}&entity=documents&action=document.restore`, { token: h.superToken })).body.items;
    expect(log[0].before.deleted_by).toBe(consultant.id);
    expect((await h.call('POST', `/v1/documents/${doc.id}/restore`, { token: h.superToken })).status).toBe(409);
  });
});

describe('U8: the activity log filters by person and action', () => {
  it('filters by actor_id and by an action or its prefix', async () => {
    const mine = (await h.call('GET', `/v1/audit?actor_id=${consultant.id}&limit=200`, { token: h.superToken })).body.items;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((e: any) => e.actor_id === consultant.id)).toBe(true);
    const reports = (await h.call('GET', '/v1/audit?action=report.&limit=200', { token: h.superToken })).body.items;
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.every((e: any) => e.action.startsWith('report.'))).toBe(true);
    expect((await h.call('GET', '/v1/audit?action=report.submit', { token: h.superToken })).body.items.every((e: any) => e.action === 'report.submit')).toBe(true);
    expect((await h.call('GET', "/v1/audit?action=x';--", { token: h.superToken })).status).toBe(400);
  });
});

describe('L10: currency per business', () => {
  it('defaults to NGN, can be changed, and reaches the client and the report', async () => {
    const b = (await h.call('GET', B(), { token: h.superToken })).body;
    expect(b.currency).toBe('NGN');
    expect((await h.call('PATCH', B(), { token: h.superToken, body: { rowVersion: b.row_version, currency: 'XYZ' } })).status).toBe(400);
    const ghs = await h.call('PATCH', B(), { token: h.superToken, body: { rowVersion: b.row_version, currency: 'ghs' } });
    expect(ghs.body.currency).toBe('GHS');
    expect((await h.call('GET', '/v1/me', { token: A.clientToken })).body.business.currency).toBe('GHS');
    await h.call('PATCH', B(), { token: h.superToken, body: { rowVersion: ghs.body.row_version, currency: 'NGN' } });
  });
});

describe('Audit 3: the same labour is not counted as direct cost and overhead (spec 2.3.4, 2.4.3)', () => {
  let L: { id: string; clientToken: string };
  let recipe: any;
  const BL = () => `/v1/businesses/${L.id}`;

  it('recognises staff costs by description or category', async () => {
    const { looksLikeLabour } = await import('../src/services/labour');
    expect(looksLikeLabour({ description: 'Kitchen staff salaries' })).toBe(true);
    expect(looksLikeLabour({ description: 'Monthly payment', category: 'Wages' })).toBe(true);
    expect(looksLikeLabour({ description: 'Casual labourers' })).toBe(true);
    expect(looksLikeLabour({ description: 'Rent', category: 'Premises' })).toBe(false);
    expect(looksLikeLabour({ description: 'Gas refill' })).toBe(false);
  });

  it('a recipe with direct labour approves freely while overhead holds no staff cost', async () => {
    L = await h.activeBusiness('Labour Kitchen', consultant.id);
    const rice = (await h.call('POST', `${BL()}/ingredients`, { token: consultant.token, body: { packCount: '1', name: 'Rice', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '1500' } })).body.ingredient;
    const made = await h.call('POST', `${BL()}/recipes`, { token: consultant.token, body: {
      name: 'Party jollof', expectedOutput: '10', expectedSaleableOutput: '10', lines: [{ ingredientId: rice.id, qty: '2000', unit: 'g' }],
      directCosts: [{ kind: 'labour', description: 'Batch cook', qty: '1', unitCost: '5000' }],
    } });
    expect(made.status).toBe(201);
    recipe = made.body.recipe;
    await h.call('POST', `${BL()}/expenses`, { token: consultant.token, body: { description: 'Rent', amount: '200000', period: '2026-09', classification: 'overhead' } });
    expect((await h.call('GET', `/v1/recipes/${recipe.id}`, { token: consultant.token })).body.labourCheck.status).toBe('clear');
    expect((await h.call('POST', `/v1/recipes/${recipe.id}/approve`, { token: consultant.token })).status).toBe(200);
  });

  it('saving salaries as overhead warns, and the next approval needs a reason that is logged', async () => {
    const exp = await h.call('POST', `${BL()}/expenses`, { token: consultant.token, body: { description: 'Kitchen staff salaries', amount: '300000', period: '2026-09', classification: 'overhead' } });
    expect(exp.status).toBe(201);
    expect(exp.body.labourWarning.recipes.map((r: any) => r.name)).toEqual(['Party jollof']);

    // Move the figures so the recipe needs approving again.
    const r0 = (await h.call('GET', `/v1/recipes/${recipe.id}`, { token: consultant.token })).body;
    expect(r0.labourCheck).toMatchObject({ status: 'warning', recipeLabour: [{ description: 'Batch cook' }], overheadLabour: [{ description: 'Kitchen staff salaries' }] });
    const edit = await h.call('PATCH', `/v1/recipes/${recipe.id}`, { token: consultant.token, body: { rowVersion: r0.row_version, expectedOutput: '12', expectedSaleableOutput: '12' } });
    expect(edit.status).toBe(200);

    const refused = await h.call('POST', `/v1/recipes/${recipe.id}/approve`, { token: consultant.token });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('LABOUR_DOUBLE_COUNT');
    expect(refused.body.details.overheadLabour[0].description).toBe('Kitchen staff salaries');
    expect((await h.call('POST', `/v1/recipes/${recipe.id}/approve`, { token: consultant.token, body: { confirmLabourNotInOverhead: true } })).status).toBe(400);

    const note = 'The batch cook is paid per batch and is not on the monthly payroll';
    const ok = await h.call('POST', `/v1/recipes/${recipe.id}/approve`, { token: consultant.token, body: { confirmLabourNotInOverhead: true, labourNote: note } });
    expect(ok.status).toBe(200);
    const after = (await h.call('GET', `/v1/recipes/${recipe.id}`, { token: consultant.token })).body;
    expect(after.labourCheck).toMatchObject({ status: 'confirmed', confirmation: { note } });
    const log = (await h.call('GET', `/v1/audit?business_id=${L.id}&action=recipe.labour_confirm`, { token: h.superToken })).body.items;
    expect(log[0].after.note).toBe(note);

    // The client never sees the check or the note.
    const asClient = (await h.call('GET', `/v1/recipes/${recipe.id}`, { token: L.clientToken })).body;
    expect(asClient.labourCheck).toBeUndefined();
    expect(JSON.stringify(asClient)).not.toContain(note);
  });

  it('the confirmation lapses when the labour lines or the staff costs change', async () => {
    await h.call('POST', `${BL()}/expenses`, { token: consultant.token, body: { description: 'Cleaner wages', amount: '50000', period: '2026-09', classification: 'overhead' } });
    expect((await h.call('GET', `/v1/recipes/${recipe.id}`, { token: consultant.token })).body.labourCheck.status).toBe('warning');
    // While it is unresolved, a costing report cannot go for review.
    const rep = await h.call('POST', '/v1/reports', { token: consultant.token, body: { businessId: L.id, type: 'costing', title: 'Labour check' } });
    const sub = await h.call('POST', `/v1/reports/${rep.body.id}/submit`, { token: consultant.token });
    expect(sub.status).toBe(409);
    expect(JSON.stringify(sub.body)).toContain('Party jollof: its direct labour may also be in the overhead expenses');
  });
});

describe('Audit 4: exports survive a restart (durable queue)', () => {
  const SYS = { role: 'super_admin' as const, actorId: null, businessId: null };
  const sql = (text: string, params: unknown[] = []) => withContext(h.db, SYS, async (q) => (await q.query(text, params)).rows);
  /** A job row as the API writes it, without waking any worker: as if the server stopped right after. */
  const pending = async (extra = '', requestedBy?: string) => {
    const client = (await sql('SELECT id FROM client_accounts WHERE business_id = $1', [A.id]))[0].id;
    return (await sql(
      `INSERT INTO export_jobs (business_id, requested_by_type, requested_by, audience, format${extra ? ', status, attempts, locked_until, locked_by' : ''})
       VALUES ($1, 'client', $2, 'client', 'json'${extra}) RETURNING id`, [A.id, requestedBy ?? client]))[0].id as string;
  };
  const job = async (id: string) => (await sql('SELECT status, attempts, error, locked_until, storage_key FROM export_jobs WHERE id = $1', [id]))[0];

  it('a job queued before a restart runs when a worker starts, and the client can download it', async () => {
    const id = await pending();
    await h.deps.queue.drain();
    expect(await job(id)).toMatchObject({ status: 'done', attempts: 1, error: null });
    const status = await h.call('GET', `/v1/me/exports/${id}`, { token: A.clientToken });
    expect(status.body.url).toBeTruthy();
  });

  it('a job held by a server that died is taken over once its lease runs out, but not before', async () => {
    const dead = await pending(", 'running', 1, now() - interval '1 minute', 'dead-box'");
    const live = await pending(", 'running', 1, now() + interval '10 minutes', 'other-box'");
    await h.deps.queue.drain();
    expect(await job(dead)).toMatchObject({ status: 'done', attempts: 2 });
    expect(await job(live)).toMatchObject({ status: 'running', attempts: 1 });
    await sql('UPDATE export_jobs SET status = $2, locked_until = NULL WHERE id = $1', [live, 'failed']);
  });

  it('a failing job is retried with a delay, then marked failed after three attempts', async () => {
    const { JobQueue, MAX_ATTEMPTS } = await import('../src/services/jobs');
    const broken = { ...h.deps.storage, put: async () => { throw new Error('storage unavailable'); } };
    const worker = new JobQueue(h.db, broken);
    const id = await pending();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      await worker.drain();
      const j = await job(id);
      expect(j.attempts).toBe(attempt);
      expect(j.error).toContain('storage unavailable');
      if (attempt < MAX_ATTEMPTS) {
        expect(j.status).toBe('queued');
        expect(new Date(j.locked_until).getTime()).toBeGreaterThan(Date.now()); // waiting before the next try
        await sql(`UPDATE export_jobs SET locked_until = now() - interval '1 second' WHERE id = $1`, [id]);
      } else {
        expect(j.status).toBe('failed');
      }
    }
    await worker.stop();
  });

  it('a staff export is not delivered once the requester has been deactivated', async () => {
    const leaver = await h.createStaff('consultant', 'export-leaver@staff.test');
    await h.call('PUT', `${B()}/assignment`, { token: h.superToken, body: { consultantId: leaver.id } });
    const id = (await sql(
      `INSERT INTO export_jobs (business_id, requested_by_type, requested_by, audience, format) VALUES ($1, 'staff', $2, 'staff', 'json') RETURNING id`,
      [A.id, leaver.id]))[0].id;
    expect((await h.call('POST', `/v1/staff/${leaver.id}/deactivate`, { token: h.superToken })).status).toBe(200);
    await h.deps.queue.drain();
    expect(await job(id)).toMatchObject({ status: 'failed', attempts: 1, storage_key: null });
    expect((await job(id)).error).toMatch(/no longer active/);
    await h.call('PUT', `${B()}/assignment`, { token: h.superToken, body: { consultantId: consultant.id } });
  });
});
