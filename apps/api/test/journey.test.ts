/**
 * The whole client journey of the master specification, in order, through the API:
 * registration → onboarding → review → activation (Phase 1), ingredient → recipe → direct
 * cost → overhead → price → profitability (Phase 2), sales → contribution → break-even → menu
 * engineering → report → release (Phase 3), then continued use by the client. Figures are the
 * specification's own worked examples where it gives them.
 *
 * Each step depends on the one before, as in real use: run the file as a whole.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answers, setup, teardown, PASSWORD, type Harness } from './helpers';

let h: Harness;
let admin: { id: string; token: string };
let consultant: { id: string; token: string };
let bizId: string;
let onb: Record<string, string>;
let clientToken: string;
const CLIENT_EMAIL = 'owner@shawarma-spot.test';
const ids: Record<string, string> = {};
const B = () => `/v1/businesses/${bizId}`;
const money = (v: string | null | undefined) => Number(v);

beforeAll(async () => {
  h = await setup();
  admin = await h.createStaff('admin', 'ada@staff.test', { canAssignConsultants: true, canManageWorkspaces: true });
  consultant = await h.createStaff('consultant', 'tunde@staff.test');
});
afterAll(() => teardown(h));

describe('Phase 1: registration, onboarding and activation (spec 1.7, 1.8)', () => {
  it('stage 1: an Admin registers the client and business, with a unique record', async () => {
    const b = await h.call('POST', '/v1/businesses', {
      token: admin.token,
      body: { clientName: 'Bisi Ade', businessName: 'Shawarma Spot', contactEmail: CLIENT_EMAIL, internalNotes: 'INTERNAL: owner wants low prices' },
    });
    expect(b.status).toBe(201);
    bizId = b.body.id;
    expect(b.body.engagement_status).toBe('new_client');
    // Spec 1.16: the SuperAdmin hears about a new client.
    const notes = await h.call('GET', '/v1/notifications', { token: h.superToken });
    expect(JSON.stringify(notes.body)).toContain('Shawarma Spot');
  });

  it('the Admin assigns a consultant, who then sees the business and nothing else', async () => {
    expect((await h.call('PUT', `${B()}/assignment`, { token: admin.token, body: { consultantId: consultant.id } })).status).toBe(200);
    const list = await h.call('GET', '/v1/businesses', { token: consultant.token });
    expect(list.body.items.map((x: any) => x.id)).toEqual([bizId]);
  });

  it('stage 2: a secure onboarding link gives the client the submission portal only', async () => {
    const link = await h.call('POST', `${B()}/onboarding-link`, { token: admin.token });
    expect(link.status).toBe(201);
    onb = { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! };
    expect((await h.call('GET', `${B()}`, { token: h.superToken })).body.engagement_status).toBe('onboarding_initiated');
    // The link opens the forms, never the workspace or the staff side.
    expect((await h.call('GET', '/v1/onboarding/forms', { headers: onb })).status).toBe(200);
    expect((await h.call('GET', '/v1/me', { headers: onb })).status).toBe(401);
    expect((await h.call('GET', `${B()}/ingredients`, { headers: onb })).status).toBe(401);
  });

  it('stage 3: the client submits every section', async () => {
    const forms = (await h.call('GET', '/v1/onboarding/forms', { headers: onb })).body.forms;
    expect(forms.length).toBeGreaterThan(0);
    for (const f of forms) {
      const r = await h.call('PUT', `/v1/onboarding/submissions/${f.section}`, { headers: onb, body: { payload: answers(f.section, { note: `answers for ${f.section}` }), submit: true } });
      expect(r.status, f.section).toBe(200);
    }
    expect((await h.call('GET', B(), { token: h.superToken })).body.engagement_status).toBe('information_submitted');
    // Spec 1.16: one confirmation once everything is in.
    const received = h.mailer.outbox.filter((m) => m.to === CLIENT_EMAIL && /We have your information/.test(m.subject));
    expect(received).toHaveLength(1);
  });

  it('stage 4: the consultant asks for a correction; the client sees the request, not internal notes, and resubmits', async () => {
    const subs = (await h.call('GET', `${B()}/submissions`, { token: consultant.token })).body.submissions;
    const first = subs[0];
    const req = await h.call('POST', `/v1/submissions/${first.id}/request-correction`, { token: consultant.token, body: { requestedChanges: 'Please add your weekly rent.' } });
    expect(req.status).toBe(200);
    const forms = (await h.call('GET', '/v1/onboarding/forms', { headers: onb })).body;
    expect(JSON.stringify(forms)).toContain('Please add your weekly rent.');
    expect(JSON.stringify(forms)).not.toContain('INTERNAL');
    const again = await h.call('PUT', `/v1/onboarding/submissions/${first.section}`, { headers: onb, body: { payload: answers(first.section, { note: 'rent added' }), submit: true } });
    expect(again.status).toBe(200);
    for (const s of (await h.call('GET', `${B()}/submissions`, { token: consultant.token })).body.submissions) {
      expect((await h.call('POST', `/v1/submissions/${s.id}/validate`, { token: consultant.token })).status).toBe(200);
    }
  });

  it('stage 7: activation needs the right role and a licence; then the client gets access', async () => {
    // A consultant cannot activate (spec 1.3 C); nor can anyone without a licence (spec 1.6).
    expect((await h.call('POST', `${B()}/activate`, { token: consultant.token })).status).toBe(403);
    expect((await h.call('POST', `${B()}/activate`, { token: admin.token })).status).toBeGreaterThanOrEqual(400);
    expect((await h.call('PUT', `${B()}/licence`, { token: h.superToken, body: { startsOn: '2026-01-01', expiresOn: '2099-12-31', status: 'active' } })).status).toBe(200);
    const act = await h.call('POST', `${B()}/activate`, { token: admin.token });
    expect(act.status).toBe(200);
    expect((await h.call('GET', B(), { token: h.superToken })).body.engagement_status).toBe('client_workspace_activated');
    // The onboarding link closes; the client sets a password from the activation email.
    expect([401, 403]).toContain((await h.call('GET', '/v1/onboarding/forms', { headers: onb })).status);
    expect((await h.call('POST', '/v1/auth/password/reset', { body: { token: h.lastTokenFor(CLIENT_EMAIL), password: PASSWORD } })).status).toBe(204);
    const login = await h.call('POST', '/v1/auth/client/login', { body: { email: CLIENT_EMAIL, password: PASSWORD } });
    expect(login.status).toBe(200);
    clientToken = login.body.accessToken;
    const me = await h.call('GET', '/v1/me', { token: clientToken });
    expect(me.body.business.business_name).toBe('Shawarma Spot');
    expect(JSON.stringify(me.body)).not.toContain('INTERNAL');
    // Spec 1.4: one business per client, no way to add another.
    expect((await h.call('POST', '/v1/businesses', { token: clientToken, body: { clientName: 'x', businessName: 'Second', contactEmail: 'x@y.test' } })).status).toBe(403);
  });
});

describe('Phase 2A: onboarding is the source of the costing records', () => {
  it('what the client submitted is already in the modules, with nothing entered again', async () => {
    const names = async (path: string, key = 'name') => (await h.call('GET', `${B()}/${path}`, { token: consultant.token })).body.items.map((x: any) => x[key]);
    expect(await names('ingredients')).toEqual(['Test ingredient']);
    expect(await names('recipes')).toEqual(['Test dish']);
    expect(await names('expenses', 'description')).toEqual(['Shop rent']);
    expect(await names('sales?period=2026-10', 'product_name')).toEqual(['Test dish']);
  });

  it('the placeholder records are retired, so the figures below are the specification\'s own', async () => {
    const items = async (path: string) => (await h.call('GET', `${B()}/${path}`, { token: consultant.token })).body.items as any[];
    for (const r of await items('recipes')) expect((await h.call('POST', `/v1/recipes/${r.id}/retire`, { token: consultant.token, body: {} })).status).toBe(200);
    for (const i of await items('ingredients')) expect((await h.call('POST', `/v1/ingredients/${i.id}/retire`, { token: consultant.token, body: {} })).status).toBe(200);
    for (const e of await items('expenses')) expect((await h.call('POST', `/v1/expenses/${e.id}/retire`, { token: consultant.token, body: {} })).status).toBe(200);
    for (const x of await items('sales?period=2026-10')) expect((await h.call('POST', `/v1/sales/${x.id}/void`, { token: consultant.token })).status).toBe(200);
    // Nothing brings them back: an entry is written again only when it changes.
    expect((await h.call('POST', `${B()}/onboarding-import`, { token: h.superToken })).status).toBe(200);
    expect(await items('recipes')).toEqual([]);
    expect(await items('ingredients')).toEqual([]);
  });
});

describe('Phase 2: costing and pricing with the specification\'s figures', () => {
  it('2.1.5: a carton of 4 × 5 L for ₦52,000 is ₦2,600 per litre, ₦2.60 per ml', async () => {
    const r = await h.call('POST', `${B()}/ingredients`, { token: consultant.token, body: { name: 'Vegetable oil', category: 'Oils', purchaseUnit: 'l', packCount: '4', qtyPerPack: '5', standardUnit: 'ml', price: '52000', supplier: 'Mile 12' } });
    expect(r.status).toBe(201);
    ids.oil = r.body.ingredient.id;
    expect(r.body.ingredient.purchased_std_qty).toMatch(/^20000(\.0+)?$/);
    expect(money(r.body.ingredient.cost_per_standard_unit)).toBe(2.6);
  });

  it('2.1.6: 1 kg of chicken for ₦3,000 with 800 g usable is 80% yield, 20% loss, ₦3.75 per usable gram', async () => {
    const r = await h.call('POST', `${B()}/ingredients`, { token: consultant.token, body: { name: 'Chicken', category: 'Meat', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '3000', usableQty: '800', yieldMethod: 'measured' } });
    ids.chicken = r.body.ingredient.id;
    expect(money(r.body.ingredient.yield_pct)).toBe(80);
    expect(money(r.body.ingredient.loss_pct)).toBe(20);
    expect(money(r.body.ingredient.usable_unit_cost)).toBe(3.75);
    expect(r.body.ingredient.yield_method).toBe('measured');
  });

  it('2.2.4: 50 kg of flour for ₦75,000 is ₦1.50 per gram', async () => {
    const r = await h.call('POST', `${B()}/ingredients`, { token: consultant.token, body: { name: 'Flour', purchaseUnit: 'kg', qtyPerPack: '50', standardUnit: 'g', price: '75000' } });
    ids.flour = r.body.ingredient.id;
    expect(money(r.body.ingredient.usable_unit_cost)).toBe(1.5);
  });

  it('2.2 and 2.3: a batch of 50 shawarmas; packaging 50 of 100 containers for ₦15,000 is ₦7,500', async () => {
    const r = await h.call('POST', `${B()}/recipes`, {
      token: consultant.token,
      body: {
        name: 'Chicken Shawarma', category: 'Wraps', expectedOutput: '50', expectedSaleableOutput: '50', outputUnit: 'wrap', portionSize: '1 wrap',
        lines: [
          { ingredientId: ids.chicken, qty: '300', unit: 'g' }, // 2.1.6: 300 g × ₦3.75 = ₦1,125
          { ingredientId: ids.flour, qty: '500', unit: 'g' }, // 2.2.4: 500 g × ₦1.50 = ₦750
          { ingredientId: ids.oil, qty: '250', unit: 'ml' }, // 2.1.5: 250 ml × ₦2.60 = ₦650
        ],
        directCosts: [{ kind: 'packaging', description: 'Container', qty: '50', purchaseQty: '100', purchasePrice: '15000' }],
      },
    });
    expect(r.status).toBe(201);
    ids.shawarma = r.body.recipe.id;
    const costs = Object.fromEntries(r.body.recipe.lines.map((l: any) => [l.ingredient_id, money(l.line_cost)]));
    expect(costs[ids.chicken!]).toBe(1125);
    expect(costs[ids.flour!]).toBe(750);
    expect(costs[ids.oil!]).toBe(650);
    expect(money(r.body.recipe.ingredient_cost)).toBe(2525);
    expect(money(r.body.recipe.packaging_cost)).toBe(7500);
    // 2.3.6: (2,525 + 7,500) ÷ 50 saleable = ₦200.50 per wrap.
    expect(money(r.body.recipe.batch_direct_cost)).toBe(10025);
    expect(money(r.body.recipe.direct_cost_per_unit)).toBe(200.5);
  });

  it('2.2.6: scaling 50 to 100 doubles each quantity (a preview; the recipe is unchanged)', async () => {
    const s = await h.call('POST', `/v1/recipes/${ids.shawarma}/scale`, { token: consultant.token, body: { newOutput: '100' } });
    expect(s.status).toBe(200);
    const chicken = s.body.lines.find((l: any) => l.ingredientId === ids.chicken);
    expect(money(chicken.qty)).toBe(600);
  });

  it('2.4.2: a weekly expense counts as weekly × 52 ÷ 12 a month', async () => {
    const r = await h.call('POST', `${B()}/expenses`, { token: consultant.token, body: { description: 'Cleaner', category: 'Cleaning', amount: '12000', frequency: 'weekly', period: '2026-12', classification: 'overhead', costBehaviour: 'fixed' } });
    expect(r.status).toBe(201);
    expect(money(r.body.monthly_amount)).toBe(52000);
  });

  it('2.4.4: overhead of 1.8 M on revenue of 9 M over three months is 20%, not an average of monthly rates', async () => {
    const months = [['2026-07', '550000', '2500000'], ['2026-08', '600000', '3000000'], ['2026-09', '650000', '3500000']];
    for (const [period, overhead, revenue] of months) {
      expect((await h.call('PUT', `${B()}/revenue/${period}`, { token: consultant.token, body: { revenue } })).status).toBe(200);
      expect((await h.call('POST', `${B()}/expenses`, { token: consultant.token, body: { description: 'Rent and running costs', category: 'Rent', amount: overhead, period, classification: 'overhead', costBehaviour: 'fixed' } })).status).toBe(201);
    }
    const calc = await h.call('POST', `${B()}/overhead-rate/calculate`, { token: consultant.token, body: { fromPeriod: '2026-07', toPeriod: '2026-09', assumptions: 'Three normal months', effectiveFrom: '2026-10-01' } });
    expect(calc.status).toBe(201);
    expect(money(calc.body.overheadRate.rate)).toBe(0.2);
    expect(money(calc.body.overheadRate.total_overhead)).toBe(1800000);
    expect(money(calc.body.overheadRate.total_revenue)).toBe(9000000);
    expect(calc.body.months).toHaveLength(3);
    ids.rate = calc.body.overheadRate.id;
  });

  it('2.4.5: projected 800,000 on 4,000,000 is 20% and is marked projected', async () => {
    const p = await h.call('POST', `${B()}/overhead-rate/calculate`, { token: consultant.token, body: { method: 'projected', projectedOverhead: '800000', projectedRevenue: '4000000' } });
    expect(p.status).toBe(201);
    expect(p.body.overheadRate.method).toBe('projected');
    expect(money(p.body.overheadRate.rate)).toBe(0.2);
  });

  it('2.4.7, 2.6.3: approving the rate prices the product: ₦200.50 ÷ (1 − 0.20 − 0.20)', async () => {
    const a = await h.call('POST', `${B()}/overhead-rate/approve`, { token: consultant.token, body: { overheadRateId: ids.rate } });
    expect(a.status).toBe(200);
    expect(a.body.recalculated.some((x: any) => x.entity === 'pricing' && x.ok)).toBe(true);
    const cur = (await h.call('GET', `/v1/recipes/${ids.shawarma}/pricing`, { token: consultant.token })).body;
    expect(money(cur.target_margin)).toBe(0.2); // 2.6.2 default
    const p = (await h.call('PUT', `/v1/recipes/${ids.shawarma}/pricing`, { token: consultant.token, body: { rowVersion: cur.row_version, evaluatedPriceType: 'suggested' } })).body.pricing;
    expect(money(p.suggested_price)).toBeCloseTo(334.1667, 3);
    // 2.6.4: the breakdown adds up to the price; overhead is not added on top.
    expect(money(p.overhead_amount)).toBeCloseTo(money(p.evaluated_price) * 0.2, 2);
    expect(money(p.total_cost)).toBeCloseTo(200.5 + money(p.overhead_amount), 2);
    expect(money(p.profit)).toBeCloseTo(money(p.evaluated_price) - money(p.total_cost), 2);
    expect(p.margin_status).toBe('target_achieved');
    ids.pricingVersion = p.row_version;
  });

  it('2.6.3: overhead and margin together at 100% or more are refused', async () => {
    const r = await h.call('PUT', `/v1/recipes/${ids.shawarma}/pricing`, { token: consultant.token, body: { rowVersion: ids.pricingVersion, targetMargin: '0.8' } });
    const refused = r.status === 400 || (r.body.pricing?.calc_errors?.length ?? 0) > 0;
    expect(refused).toBe(true);
    if (r.status === 200) ids.pricingVersion = r.body.pricing.row_version;
    const back = await h.call('PUT', `/v1/recipes/${ids.shawarma}/pricing`, { token: consultant.token, body: { rowVersion: ids.pricingVersion, targetMargin: '0.2' } });
    expect(back.status).toBe(200);
    ids.pricingVersion = back.body.pricing.row_version;
  });

  it('2.6.7: rounding up to ₦350 recalculates the margin instead of assuming 20%', async () => {
    const r = await h.call('PUT', `/v1/recipes/${ids.shawarma}/pricing`, { token: consultant.token, body: { rowVersion: ids.pricingVersion, roundingStep: '50', roundingMode: 'up', evaluatedPriceType: 'rounded' } });
    const p = r.body.pricing;
    expect(money(p.rounded_price)).toBe(350);
    expect(money(p.evaluated_price)).toBe(350);
    // (350 − 200.50 − 70) ÷ 350 = 22.71%
    expect(money(p.actual_margin_pct)).toBeCloseTo(22.71, 1);
    expect(p.margin_status).toBe('above_target');
    // 2.8.5: food cost is ingredients per unit (2,525 ÷ 50 = 50.50) over the price.
    expect(money(p.food_cost_pct)).toBeCloseTo((50.5 / 350) * 100, 1);
    ids.pricingVersion = p.row_version;
  });

  it('2.6.5, 2.8.7: a current price at or below total cost is flagged as a loss', async () => {
    const r = await h.call('PUT', `/v1/recipes/${ids.shawarma}/pricing`, { token: consultant.token, body: { rowVersion: ids.pricingVersion, currentPrice: '240' } });
    const p = r.body.pricing;
    // At ₦240: overhead ₦48, total cost ₦248.50 > ₦240.
    expect(p.current_status).toBe('loss');
    ids.pricingVersion = p.row_version;
  });

  it('2.7: competitor averages use only comparable prices, and an exclusion needs a reason', async () => {
    const add = (body: object) => h.call('POST', `/v1/recipes/${ids.shawarma}/competitors`, { token: consultant.token, body: { product: 'Chicken shawarma', location: 'Lekki', observedOn: '2026-10-05', source: 'Menu board', ...body } });
    expect((await add({ competitor: 'Wrap King', price: '400', comparable: true, includeInAverage: true })).status).toBe(201);
    expect((await add({ competitor: 'Shawarma Hub', price: '300', comparable: true, includeInAverage: true })).status).toBe(201);
    expect((await add({ competitor: 'Jumbo Wraps', price: '900', comparable: true, includeInAverage: false })).status).toBe(400);
    expect((await add({ competitor: 'Jumbo Wraps', price: '900', comparable: false, includeInAverage: false, exclusionReason: 'Double size' })).status).toBe(201);
    const c = (await h.call('GET', `/v1/recipes/${ids.shawarma}/competitors`, { token: consultant.token })).body;
    expect(c.stats.count).toBe(2);
    expect(money(c.stats.average)).toBe(350);
    expect(money(c.stats.low)).toBe(300);
    expect(money(c.stats.high)).toBe(400);
    const current = c.comparison.find((x: any) => x.kind === 'current');
    expect(current.position).toBe('below'); // ₦240 against ₦350
    // Competitors never move the suggested price.
    expect(money((await h.call('GET', `/v1/recipes/${ids.shawarma}/pricing`, { token: consultant.token })).body.suggested_price)).toBeCloseTo(334.1667, 3);
  });

  it('two more menu products are costed and every costing is approved', async () => {
    for (const [name, chicken] of [['Beef Shawarma', '320'], ['Chicken Burger', '400']] as const) {
      const r = await h.call('POST', `${B()}/recipes`, { token: consultant.token, body: { name, category: name.includes('Burger') ? 'Burgers' : 'Wraps', expectedOutput: '10', expectedSaleableOutput: '10', lines: [{ ingredientId: ids.chicken, qty: chicken, unit: 'g' }] } });
      expect(r.status).toBe(201);
      ids[name] = r.body.recipe.id;
    }
    for (const id of [ids.shawarma, ids['Beef Shawarma'], ids['Chicken Burger']]) {
      expect((await h.call('POST', `/v1/recipes/${id}/approve`, { token: consultant.token })).status, id).toBe(200);
    }
  });

  it('1.5, 2.9: the client changes a supplier price; the cost flows through and the approved costing is kept', async () => {
    const chicken = (await h.call('GET', '/v1/me/ingredients', { token: clientToken })).body.items.find((i: any) => i.id === ids.chicken);
    const r = await h.call('PATCH', `/v1/ingredients/${ids.chicken}`, { token: clientToken, body: { rowVersion: chicken.row_version, price: '3200' } });
    expect(r.status).toBe(200);
    // 1.5: the system says what was recalculated.
    expect(r.body.recalculated.map((x: any) => x.entity)).toEqual(expect.arrayContaining(['ingredients', 'recipes', 'pricing']));
    const recipe = (await h.call('GET', `/v1/recipes/${ids.shawarma}`, { token: consultant.token })).body;
    expect(recipe.changed_since_approval).toBe(true);
    expect(money(recipe.ingredient_cost)).toBe(2525 + 300 * (3200 / 800 - 3.75)); // chicken now ₦4.00 per usable gram
    const versions = (await h.call('GET', `/v1/recipes/${ids.shawarma}/versions`, { token: consultant.token })).body.items;
    expect(money(versions[0].snapshot.ingredient_cost)).toBe(2525);
    // The price history keeps both prices with their dates (2.1.10).
    const prices = (await h.call('GET', `/v1/ingredients/${ids.chicken}/prices`, { token: consultant.token })).body.items.map((x: any) => money(x.price));
    expect(prices).toEqual(expect.arrayContaining([3000, 3200]));
    // The client cannot touch the methodology: the overhead rate is not theirs to see or set.
    expect((await h.call('GET', '/v1/me/overhead-rates', { token: clientToken })).status).toBe(404);
  });
});

describe('Phase 3: sales, profitability, break-even and menu engineering', () => {
  it('3.2.2: October 2026 sales are entered; a product not on the menu is flagged for review', async () => {
    const lines = [['Chicken Shawarma', '120', '600000'], ['Beef Shawarma', '85', '425000'], ['Chicken Burger', '60', '360000'], ['Zobo drink', '40', '20000']];
    for (const [productName, qtySold, revenue] of lines) {
      const r = await h.call('POST', `${B()}/sales`, { token: consultant.token, body: { period: '2026-10', productName, qtySold, revenue } });
      expect(r.status, productName).toBe(201);
      if (productName === 'Zobo drink') expect(r.body.matched).toBe(false);
    }
    // 3.8: a second entry for the same product and month does not double count.
    expect((await h.call('POST', `${B()}/sales`, { token: consultant.token, body: { period: '2026-10', productName: 'Chicken Shawarma', qtySold: '1', revenue: '5000' } })).status).toBe(409);
  });

  it('3.2.4: totals, average realised price and share of revenue', async () => {
    const s = (await h.call('GET', `${B()}/analysis/sales-performance?period=2026-10`, { token: consultant.token })).body;
    expect(s.available).toBe(true);
    const shawarma = s.items.find((i: any) => i.name === 'Chicken Shawarma');
    expect(money(shawarma.averagePrice)).toBe(5000); // 600,000 ÷ 120
    expect(s.bestSellers[0]).toBe(ids.shawarma);
    expect(s.unmatched).toBeTruthy();
    // Share is against all revenue recorded for the month, matched or not.
    expect(money(shawarma.revenueSharePct)).toBeCloseTo((600000 / money(s.totalRevenue)) * 100, 1);
  });

  it('3.3: contribution uses the approved cost and says so; ranked five ways', async () => {
    const c = (await h.call('GET', `${B()}/analysis/contribution?period=2026-10`, { token: consultant.token })).body;
    const shawarma = c.items.find((i: any) => i.name === 'Chicken Shawarma');
    // Approved cost (₦200.50), not the draft after the client's price change.
    expect(money(shawarma.variableCost)).toBe(200.5);
    expect(shawarma.costSource).not.toBe('draft');
    expect(money(shawarma.contributionPerUnit)).toBe(5000 - 200.5);
    expect(money(shawarma.totalContribution)).toBe((5000 - 200.5) * 120);
    for (const k of ['highestTotalContribution', 'highestContributionPerUnit', 'lowestContributionPerUnit', 'highestSalesVolume', 'highestRevenue']) {
      expect(c.rankings[k], k).toBeTruthy();
    }
    expect(c.costBasisNote).toBeTruthy();
  });

  it('3.4: break-even for a product rounds up to a whole unit; a price under cost is a warning, not a number', async () => {
    const be = (await h.call('GET', `${B()}/analysis/break-even?period=2026-10&productId=${ids.shawarma}`, { token: consultant.token })).body;
    // Fixed costs for October: the weekly cleaner starts in December, so none are recorded yet.
    const fixed = money(be.fixedCosts);
    const contribution = money(be.contributionPerUnit);
    expect(contribution).toBeGreaterThan(0);
    expect(money(be.breakEvenQuantity)).toBe(Math.ceil(fixed / contribution));
    // What-if (3.4.5): ₦600,000 of fixed cost.
    const what = (await h.call('GET', `${B()}/analysis/break-even?period=2026-10&productId=${ids.shawarma}&fixedCosts=600000`, { token: consultant.token })).body;
    expect(money(what.breakEvenQuantity)).toBe(Math.ceil(600000 / contribution));
    expect(money(what.breakEvenRevenue)).toBeCloseTo(Math.ceil(600000 / contribution) * money(what.price), 2);
    const bad = (await h.call('GET', `${B()}/analysis/break-even?period=2026-10&productId=${ids.shawarma}&price=100&fixedCosts=600000`, { token: consultant.token })).body;
    expect(bad.warnings).toContain('NON_POSITIVE_CONTRIBUTION');
    expect(bad.breakEvenQuantity ?? null).toBeNull();
  });

  it('3.5: menu engineering waits for reviewed sales, then classifies against the averages', async () => {
    const before = (await h.call('GET', `${B()}/analysis/menu-engineering?period=2026-10`, { token: consultant.token })).body;
    expect(before.items?.length ?? 0).toBe(0);
    for (const line of (await h.call('GET', `${B()}/sales?period=2026-10`, { token: consultant.token })).body.items) {
      if (!line.matched) continue;
      expect((await h.call('PATCH', `/v1/sales/${line.id}`, { token: consultant.token, body: { rowVersion: line.row_version, reviewed: true } })).status).toBe(200);
    }
    const m = (await h.call('GET', `${B()}/analysis/menu-engineering?period=2026-10`, { token: consultant.token })).body;
    expect(m.items).toHaveLength(3);
    const avgQty = (120 + 85 + 60) / 3;
    for (const i of m.items) {
      const popular = money(i.qtySold) >= avgQty;
      const strong = money(i.contributionPerUnit) >= money(m.averageContribution);
      const expected = popular ? (strong ? 'star' : 'plowhorse') : strong ? 'puzzle' : 'dog';
      expect(i.class, i.name).toBe(expected);
    }
    expect(m.rule).toBeTruthy(); // 3.5.4: the thresholds are stated
    expect((await h.call('PUT', `${B()}/analysis/menu-engineering/observations/${ids.shawarma}`, { token: consultant.token, body: { period: '2026-10', observation: 'Keep it on the front of the menu.' } })).status).toBe(200);
  });

  it('3.6: the dashboard fills itself from the modules and filters by category', async () => {
    const d = (await h.call('GET', `${B()}/analysis/dashboard?period=2026-10`, { token: consultant.token })).body;
    expect(d.overview.products).toBe(3);
    expect(d.sales.available).toBe(true);
    const wraps = (await h.call('GET', `${B()}/analysis/dashboard?period=2026-10&category=Wraps`, { token: consultant.token })).body;
    expect(wraps.overview.products).toBe(2);
    // An empty month says so rather than showing zeros as results.
    const empty = (await h.call('GET', `${B()}/analysis/dashboard?period=2026-03`, { token: consultant.token })).body;
    expect(empty.sales.available).toBe(false);
  });
});

describe('Reports, release and continued use (spec 1.12, 1.13, 3.7, 3.10)', () => {
  it('a consultant prepares a report; only an authorised approver approves; only then can it be released', async () => {
    const rep = await h.call('POST', '/v1/reports', { token: consultant.token, body: { businessId: bizId, type: 'menu_engineering', title: 'Menu review, October 2026', period: '2026-10', observations: 'Raise the burger price.' } });
    expect(rep.status).toBe(201);
    ids.report = rep.body.id;
    expect((await h.call('GET', '/v1/me/reports', { token: clientToken })).body.items).toEqual([]);
    expect((await h.call('POST', `/v1/reports/${ids.report}/submit`, { token: consultant.token })).status).toBe(200);
    // Neither the consultant nor an Admin without the flag may approve (1.3, 1.13).
    expect((await h.call('POST', `/v1/reports/${ids.report}/approve`, { token: consultant.token })).status).toBe(403);
    expect((await h.call('POST', `/v1/reports/${ids.report}/approve`, { token: admin.token })).status).toBe(403);
    expect((await h.call('POST', `/v1/reports/${ids.report}/release`, { token: h.superToken })).status).toBe(409);
    expect((await h.call('POST', `/v1/reports/${ids.report}/approve`, { token: h.superToken })).status).toBe(200);
    expect((await h.call('GET', '/v1/me/reports', { token: clientToken })).body.items).toEqual([]);
    expect((await h.call('POST', `/v1/reports/${ids.report}/release`, { token: h.superToken })).status).toBe(200);
    const mine = await h.call('GET', `/v1/me/reports/${ids.report}`, { token: clientToken });
    expect(mine.status).toBe(200);
    // 3.7: business name, period, date generated, calculations, data status and observations.
    const c = mine.body.content;
    expect(c.business.business_name).toBe('Shawarma Spot');
    expect(c.period).toBe('2026-10');
    expect(c.generatedAt).toBeTruthy();
    expect(c.analysis.menuEngineering.items).toHaveLength(3);
    expect(c.dataStatus.sales).toBe('actual');
    expect(c.observations).toBe('Raise the burger price.');
    expect(JSON.stringify(c)).not.toContain('INTERNAL');
    const pdf = await h.call('GET', `/v1/me/reports/${ids.report}/pdf`, { token: clientToken });
    expect(pdf.status).toBe(200);
  });

  it('1.12: a later change never alters the released report; a revision is a new version', async () => {
    const p = (await h.call('GET', '/v1/me/recipes', { token: clientToken })).body.items.find((r: any) => r.id === ids['Chicken Burger']);
    const pricing = (await h.call('GET', `/v1/recipes/${p.id}/pricing`, { token: clientToken })).body;
    expect((await h.call('PUT', `/v1/recipes/${p.id}/pricing`, { token: clientToken, body: { rowVersion: pricing.row_version, currentPrice: '6500' } })).status).toBe(200);
    const released = (await h.call('GET', `/v1/me/reports/${ids.report}`, { token: clientToken })).body;
    expect(released.content.observations).toBe('Raise the burger price.');
    const rev = await h.call('POST', `/v1/reports/${ids.report}/revise`, { token: consultant.token });
    expect(rev.status).toBeLessThan(300);
    const list = (await h.call('GET', `${B()}/reports?limit=50`, { token: consultant.token })).body.items.filter((r: any) => r.title === 'Menu review, October 2026');
    expect(list.map((r: any) => r.version_no).sort()).toEqual([1, 2]);
    // The client still sees version 1 only.
    expect((await h.call('GET', '/v1/me/reports', { token: clientToken })).body.items.map((r: any) => r.version_no)).toEqual([1]);
  });

  it('1.6, 1.8: suspension stops changes but keeps every record; reactivation restores them', async () => {
    expect((await h.call('POST', `${B()}/suspend`, { token: admin.token })).status).toBe(200);
    const ing = (await h.call('GET', '/v1/me/ingredients', { token: clientToken })).body.items.find((i: any) => i.id === ids.flour);
    expect((await h.call('PATCH', `/v1/ingredients/${ids.flour}`, { token: clientToken, body: { rowVersion: ing.row_version, price: '80000' } })).status).toBe(403);
    expect((await h.call('GET', `${B()}/recipes`, { token: consultant.token })).body.items).toHaveLength(3);
    expect((await h.call('POST', `${B()}/reactivate`, { token: admin.token })).status).toBe(200);
    expect((await h.call('PATCH', `/v1/ingredients/${ids.flour}`, { token: clientToken, body: { rowVersion: ing.row_version, price: '80000' } })).status).toBe(200);
  });

  it('1.15: only the SuperAdmin archives and restores, and nothing is lost', async () => {
    expect((await h.call('POST', `${B()}/archive`, { token: admin.token })).status).toBe(403);
    expect((await h.call('POST', `${B()}/archive`, { token: h.superToken })).status).toBe(200);
    expect((await h.call('POST', `${B()}/restore`, { token: h.superToken })).status).toBe(200);
    expect((await h.call('GET', `${B()}/recipes`, { token: h.superToken })).body.items).toHaveLength(3);
    expect((await h.call('POST', `${B()}/reactivate`, { token: admin.token })).status).toBe(200);
  });

  it('1.18: the client exports their own information, without internal notes', async () => {
    const job = await h.call('POST', '/v1/me/export', { token: clientToken });
    expect(job.status).toBeLessThan(300);
    await h.deps.queue.drain();
    const done = await h.call('GET', `/v1/me/exports/${job.body.id}`, { token: clientToken });
    expect(done.body.url).toBeTruthy();
    const file = await h.app.inject({ method: 'GET', url: new URL(done.body.url).pathname + new URL(done.body.url).search });
    expect(file.statusCode).toBe(200);
    expect(file.body).toContain('Chicken Shawarma');
    expect(file.body).not.toContain('INTERNAL');
  });

  it('1.11: the trail holds the journey, and the client can neither read nor change it', async () => {
    const log: string[] = [];
    for (let offset = 0; ; offset += 200) {
      const page = (await h.call('GET', `/v1/audit?business_id=${bizId}&limit=200&offset=${offset}`, { token: h.superToken })).body.items;
      log.push(...page.map((e: any) => e.action));
      if (page.length < 200) break;
    }
    for (const a of ['business.create', 'business.assign', 'onboarding.link', 'submission.request_correction', 'submission.validate', 'licence.set', 'workspace.activate',
      'ingredient.create', 'ingredient.update', 'recipe.create', 'recipe.approve', 'overhead_rate.calculate', 'overhead_rate.approve', 'pricing.update', 'recalculate',
      'competitor.create', 'sales.create', 'sales.review', 'report.create', 'report.submit', 'report.approve', 'report.release', 'report.view', 'report.download',
      'workspace.suspend', 'workspace.reactivate', 'workspace.archive', 'workspace.restore', 'export.request', 'client.login']) {
      expect(log, a).toContain(a);
    }
    expect((await h.call('GET', '/v1/audit', { token: clientToken })).status).toBe(403);
  });
});
