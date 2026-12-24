/**
 * Regression tests for the third audit (21 Dec 2026): staff hear about submissions on a
 * business nobody is assigned to, empty onboarding sections cannot be submitted, an overhead
 * rate whose figures changed is flagged however they changed, scaling shows the batch total
 * and can be kept, and an excluded competitor price never reads as included.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answers, setup, teardown, type Harness } from './helpers';

let h: Harness;
let A: Awaited<ReturnType<Harness['activeBusiness']>>;

beforeAll(async () => {
  h = await setup();
  A = await h.activeBusiness('Third Audit Kitchen', null);
});
afterAll(() => teardown(h));

const B = () => `/v1/businesses/${A.id}`;

async function onboardingLink(name: string, email: string) {
  const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Owner', businessName: name, contactEmail: email } });
  const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
  return { id: b.body.id as string, headers: { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! } };
}

describe('onboarding sections', () => {
  it('refuses to submit a section with nothing in it, but keeps it as a draft', async () => {
    const { headers } = await onboardingLink('Empty Form Cafe', 'empty@client.test');
    const put = (section: string, payload: object, submit = true) => h.call('PUT', `/v1/onboarding/submissions/${section}`, { headers, body: { payload, submit } });

    const empty = await put('business_profile', {});
    expect(empty.status).toBe(400);
    expect(empty.body.message).toContain('Business type / category is required');
    expect(empty.body.fields).toMatchObject({ country: expect.any(String), address: expect.any(String), businessType: expect.any(String) });
    expect((await put('business_profile', {}, false)).status).toBe(200); // a draft is fine

    // Blank rows count as nothing; a row without its first column, or with a price that is not a number, is refused.
    const dish = (answers('recipes').recipes as any[])[0];
    expect((await put('recipes', { recipes: [{ name: '', category: '' }] })).body.fields).toHaveProperty('recipes');
    expect((await put('recipes', { recipes: [{ ...dish, name: '' }] })).body.message).toContain('Product / recipe name is missing');
    expect((await put('recipes', { recipes: [{ ...dish, sellingPrice: 'two thousand' }] })).body.message).toContain('must be a number');
    await put('ingredients', answers('ingredients'));
    expect((await put('recipes', { recipes: [{ ...dish, sellingPrice: '2,000' }] })).status).toBe(200);
    expect((await put('sales_history', { monthlyRevenue: [] })).status).toBe(400);
  });

  it('accepts a file attached to the section in place of typed rows', async () => {
    const { headers } = await onboardingLink('Spreadsheet Cafe', 'sheet@client.test');
    const boundary = '----egf';
    const payload =
      `--${boundary}\r\nContent-Disposition: form-data; name="section"\r\n\r\nsales_history\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sales.csv"\r\nContent-Type: text/csv\r\n\r\nmonth,revenue\n2026-10,500000\r\n--${boundary}--\r\n`;
    const up = await h.call('POST', '/v1/onboarding/documents', { headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
    expect(up.status).toBe(201);
    expect((await h.call('PUT', '/v1/onboarding/submissions/sales_history', { headers, body: { payload: {}, submit: true } })).status).toBe(200);
  });
});

describe('staff notifications', () => {
  it('tell the SuperAdmins about a submission on a business nobody is assigned to', async () => {
    const { id, headers } = await onboardingLink('Unassigned Diner', 'unassigned@client.test');
    const put = await h.call('PUT', '/v1/onboarding/submissions/business_profile', { headers, body: { payload: answers('business_profile'), submit: true } });
    expect(put.status).toBe(200);
    const inbox = (await h.call('GET', '/v1/notifications', { token: h.superToken })).body.items;
    expect(inbox.some((n: any) => n.business_id === id && n.event === 'information_submitted')).toBe(true);
  });

  it('go to the assigned consultant only, once someone is assigned', async () => {
    const watcher = await h.createStaff('consultant', 'assigned-watcher@staff.test');
    const { id, headers } = await onboardingLink('Assigned Diner', 'assigned@client.test');
    await h.call('PUT', `/v1/businesses/${id}/assignment`, { token: h.superToken, body: { consultantId: watcher.id } });
    await h.call('PUT', '/v1/onboarding/submissions/business_profile', { headers, body: { payload: answers('business_profile'), submit: true } });
    const mine = (await h.call('GET', '/v1/notifications', { token: watcher.token })).body.items;
    expect(mine.some((n: any) => n.business_id === id && n.event === 'information_submitted')).toBe(true);
    const owners = (await h.call('GET', '/v1/notifications', { token: h.superToken })).body.items;
    expect(owners.some((n: any) => n.business_id === id && n.event === 'information_submitted')).toBe(false);
  });
});

describe('overhead rate inputs (spec 2.4.6, 2.9.4)', () => {
  it('flags the approved rate however its months changed, and will not approve a rate whose figures moved', async () => {
    await h.call('POST', `${B()}/expenses`, { token: h.superToken, body: { description: 'Rent', amount: '200000', period: '2026-05', frequency: 'every_month', classification: 'overhead' } });
    for (const p of ['2026-05', '2026-06']) await h.call('PUT', `${B()}/revenue/${p}`, { token: h.superToken, body: { revenue: '1000000' } });
    const calc = await h.call('POST', `${B()}/overhead-rate/calculate`, { token: h.superToken, body: { fromPeriod: '2026-05', toPeriod: '2026-06' } });
    expect(calc.status).toBe(201);

    // Changed between calculating and approving: approval is refused.
    await h.call('PUT', `${B()}/revenue/2026-06`, { token: h.superToken, body: { revenue: '1100000' } });
    const stale = await h.call('POST', `${B()}/overhead-rate/approve`, { token: h.superToken, body: { overheadRateId: calc.body.overheadRate.id } });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('RATE_INPUTS_CHANGED');

    const again = await h.call('POST', `${B()}/overhead-rate/calculate`, { token: h.superToken, body: { fromPeriod: '2026-05', toPeriod: '2026-06' } });
    expect((await h.call('POST', `${B()}/overhead-rate/approve`, { token: h.superToken, body: { overheadRateId: again.body.overheadRate.id } })).status).toBe(200);
    const flagOf = async () => (await h.call('GET', `${B()}/recipes`, { token: h.superToken })).body.overheadRate.inputsChanged;
    expect(await flagOf()).toBe(false);

    // A change that bypasses the routes which set the flag (as an import does) still shows.
    await h.db.execAsOwner(
      `INSERT INTO expenses (business_id, description, amount, monthly_amount, period, classification, cost_behaviour) VALUES ('${A.id}', 'Generator', 50000, 50000, '2026-06', 'overhead', 'unclassified')`,
    );
    expect(await flagOf()).toBe(true);
    const rates = (await h.call('GET', `${B()}/overhead-rates`, { token: h.superToken })).body.items;
    expect(rates.find((r: any) => r.approved).inputs_changed).toBe(true);
  });
});

describe('scaling a recipe (spec 2.2.6)', () => {
  it('shows the batch total at the new size and saves it as a new recipe', async () => {
    const rice = await h.call('POST', `${B()}/ingredients`, { token: h.superToken, body: { name: 'Scale rice', purchaseUnit: 'kg', packCount: '1', qtyPerPack: '10', standardUnit: 'g', price: '20000' } });
    const recipe = await h.call('POST', `${B()}/recipes`, {
      token: h.superToken,
      body: {
        name: 'Scaled jollof', expectedOutput: '10', expectedSaleableOutput: '10', outputUnit: 'plates',
        lines: [{ ingredientId: rice.body.ingredient.id, qty: '1000', unit: 'g' }],
        directCosts: [{ kind: 'packaging', description: 'Bowl', qty: '10', purchaseQty: '100', purchasePrice: '10000' }],
      },
    });
    expect(recipe.status).toBe(201);
    const id = recipe.body.recipe?.id ?? recipe.body.id;

    const preview = await h.call('POST', `/v1/recipes/${id}/scale`, { token: h.superToken, body: { newOutput: '40' } });
    expect(preview.status).toBe(200);
    // 1 kg of rice at ₦2,000 a kg and 10 bowls at ₦100, four times over.
    expect(preview.body).toMatchObject({ factor: '4', ingredientCost: '8000.0000', packagingCost: '4000.0000', batchDirectCost: '12000.0000', incomplete: null });
    expect(preview.body.lines[0].qty).toBe('4000.000000');
    expect(preview.body.directCosts[0].qty).toBe('40.000000');

    const saved = await h.call('POST', `/v1/recipes/${id}/scale/save`, { token: h.superToken, body: { newOutput: '40' } });
    expect(saved.status).toBe(201);
    expect(saved.body.recipe).toMatchObject({ name: 'Scaled jollof (batch of 40 plates)', expected_output: '40.000000', batch_direct_cost: '12000.0000' });
    expect(saved.body.recipe.direct_cost_per_unit).toBe(preview.body.directCostPerUnit);
    // The recipe it came from is unchanged, and the same name is not used twice.
    expect((await h.call('GET', `/v1/recipes/${id}`, { token: h.superToken })).body.expected_output).toBe('10.000000');
    expect((await h.call('POST', `/v1/recipes/${id}/scale/save`, { token: h.superToken, body: { newOutput: '40' } })).status).toBe(409);
    // A client can preview but not save.
    expect([403, 404]).toContain((await h.call('POST', `/v1/recipes/${id}/scale/save`, { token: A.clientToken, body: { newOutput: '40' } })).status);
    expect((await h.call('POST', `/v1/recipes/${id}/scale`, { token: A.clientToken, body: { newOutput: '40' } })).status).toBe(200);
  });
});

describe('competitor prices', () => {
  it('an exclusion needs a reason, and putting the price back clears it', async () => {
    const recipe = await h.call('POST', `${B()}/recipes`, { token: h.superToken, body: { name: 'Competitor fish', expectedOutput: '1', expectedSaleableOutput: '1', lines: [] } });
    const rid = recipe.body.recipe?.id ?? recipe.body.id;
    const c = await h.call('POST', `/v1/recipes/${rid}/competitors`, { token: h.superToken, body: { product: 'Fish', competitor: 'Next door', price: '3000' } });
    expect(c.status).toBe(201);
    const noReason = await h.call('PATCH', `/v1/competitors/${c.body.id}`, { token: h.superToken, body: { rowVersion: c.body.row_version, includeInAverage: false } });
    expect(noReason.status).toBe(400);
    const out = await h.call('PATCH', `/v1/competitors/${c.body.id}`, { token: h.superToken, body: { rowVersion: c.body.row_version, includeInAverage: false, exclusionReason: 'Promotional price' } });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ include_in_average: false, exclusion_reason: 'Promotional price' });
    // Editing other details keeps the exclusion.
    const edited = await h.call('PATCH', `/v1/competitors/${c.body.id}`, { token: h.superToken, body: { rowVersion: out.body.row_version, notes: 'Seen on Saturday' } });
    expect(edited.body).toMatchObject({ include_in_average: false, exclusion_reason: 'Promotional price' });
    const list = await h.call('GET', `/v1/recipes/${rid}/competitors`, { token: h.superToken });
    expect(list.body.stats.count).toBe(0);
    const back = await h.call('PATCH', `/v1/competitors/${c.body.id}`, { token: h.superToken, body: { rowVersion: edited.body.row_version, includeInAverage: true } });
    expect(back.body).toMatchObject({ include_in_average: true, exclusion_reason: null });
  });
});
