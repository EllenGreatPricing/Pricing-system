/**
 * Regression tests for the December 2026 audit: the security defects, the data
 * defects, and the behaviour added to meet the master specification.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answers, refreshCookie, setup, teardown, PASSWORD, SUPER_EMAIL, type Harness } from './helpers';

let h: Harness;
let A: Awaited<ReturnType<Harness['activeBusiness']>>;
let beef: any;
let stew: any;

const csv = (rows: string[]) => ['period,product,qty_sold,revenue', ...rows].join('\n') + '\n';
const importSales = (id: string, body: string, mode = '') =>
  h.call('POST', `/v1/businesses/${id}/sales/import${mode}`, { token: h.superToken, headers: { 'content-type': 'text/csv' }, payload: body });

beforeAll(async () => {
  h = await setup();
  A = await h.activeBusiness('Audit Kitchen', null);
  const ing = await h.call('POST', `/v1/businesses/${A.id}/ingredients`, {
    token: h.superToken,
    body: { name: 'Beef', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '3000', usableQty: '800' },
  });
  expect(ing.status).toBe(201);
  beef = ing.body.ingredient;
  const rec = await h.call('POST', `/v1/businesses/${A.id}/recipes`, {
    token: h.superToken,
    body: {
      name: 'Stew', category: 'Mains', expectedOutput: '10', expectedSaleableOutput: '10',
      lines: [{ ingredientId: beef.id, qty: '8000', unit: 'g' }],
      // 100 containers for ₦15,000 is ₦150 each (spec 2.3.3); 10 used.
      directCosts: [{ kind: 'packaging', description: 'Container', qty: '10', purchaseQty: '100', purchasePrice: '15000' }],
    },
  });
  expect(rec.status).toBe(201);
  stew = rec.body.recipe;
});
afterAll(() => teardown(h));

describe('security defects', () => {
  it('S1: a client cannot fetch a staff export of their own business', async () => {
    const job = await h.call('POST', `/v1/businesses/${A.id}/export`, { token: h.superToken });
    await h.deps.queue.drain();
    expect((await h.call('GET', `/v1/exports/${job.body.id}`, { token: h.superToken })).body.url).toBeTruthy();
    expect((await h.call('GET', `/v1/me/exports/${job.body.id}`, { token: A.clientToken })).status).toBe(404);
    // Their own export still works.
    const mine = await h.call('POST', '/v1/me/export', { token: A.clientToken });
    await h.deps.queue.drain();
    expect((await h.call('GET', `/v1/me/exports/${mine.body.id}`, { token: A.clientToken })).body.url).toBeTruthy();
  });

  it('S2: wrong second-factor codes lock the account even when the password step is repeated', async () => {
    const staff = await h.createStaff('consultant', 'lockme@staff.test');
    expect(staff.token).toBeTruthy();
    let locked = false;
    let wrong = 0;
    for (let round = 0; round < 4 && !locked; round++) {
      const l = await h.call('POST', '/v1/auth/staff/login', { body: { email: 'lockme@staff.test', password: PASSWORD } });
      if (l.status === 423) { locked = true; break; }
      for (let i = 0; i < 2 && !locked; i++) {
        const r = await h.call('POST', '/v1/auth/staff/2fa', { body: { challengeToken: l.body.challengeToken, code: '000000' } });
        if (r.status === 423) locked = true;
        else wrong++;
      }
    }
    expect(locked).toBe(true);
    expect(wrong).toBeLessThanOrEqual(5);
  });

  it('S3: reusing a rotated refresh token signs out every session, and that survives the failed request', async () => {
    const login = await h.call('POST', '/v1/auth/client/login', { body: { email: A.email, password: PASSWORD } });
    const rotated = await h.call('POST', '/v1/auth/client/refresh', { headers: refreshCookie(login) });
    expect(rotated.status).toBe(200);
    expect((await h.call('POST', '/v1/auth/client/refresh', { headers: refreshCookie(login) })).status).toBe(401);
    expect((await h.call('POST', '/v1/auth/client/refresh', { headers: refreshCookie(rotated) })).status).toBe(401);
  });

  it('spec 1.4: a client account is signed in on at most three devices; the oldest is ended, not the whole account', async () => {
    const S = await h.activeBusiness('Shared Login Cafe', null);
    const login = () => h.call('POST', '/v1/auth/client/login', { body: { email: S.email, password: PASSWORD } });
    // activeBusiness signed in once already; three more sign-ins make four.
    const first = await login();
    const second = await login();
    const third = await login();
    const fourth = await login();
    // The two oldest sessions (activeBusiness's and `first`) are over; the device is told why.
    const evicted = await h.call('POST', '/v1/auth/client/refresh', { headers: refreshCookie(first) });
    expect(evicted.status).toBe(401);
    expect(evicted.body.message).toMatch(/another device/);
    // Ending them is not treated as token theft: the three newest sessions still work.
    for (const s of [second, third, fourth]) expect((await h.call('POST', '/v1/auth/client/refresh', { headers: refreshCookie(s) })).status).toBe(200);
    const log = (await h.call('GET', `/v1/audit?business_id=${S.id}&action=client.login`, { token: h.superToken })).body.items;
    expect(log.some((e: any) => e.after?.sessionsEnded >= 1)).toBe(true);
  });

  it('a session ends after the idle window', async () => {
    const login = await h.call('POST', '/v1/auth/client/login', { body: { email: A.email, password: PASSWORD } });
    await h.db.execAsOwner(`UPDATE refresh_tokens SET expires_at = now() - interval '1 minute' WHERE revoked_at IS NULL`);
    const r = await h.call('POST', '/v1/auth/client/refresh', { headers: refreshCookie(login) });
    expect(r.status).toBe(401);
    expect(r.body.message).toMatch(/inactivity/);
  });

  it('S4: permanent delete removes the tenant files as well as the rows', async () => {
    const B = await h.activeBusiness('Gone Bakery', null);
    const job = await h.call('POST', `/v1/businesses/${B.id}/export`, { token: h.superToken });
    await h.deps.queue.drain();
    expect((await h.call('GET', `/v1/exports/${job.body.id}`, { token: h.superToken })).body.status).toBe('done');
    const dir = path.join(h.config.STORAGE_DIR, 'businesses', B.id);
    expect(existsSync(dir)).toBe(true);
    await h.call('POST', `/v1/businesses/${B.id}/archive`, { token: h.superToken });
    expect((await h.call('DELETE', `/v1/businesses/${B.id}`, { token: h.superToken, body: { confirmBusinessName: 'Gone Bakery' } })).status).toBe(204);
    expect(existsSync(dir)).toBe(false);
  });

  it('recovery codes sign the SuperAdmin in once each, without the authenticator', async () => {
    const gen = await h.call('POST', '/v1/auth/staff/recovery-codes', { token: h.superToken });
    expect(gen.body.codes).toHaveLength(10);
    const code = gen.body.codes[0] as string;
    const l1 = await h.call('POST', '/v1/auth/staff/login', { body: { email: SUPER_EMAIL, password: PASSWORD } });
    const ok = await h.call('POST', '/v1/auth/staff/2fa', { body: { challengeToken: l1.body.challengeToken, recoveryCode: code.toLowerCase() } });
    expect(ok.status).toBe(200);
    expect(ok.body.usedRecoveryCode).toBe(true);
    expect(ok.body.recoveryCodesLeft).toBe(9);
    const l2 = await h.call('POST', '/v1/auth/staff/login', { body: { email: SUPER_EMAIL, password: PASSWORD } });
    expect((await h.call('POST', '/v1/auth/staff/2fa', { body: { challengeToken: l2.body.challengeToken, recoveryCode: code } })).status).toBe(401);
    // Clear the failure so later tests can sign in.
    await h.staffLogin(SUPER_EMAIL);
  });

  it('staff accounts can be reactivated, and a lost authenticator can be reset by the SuperAdmin', async () => {
    const s = await h.createStaff('admin', 'cycle@staff.test');
    await h.call('POST', `/v1/staff/${s.id}/deactivate`, { token: h.superToken });
    expect((await h.call('GET', '/v1/me', { token: s.token })).status).toBe(401);
    expect((await h.call('POST', `/v1/staff/${s.id}/reactivate`, { token: h.superToken })).body.status).toBe('active');
    const reset = await h.call('POST', `/v1/staff/${s.id}/reset-2fa`, { token: h.superToken });
    expect(reset.body.totp_enabled).toBe(false);
    const l = await h.call('POST', '/v1/auth/staff/login', { body: { email: 'cycle@staff.test', password: PASSWORD } });
    expect(l.body.twoFactor).toBe('enrol');
  });

  it('a client account can be disabled and enabled; records stay', async () => {
    const C = await h.activeBusiness('Toggle Cafe', null);
    expect((await h.call('POST', `/v1/businesses/${C.id}/client-account/disable`, { token: h.superToken })).body.status).toBe('disabled');
    expect((await h.call('GET', '/v1/me', { token: C.clientToken })).status).toBe(401);
    expect((await h.call('POST', '/v1/auth/client/login', { body: { email: C.email, password: PASSWORD } })).status).toBe(401);
    expect((await h.call('POST', `/v1/businesses/${C.id}/client-account/enable`, { token: h.superToken })).body.status).toBe('active');
    expect((await h.call('POST', '/v1/auth/client/login', { body: { email: C.email, password: PASSWORD } })).status).toBe(200);
  });

  // Since 22 Dec 2026 the list decides who follows a business (its notifications), not who can open it.
  it('an Admin left out of the list keeps access to the business', async () => {
    const admin = await h.createStaff('admin', 'revoke@staff.test');
    await h.call('PUT', `/v1/businesses/${A.id}/assignment`, { token: h.superToken, body: { consultantId: null, adminIds: [admin.id] } });
    expect((await h.call('GET', `/v1/businesses/${A.id}`, { token: admin.token })).status).toBe(200);
    await h.call('PUT', `/v1/businesses/${A.id}/assignment`, { token: h.superToken, body: { consultantId: null, adminIds: [] } });
    expect((await h.call('GET', `/v1/businesses/${A.id}`, { token: admin.token })).status).toBe(200);
  });
});

describe('rate limiting', () => {
  it('limits sign-in attempts per address', async () => {
    const r = await setup({ rateLimit: true, env: { RATE_LIMIT_AUTH_PER_MINUTE: '3' } });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) codes.push((await r.call('POST', '/v1/auth/client/login', { body: { email: 'nobody@client.test', password: 'x' } })).status);
      expect(codes.slice(0, 1)).toEqual([401]);
      expect(codes[4]).toBe(429);
    } finally {
      await teardown(r);
    }
  });
});

describe('validation and calculation defects', () => {
  it('C2: negative amounts and impossible yields are refused with a field message', async () => {
    const exp = await h.call('POST', `/v1/businesses/${A.id}/expenses`, { token: h.superToken, body: { description: 'neg', amount: '-500000', period: '2026-10', classification: 'overhead' } });
    expect(exp.status).toBe(400);
    expect(exp.body.fields.amount).toBe('Cannot be negative');
    const y = await h.call('POST', `/v1/businesses/${A.id}/ingredients`, { token: h.superToken, body: { name: 'Bad yield', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '3000', yieldPct: '150' } });
    expect(y.status).toBe(400);
    const usable = await h.call('POST', `/v1/businesses/${A.id}/ingredients`, { token: h.superToken, body: { name: 'Too usable', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '3000', usableQty: '1200' } });
    expect(usable.status).toBe(201);
    expect(usable.body.ingredient.usable_unit_cost).toBeNull();
    expect(usable.body.ingredient.calc_errors[0].code).toBe('USABLE_EXCEEDS_PURCHASED');
  });

  it('C5: usable quantity gives yield, loss, converted quantity and the costing method (spec 2.1.6, 2.1.9)', () => {
    expect(beef.costing_method).toBe('direct_usable');
    expect(beef.purchased_std_qty).toBe('1000.000000');
    expect(beef.yield_pct).toBe('80.000000');
    expect(beef.loss_pct).toBe('20.000000');
    expect(beef.usable_unit_cost).toBe('3.750000');
    expect(beef.cost_per_standard_unit).toBe('3.000000');
  });

  it('standard costing ignores yield; yield-adjusted costing applies it once', async () => {
    const base = { purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '3000', yieldPct: '80' };
    const std = await h.call('POST', `/v1/businesses/${A.id}/ingredients`, { token: h.superToken, body: { ...base, name: 'Std', costingMethod: 'standard' } });
    expect(std.body.ingredient.usable_unit_cost).toBe('3.000000');
    const adj = await h.call('POST', `/v1/businesses/${A.id}/ingredients`, { token: h.superToken, body: { ...base, name: 'Adj' } });
    expect(adj.body.ingredient.costing_method).toBe('yield_adjusted');
    expect(adj.body.ingredient.usable_unit_cost).toBe('3.750000');
    expect(adj.body.ingredient.loss_pct).toBe('20.000000');
  });

  it('packaging cost per unit comes from what was bought (spec 2.3.3)', () => {
    const pack = stew.directCosts.find((d: any) => d.kind === 'packaging');
    expect(pack.unit_cost).toBe('150.0000');
    expect(stew.packaging_cost).toBe('1500.0000');
    // (8,000 g × 3.75 + 1,500) ÷ 10
    expect(stew.direct_cost_per_unit).toBe('3150.0000');
  });

  it('a recipe with no ingredients has no cost, not a cost of zero', async () => {
    const r = await h.call('POST', `/v1/businesses/${A.id}/recipes`, { token: h.superToken, body: { name: 'Empty', expectedOutput: '1', expectedSaleableOutput: '1', lines: [] } });
    expect(r.body.recipe.direct_cost_per_unit).toBeNull();
    expect(r.body.recipe.calc_errors[0].code).toBe('NO_INGREDIENTS');
  });

  it('expenses recur at their monthly equivalent, and the projected method takes its own inputs', async () => {
    const post = (body: object) => h.call('POST', `/v1/businesses/${A.id}/expenses`, { token: h.superToken, body });
    expect((await post({ description: 'Rent', amount: '1200000', period: '2026-08', frequency: 'annual', classification: 'overhead', costBehaviour: 'fixed' })).body.monthly_amount).toBe('100000.0000');
    expect((await post({ description: 'Power', amount: '100000', period: '2026-09', classification: 'overhead' })).status).toBe(201);
    for (const p of ['2026-08', '2026-09']) await h.call('PUT', `/v1/businesses/${A.id}/revenue/${p}`, { token: h.superToken, body: { revenue: '750000' } });
    const hist = await h.call('POST', `/v1/businesses/${A.id}/overhead-rate/calculate`, { token: h.superToken, body: { fromPeriod: '2026-08', toPeriod: '2026-09', assumptions: 'Rent paid yearly' } });
    // Rent counts in both months (100,000 each) and power once: 300,000 ÷ 1,500,000.
    expect(hist.body.overheadRate.total_overhead).toBe('300000.0000');
    expect(hist.body.overheadRate.rate).toBe('0.200000');
    expect(hist.body.overheadRate.assumptions).toBe('Rent paid yearly');
    const proj = await h.call('POST', `/v1/businesses/${A.id}/overhead-rate/calculate`, { token: h.superToken, body: { method: 'projected', projectedOverhead: '800000', projectedRevenue: '4000000' } });
    expect(proj.body.overheadRate.method).toBe('projected');
    expect(proj.body.overheadRate.rate).toBe('0.200000');
    expect((await h.call('POST', `/v1/businesses/${A.id}/overhead-rate/approve`, { token: h.superToken, body: { overheadRateId: hist.body.overheadRate.id } })).status).toBe(200);
  });

  it('pricing carries every cost percentage and the margin status (spec 2.8.6, 2.8.7)', async () => {
    const p = await h.call('PUT', `/v1/recipes/${stew.id}/pricing`, { token: h.superToken, body: { targetMargin: '0.2', currentPrice: '4500', evaluatedPriceType: 'suggested' } });
    expect(p.status).toBe(200);
    const pr = p.body.pricing;
    expect(pr.suggested_price).toBe('5250.0000'); // 3,150 ÷ 0.60
    expect(pr.direct_cost_pct).toBe('60.0000');
    expect(pr.overhead_pct).toBe('20.0000');
    expect(pr.total_cost_pct).toBe('80.0000');
    expect(Number(pr.packaging_cost_pct)).toBeCloseTo(2.8571, 3);
    expect(pr.margin_status).toBe('target_achieved');
    const cur = await h.call('PUT', `/v1/recipes/${stew.id}/pricing`, { token: h.superToken, body: { rowVersion: pr.row_version, evaluatedPriceType: 'current' } });
    expect(cur.body.pricing.margin_status).toBe('below_target');
    expect((await h.call('PUT', `/v1/recipes/${stew.id}/pricing`, { token: h.superToken, body: { rowVersion: cur.body.pricing.row_version, currentPrice: '-5' } })).status).toBe(400);
  });

  it('competitor prices are compared with ours as below, at or above (spec 2.7.4)', async () => {
    const add = (competitor: string, price: string) =>
      h.call('POST', `/v1/recipes/${stew.id}/competitors`, { token: h.superToken, body: { product: 'Stew', competitor, price, location: 'Ikeja', notes: 'Menu board' } });
    expect((await add('Rival A', '5000')).body.location).toBe('Ikeja');
    await add('Rival B', '6000');
    const c = await h.call('GET', `/v1/recipes/${stew.id}/competitors`, { token: h.superToken });
    expect(c.body.stats).toMatchObject({ count: 2, average: '5500.00', low: '5000.00', high: '6000.00' });
    const current = c.body.comparison.find((x: any) => x.kind === 'current');
    expect(current).toMatchObject({ difference: '-1000.00', differencePct: '-18.18', position: 'below' });
    expect(c.body.comparison.find((x: any) => x.kind === 'proposed').position).toBeNull();
  });

  it('an approved costing is flagged when an ingredient price moves it (spec 2.9.5)', async () => {
    expect((await h.call('POST', `/v1/recipes/${stew.id}/approve`, { token: h.superToken })).status).toBe(200);
    const fresh = (await h.call('GET', `/v1/businesses/${A.id}/ingredients`, { token: h.superToken })).body.items.find((i: any) => i.id === beef.id);
    await h.call('PATCH', `/v1/ingredients/${beef.id}`, { token: h.superToken, body: { rowVersion: fresh.row_version, price: '3200' } });
    const r = await h.call('GET', `/v1/recipes/${stew.id}`, { token: h.superToken });
    expect(r.body.status).toBe('approved');
    expect(r.body.changed_since_approval).toBe(true);
    const again = await h.call('POST', `/v1/recipes/${stew.id}/approve`, { token: h.superToken });
    expect(again.body.version.version_no).toBe(2);
    expect((await h.call('GET', `/v1/recipes/${stew.id}/versions`, { token: h.superToken })).body.items).toHaveLength(2);
  });

  it('a recipe can be duplicated with its lines and direct costs', async () => {
    const d = await h.call('POST', `/v1/recipes/${stew.id}/duplicate`, { token: h.superToken, body: { name: 'Stew (large)' } });
    expect(d.status).toBe(201);
    expect(d.body.recipe.lines).toHaveLength(1);
    expect(d.body.recipe.directCosts).toHaveLength(1);
    expect(d.body.recipe.status).toBe('draft');
  });
});

describe('sales and analysis (phase 3)', () => {
  it('C3: importing the same month twice is refused, and can be replaced without double counting', async () => {
    const file = csv(['2026-10,Stew,100,500000', '2026-10,Mystery dish,5,10000']);
    expect((await importSales(A.id, file)).status).toBe(201);
    const again = await importSales(A.id, file);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('DUPLICATE_SALES');
    expect((await importSales(A.id, file, '?onDuplicate=skip')).body).toMatchObject({ imported: 0, skipped: 2 });
    const replaced = await importSales(A.id, csv(['2026-10,Stew,120,600000']), '?onDuplicate=replace');
    expect(replaced.body).toMatchObject({ imported: 1, replaced: 1 });
    const perf = await h.call('GET', `/v1/businesses/${A.id}/analysis/sales-performance?period=2026-10`, { token: h.superToken });
    // The unmatched line is still money taken: it counts in the totals on its own line (fix list L15).
    expect(perf.body.totalQty).toBe('125');
    expect(perf.body).toMatchObject({ totalRevenue: '610000.00', matchedRevenue: '600000.00' });
    expect(perf.body.items[0]).toMatchObject({ name: 'Stew', averagePrice: '5000.00', revenueSharePct: '98.36' });
    expect(perf.body.unmatched).toEqual({ lines: 1, qtySold: '5', revenue: '10000.00', revenueSharePct: '1.64' });
    expect(perf.body.unmatchedSalesLines).toBe(1);
  });

  it('a sales line can be corrected and removed, keeping the earlier figures in the audit trail', async () => {
    const list = await h.call('GET', `/v1/businesses/${A.id}/sales?period=2026-10`, { token: h.superToken });
    const line = list.body.items.find((s: any) => s.product_name === 'Stew');
    const stray = list.body.items.find((s: any) => s.product_name === 'Mystery dish');
    const fixed = await h.call('PATCH', `/v1/sales/${line.id}`, { token: h.superToken, body: { rowVersion: line.row_version, qtySold: '110', revenue: '550000', reviewed: true } });
    expect(fixed.body.qty_sold).toBe('110.000000');
    expect((await h.call('POST', `/v1/sales/${stray.id}/void`, { token: h.superToken })).status).toBe(200);
    expect((await h.call('GET', `/v1/businesses/${A.id}/sales?period=2026-10`, { token: h.superToken })).body.items).toHaveLength(1);
    const log = await h.call('GET', `/v1/audit?business_id=${A.id}&entity=sales_summaries`, { token: h.superToken });
    expect(log.body.items.some((e: any) => e.action === 'sales.review' && e.before.qty_sold === '120.000000')).toBe(true);
  });

  it('break-even works for a selected product and accepts what-if assumptions (spec 3.4)', async () => {
    const url = `/v1/businesses/${A.id}/analysis/break-even?period=2026-10&productId=${stew.id}`;
    const be = await h.call('GET', url, { token: h.superToken });
    // Fixed: rent at 100,000 a month. Price 5,000 realised; cost (8,000 × 4.00 + 1,500) ÷ 10 = 3,350.
    expect(be.body).toMatchObject({ scope: 'product', fixedCosts: '100000.00', price: '5000.00', variableCost: '3350.00', contributionPerUnit: '1650.00', breakEvenQuantity: '61', qtySold: '110' });
    expect(be.body.sources).toMatchObject({ price: 'realised', variableCost: 'approved_costing', fixedCosts: 'expenses' });
    const whatIf = await h.call('GET', `${url}&price=6000&fixedCosts=200000`, { token: h.superToken });
    expect(whatIf.body.breakEvenQuantity).toBe('76');
    expect(whatIf.body.sources.price).toBe('assumption');
    const loss = await h.call('GET', `${url}&price=3000`, { token: h.superToken });
    expect(loss.body.breakEvenQuantity).toBeNull();
    expect(loss.body.warnings).toContain('NON_POSITIVE_CONTRIBUTION');
  });

  it('menu engineering keeps a consultant observation; the dashboard has its six sections', async () => {
    const put = await h.call('PUT', `/v1/businesses/${A.id}/analysis/menu-engineering/observations/${stew.id}`, { token: h.superToken, body: { period: '2026-10', observation: 'Protect the portion size.' } });
    expect(put.status).toBe(200);
    const me = await h.call('GET', `/v1/businesses/${A.id}/analysis/menu-engineering?period=2026-10`, { token: h.superToken });
    // One product cannot be compared with anything (fix list F6).
    expect(me.body).toMatchObject({ available: false, items: [] });
    expect((await importSales(A.id, csv(['2026-10,Stew (large),10,20000']))).status).toBe(201);
    const added = (await h.call('GET', `/v1/businesses/${A.id}/sales?period=2026-10`, { token: h.superToken })).body.items.find((s: any) => s.product_name === 'Stew (large)');
    await h.call('PATCH', `/v1/sales/${added.id}`, { token: h.superToken, body: { rowVersion: added.row_version, reviewed: true } });
    const two = await h.call('GET', `/v1/businesses/${A.id}/analysis/menu-engineering?period=2026-10`, { token: h.superToken });
    expect(two.body.items.find((i: any) => i.name === 'Stew')).toMatchObject({ class: 'star', observation: 'Protect the portion size.' });
    const d = await h.call('GET', `/v1/businesses/${A.id}/analysis/dashboard?period=2026-10&category=Mains`, { token: h.superToken });
    expect(Object.keys(d.body)).toEqual(expect.arrayContaining(['overview', 'costingPricing', 'sales', 'profitability', 'breakEven', 'menuEngineering']));
    expect(d.body.sales.bestSeller.name).toBe('Stew');
    expect(d.body.costingPricing.belowRecommended[0].name).toBe('Stew');
    expect(d.body.menuEngineering.counts.star).toBe(1);
    const empty = await h.call('GET', `/v1/businesses/${A.id}/analysis/dashboard?period=2025-01`, { token: h.superToken });
    expect(empty.body.sales).toMatchObject({ available: false });
  });
});

describe('reports', () => {
  it('C4: a report cannot be submitted while a figure in it is uncalculated', async () => {
    const B = await h.activeBusiness('Half Costed', null);
    const ing = await h.call('POST', `/v1/businesses/${B.id}/ingredients`, { token: h.superToken, body: { name: 'Rice', purchaseUnit: 'kg', qtyPerPack: '50', standardUnit: 'g', price: '60000' } });
    const rec = await h.call('POST', `/v1/businesses/${B.id}/recipes`, { token: h.superToken, body: { name: 'Jollof', expectedOutput: '10', expectedSaleableOutput: '10', lines: [{ ingredientId: ing.body.ingredient.id, qty: '2', unit: 'kg' }] } });
    await h.call('PUT', `/v1/recipes/${rec.body.recipe.id}/pricing`, { token: h.superToken, body: { targetMargin: '0.2' } }); // no approved overhead rate
    const rep = await h.call('POST', '/v1/reports', { token: h.superToken, body: { businessId: B.id, type: 'costing', title: 'Costing' } });
    const sub = await h.call('POST', `/v1/reports/${rep.body.id}/submit`, { token: h.superToken });
    expect(sub.status).toBe(409);
    expect(sub.body.code).toBe('REPORT_NOT_READY');
    expect(sub.body.fields.blockers).toMatch(/Jollof: the price is not calculated/);
  });

  it('a phase 3 report carries its analysis, and a revision is a new version beside the old one', async () => {
    expect((await h.call('POST', '/v1/reports', { token: h.superToken, body: { businessId: A.id, type: 'menu_engineering', title: 'Menu review' } })).status).toBe(400);
    const rep = await h.call('POST', '/v1/reports', { token: h.superToken, body: { businessId: A.id, type: 'menu_engineering', title: 'Menu review', period: '2026-10', observations: 'Keep Stew on the board.' } });
    expect(rep.status).toBe(201);
    const sub = await h.call('POST', `/v1/reports/${rep.body.id}/submit`, { token: h.superToken });
    expect(sub.status).toBe(200);
    expect(sub.body.content.analysis.menuEngineering.items.find((i: any) => i.name === 'Stew').class).toBe('star');
    expect(sub.body.content.observations).toBe('Keep Stew on the board.');
    await h.call('POST', `/v1/reports/${rep.body.id}/approve`, { token: h.superToken });
    expect((await h.call('POST', `/v1/reports/${rep.body.id}/release`, { token: h.superToken })).status).toBe(200);

    const v2 = await h.call('POST', `/v1/reports/${rep.body.id}/revise`, { token: h.superToken });
    expect(v2.status).toBe(201);
    expect(v2.body).toMatchObject({ version_no: 2, status: 'draft', series_id: rep.body.id, supersedes_id: rep.body.id });
    expect((await h.call('POST', `/v1/reports/${rep.body.id}/revise`, { token: h.superToken })).status).toBe(409);
    await h.call('PATCH', `/v1/reports/${v2.body.id}`, { token: h.superToken, body: { observations: 'Second look.' } });
    for (const step of ['submit', 'approve', 'release']) expect((await h.call('POST', `/v1/reports/${v2.body.id}/${step}`, { token: h.superToken })).status).toBe(200);

    const versions = await h.call('GET', `/v1/reports/${v2.body.id}/versions`, { token: h.superToken });
    expect(versions.body.items.map((v: any) => [v.version_no, v.status])).toEqual([[1, 'released'], [2, 'released']]);
    const mine = await h.call('GET', '/v1/me/reports', { token: A.clientToken });
    const series = mine.body.items.filter((r: any) => r.series_id === rep.body.id);
    expect(series.map((r: any) => [r.version_no, r.latest]).sort()).toEqual([[1, false], [2, true]]);
    // The first version still reads exactly as released.
    const old = await h.call('GET', `/v1/me/reports/${rep.body.id}`, { token: A.clientToken });
    expect(old.body.content.observations).toBe('Keep Stew on the board.');
    const log = await h.call('GET', `/v1/audit?business_id=${A.id}&entity=reports`, { token: h.superToken });
    expect(log.body.items.some((e: any) => e.action === 'report.view' && e.actor_type === 'client')).toBe(true);
  });
});

describe('PDF reports (spec 3.7)', () => {
  const pdf = (path: string, token: string) => h.call('GET', path, { token });
  const isPdf = (r: any) => r.status === 200 && r.raw.headers['content-type'] === 'application/pdf' && r.raw.rawPayload.subarray(0, 5).toString() === '%PDF-';
  const pages = (r: any) => Number(/\/Type \/Pages[\s\S]*?\/Count (\d+)/.exec(r.raw.rawPayload.toString('latin1'))?.[1] ?? 0);

  it('every report type renders to a PDF from its frozen content, marked as not released until it is', async () => {
    // An earlier test leaves an uncosted recipe, which rightly blocks a costing report: retire it.
    const empty = (await h.call('GET', `/v1/businesses/${A.id}/recipes`, { token: h.superToken })).body.items.find((r: any) => r.name === 'Empty');
    if (empty) expect((await h.call('POST', `/v1/recipes/${empty.id}/retire`, { token: h.superToken })).status).toBe(200);
    const types = ['costing', 'pricing', 'profitability', 'summary', 'sales_performance', 'product_profitability', 'break_even', 'menu_engineering', 'dashboard'];
    for (const type of types) {
      const rep = await h.call('POST', '/v1/reports', { token: h.superToken, body: { businessId: A.id, type, title: `PDF ${type}`, period: '2026-10', observations: 'Raise the stew price by ₦200.' } });
      expect(rep.status, type).toBe(201);
      // A draft has nothing frozen yet.
      expect((await pdf(`/v1/reports/${rep.body.id}/pdf`, h.superToken)).status, type).toBe(409);
      const sub = await h.call('POST', `/v1/reports/${rep.body.id}/submit`, { token: h.superToken });
      expect(sub.status, `${type} ${JSON.stringify(sub.body)}`).toBe(200);
      const res = await pdf(`/v1/reports/${rep.body.id}/pdf`, h.superToken);
      expect(isPdf(res), type).toBe(true);
      expect(pages(res), type).toBeGreaterThan(0);
      expect(res.raw.headers['content-disposition']).toContain(`PDF ${type} v1.pdf`);
    }
  });

  it('the document carries the frozen figures, the currency and a draft marking', async () => {
    const { reportDocument } = await import('../src/services/report-pdf');
    const rep = (await h.call('GET', `/v1/businesses/${A.id}/reports?limit=50`, { token: h.superToken })).body.items.find((r: any) => r.title === 'PDF product_profitability');
    const full = (await h.call('GET', `/v1/reports/${rep.id}`, { token: h.superToken })).body;
    const doc = JSON.stringify(reportDocument(full, { timeZone: 'Africa/Lagos', audience: 'staff' }));
    expect(doc).toContain('Stew');
    expect(doc).toContain('₦');
    expect(doc).toContain('NOT RELEASED');
    expect(doc).toContain('Raise the stew price by ₦200.');
    expect(doc).toContain('Product profitability');
    const stew = full.content.analysis.contribution.items.find((i: any) => i.name === 'Stew');
    expect(doc).toContain(`₦${Number(stew.totalContribution).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  });

  it('costing reports carry the spec 2.10.2 contents, and each type shows its own sections', async () => {
    const { reportDocument } = await import('../src/services/report-pdf');
    const list = (await h.call('GET', `/v1/businesses/${A.id}/reports?limit=50`, { token: h.superToken })).body.items;
    const docOf = async (type: string, edit?: (c: any) => void) => {
      const full = (await h.call('GET', `/v1/reports/${list.find((r: any) => r.title === `PDF ${type}`).id}`, { token: h.superToken })).body;
      edit?.(full.content);
      return { content: full.content, doc: JSON.stringify(reportDocument(full, { timeZone: 'Africa/Lagos', audience: 'staff' })) };
    };

    const summary = await docOf('summary');
    const c = summary.content;
    expect(c.layout).toBe(2);
    // Overhead: the period's months, the operating expenses behind them and the assumptions.
    expect(c.overhead.assessment_period).toBe('2026-08..2026-09');
    expect(c.overhead.months.map((m: any) => m.period)).toEqual(['2026-08', '2026-09']);
    expect(c.overhead.expenses.length).toBeGreaterThan(0);
    expect(c.overhead.expenses[0]).toHaveProperty('total');
    // Competitors: every record, and each of the client's prices against the average (spec 2.7.4).
    const stewRow = c.recipes.find((r: any) => r.name === 'Stew');
    expect(stewRow.competitors.records.length).toBeGreaterThan(0);
    expect(stewRow.competitors.comparison.map((x: any) => x.kind)).toEqual(['current', 'suggested', 'proposed']);
    const suggested = stewRow.competitors.comparison.find((x: any) => x.kind === 'suggested');
    expect(suggested.position).toMatch(/below|at|above/);
    for (const heading of ['Ingredient costing', 'Usable unit cost', 'Operating expense', 'Rent paid yearly', 'Competitor benchmarking', 'Against the average', 'Target profit margin', 'Food cost']) {
      expect(summary.doc, heading).toContain(heading);
    }

    const costing = (await docOf('costing')).doc;
    expect(costing).toContain('Ingredient costing');
    expect(costing).toContain('Operating expense');
    expect(costing).toContain('Direct cost per saleable unit');
    expect(costing).not.toContain('Competitor benchmarking');
    expect(costing).not.toContain('Suggested price');

    const pricing = (await docOf('pricing')).doc;
    expect(pricing).toContain('Suggested price');
    expect(pricing).toContain('Competitor benchmarking');
    expect(pricing).toContain('Overhead recovery rate');
    expect(pricing).not.toContain('Ingredient costing');

    const profitability = (await docOf('profitability')).doc;
    expect(profitability).toContain('Food cost');
    expect(profitability).toContain('Competitor benchmarking');
    expect(profitability).not.toContain('Ingredient costing');
    expect(profitability).not.toContain('Operating expense');

    // A report frozen before layout 2 still shows everything, as it did when released.
    const legacy = (await docOf('costing', (content) => { delete content.layout; })).doc;
    expect(legacy).toContain('Suggested price');
    expect(legacy).toContain('Competitor benchmarking');
  });

  it('a client downloads only released reports, from the approved snapshot, and each download is logged', async () => {
    const rep = (await h.call('GET', `/v1/businesses/${A.id}/reports?limit=50`, { token: h.superToken })).body.items.find((r: any) => r.title === 'PDF menu_engineering');
    expect((await pdf(`/v1/me/reports/${rep.id}/pdf`, A.clientToken)).status).toBe(404);
    for (const step of ['approve', 'release']) expect((await h.call('POST', `/v1/reports/${rep.id}/${step}`, { token: h.superToken })).status).toBe(200);
    const res = await pdf(`/v1/me/reports/${rep.id}/pdf`, A.clientToken);
    expect(isPdf(res)).toBe(true);
    // Another business's client cannot reach it.
    const other = await h.activeBusiness('Elsewhere Grill', null);
    expect((await pdf(`/v1/me/reports/${rep.id}/pdf`, other.clientToken)).status).toBe(404);
    const log = (await h.call('GET', `/v1/audit?business_id=${A.id}&entity=reports&action=report.download`, { token: h.superToken })).body.items;
    expect(log.some((e: any) => e.actor_type === 'client' && e.entity_id === rep.id && e.after.format === 'pdf')).toBe(true);
    expect(log.some((e: any) => e.actor_type === 'staff' && e.after.format === 'pdf')).toBe(true);
  });

  it('a long report is built off the request thread, and a failed build is an error, not a crash', async () => {
    const { renderPdfInWorker } = await import('../src/services/pdf-pool');
    const rec = (i: number) => ({
      id: String(i), name: `Dish ${i}`, expected_output: '10', expected_saleable_output: '10', costing_status: 'approved', evaluated_price: '2500', evaluated_price_type: 'rounded',
      direct_cost_per_unit: '1330', overhead_amount: '300', profit: '870', total_cost: '1630', actual_margin_pct: '34.8', profitability_status: 'profit',
      lines: Array.from({ length: 15 }, (_, j) => ({ ingredient: `Ingredient ${j}`, qty: '250', unit: 'g', line_cost: '800' })),
    });
    const big = { id: 'x', title: 'Big', type: 'summary', version_no: 1, status: 'released', content: { layout: 2, reportType: 'summary', business: { business_name: 'B', currency: 'NGN' }, recipes: Array.from({ length: 60 }, (_, i) => rec(i)) } };
    // While the worker builds it, this thread keeps answering: timers fire on time.
    let worst = 0;
    let last = performance.now();
    const tick = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; }, 10);
    const buf = await renderPdfInWorker(big, { timeZone: 'Africa/Lagos', audience: 'staff' });
    clearInterval(tick);
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(worst).toBeLessThan(400);
    // Content the renderer cannot read rejects the request, and the next one still works.
    await expect(renderPdfInWorker({ ...big, content: { recipes: 'not a list' } }, { timeZone: 'Africa/Lagos', audience: 'staff' })).rejects.toThrow(/PDF could not be built/);
    expect((await renderPdfInWorker({ ...big, content: { recipes: [] } }, { timeZone: 'Africa/Lagos', audience: 'staff' })).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('amounts keep exact decimals and a currency the font cannot draw falls back to its code', async () => {
    const { formatter, currencySymbol } = await import('../src/lib/format');
    const f = formatter('NGN', 'Africa/Lagos');
    expect(f.money('1234567.005')).toBe('₦1,234,567.01');
    expect(f.money('-50')).toBe('−₦50.00');
    expect(f.pct('12.345')).toBe('12.3%');
    expect(f.rateAsPct('0.2')).toBe('20%');
    expect(f.monthLabel('2026-10')).toBe('October 2026');
    expect(f.date('2026-12-31')).toBe('31 December 2026');
    expect(currencySymbol('GHS')).toBe('GHS ');
    expect(currencySymbol('USD')).toBe('$');
    expect(currencySymbol('KES')).toBe('KES ');
  });
});

describe('engagement and licence', () => {
  it('uses the twelve statuses of spec 1.8 and only moves forward on its own', async () => {
    const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'New', businessName: 'Status Grill', contactEmail: 'status@client.test' } });
    expect(b.body.engagement_status).toBe('new_client');
    await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
    const get = async () => (await h.call('GET', `/v1/businesses/${b.body.id}`, { token: h.superToken })).body;
    expect((await get()).engagement_status).toBe('onboarding_initiated');
    const cur = await get();
    expect((await h.call('PATCH', `/v1/businesses/${b.body.id}`, { token: h.superToken, body: { rowVersion: cur.row_version, engagementStatus: 'enquiry' } })).status).toBe(400);
    // Completed is set by hand only once the work has reached handover (fix list L2).
    expect((await h.call('PATCH', `/v1/businesses/${b.body.id}`, { token: h.superToken, body: { rowVersion: cur.row_version, engagementStatus: 'completed' } })).status).toBe(409);
    expect((await h.call('GET', `/v1/businesses/${A.id}`, { token: h.superToken })).body.engagement_status).toBe('client_workspace_activated');
  });

  it('C8: a licence past its end date reads as expired without being edited', async () => {
    const L = await h.activeBusiness('Lapsed Diner', null);
    await h.call('PUT', `/v1/businesses/${L.id}/licence`, { token: h.superToken, body: { startsOn: '2025-01-01', expiresOn: '2025-12-31', status: 'active' } });
    expect((await h.call('GET', `/v1/businesses/${L.id}`, { token: h.superToken })).body.licence_status).toBe('expired');
    const list = await h.call('GET', '/v1/businesses?search=Lapsed', { token: h.superToken });
    expect(list.body.items[0].licence_status).toBe('expired');
    const me = await h.call('GET', '/v1/me', { token: L.clientToken });
    expect(me.body.business.licence_status).toBe('expired');
    expect(me.body.canEdit).toBe(false);
  });
});

describe('onboarding import', () => {
  it('carries validated answers into the workspace once, and lists what it could not read', async () => {
    const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Imp', businessName: 'Import Kitchen', contactEmail: 'import@client.test' } });
    const id = b.body.id as string;
    const link = await h.call('POST', `/v1/businesses/${id}/onboarding-link`, { token: h.superToken });
    const tok = { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! };
    const put = (section: string, payload: object) => h.call('PUT', `/v1/onboarding/submissions/${section}`, { headers: tok, body: { payload, submit: true } });
    await put('business_profile', answers('business_profile'));
    await put('ingredients', { ingredients: [{ name: 'Rice', category: 'Grains and Cereals', purchaseQty: '50', purchaseUnit: 'Kilogram (kg)', price: '75000', supplier: 'Mile 12' }, { name: 'Pepper', category: 'Vegetables', purchaseQty: '1', purchaseUnit: 'Other', purchaseUnitOther: 'Basket', price: '9000' }] });
    await put('ingredient_yield', { yields: [] });
    await put('packaging', { items: [] });
    await put('recipes', { recipes: [{ name: 'Jollof rice', category: 'Rice Dishes', ingredients: [{ ingredient: 'Rice', qty: '2', unit: 'Kilogram (kg)' }], batchQty: 'one pot', outputQty: '10', outputUnit: 'Portion', saleableQty: '10', portionSize: '1 plate', sellingPrice: '2500', priceFor: 'One portion' }] });
    await put('direct_costs', { none: 'yes', costs: [] });
    await put('operating_costs', { expenses: [{ description: 'Rent', category: 'Rent', amount: '200000', frequency: 'Monthly', period: '2026-09' }] });
    await put('sales_history', { productSales: [{ product: 'Jollof rice', period: '2026-10', qtySold: '300', revenue: '750000' }, { product: 'Fried rice', productId: 'unlisted', period: '2026-10', qtySold: '120', revenue: '240000' }] });
    await put('projected_figures', { figures: [] });
    // Phase 2A: submitted information is in the modules before anyone validates or asks for it.
    expect((await h.call('GET', `/v1/businesses/${id}/ingredients`, { token: h.superToken })).body.items.map((i: any) => i.name)).toEqual(['Rice']);
    for (const s of (await h.call('GET', `/v1/businesses/${id}/submissions`, { token: h.superToken })).body.submissions) {
      await h.call('POST', `/v1/submissions/${s.id}/validate`, { token: h.superToken });
    }
    const imp = await h.call('POST', `/v1/businesses/${id}/onboarding-import`, { token: h.superToken });
    expect(imp.status).toBe(200);
    expect(imp.body.created).toEqual({ profile: 1, ingredients: 1, yields: 0, yieldFlags: 0, packaging: 0, products: 1, recipeLines: 1, packagingLines: 0, directCosts: 0, expenses: 1, projectedExpenses: 0, revenueMonths: 0, salesLines: 2, salesUnmatched: 1, projections: 0 });
    expect(imp.body.skipped.map((s: any) => s.item).sort()).toEqual(['Fried rice (October 2026)', 'Pepper']);
    // Product sales carry over into Sales, matched to the imported product (audit, 21 Dec 2026).
    const sales = (await h.call('GET', `/v1/businesses/${id}/sales?period=2026-10`, { token: h.superToken })).body.items;
    expect(sales).toHaveLength(2);
    expect(sales.find((s: any) => s.product_name === 'Jollof rice')).toMatchObject({ qty_sold: '300.000000', revenue: '750000.0000', matched: true });
    expect(sales.find((s: any) => s.product_name === 'Fried rice')).toMatchObject({ matched: false });
    const rice = (await h.call('GET', `/v1/businesses/${id}/ingredients`, { token: h.superToken })).body.items[0];
    expect(rice).toMatchObject({ name: 'Rice', cost_per_standard_unit: '1.500000', supplier: 'Mile 12' }); // spec 2.2.4: 75,000 ÷ 50,000 g
    const recipes = (await h.call('GET', `/v1/businesses/${id}/recipes`, { token: h.superToken })).body.items;
    expect(recipes[0].pricing.current_price).toBe('2500.0000');
    // Asked for again, it changes nothing: every entry is tied to the one record made from it.
    const again = await h.call('POST', `/v1/businesses/${id}/onboarding-import`, { token: h.superToken });
    expect(again.body).toMatchObject({ created: imp.body.created, changes: { added: [], updated: [], removed: [] } });
    expect((await h.call('GET', `/v1/businesses/${id}/ingredients`, { token: h.superToken })).body.items).toHaveLength(1);
  });
});
