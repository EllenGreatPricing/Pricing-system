/**
 * End-to-end costing → pricing → report flow through the API, using the
 * blueprint's worked examples (M4/M5): ₦2.60 per ml, ₦3.75 per usable gram,
 * 300 g × ₦3.75 = ₦1,125, ₦5,000 ÷ 0.60 = ₦8,333.33, ₦1,666.67 overhead.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ENGINE_VERSION } from '@egf/engine';
import { setup, teardown, type Harness } from './helpers';

let h: Harness;
let consultant: { id: string; token: string };
let biz: Awaited<ReturnType<Harness['activeBusiness']>>;
let oil: any;
let meat: any;
let recipe: any;
let reportId: string;

beforeAll(async () => {
  h = await setup();
  consultant = await h.createStaff('consultant', 'c@staff.test', { canApproveReports: true });
  biz = await h.activeBusiness('Gamma Grill', consultant.id);
});
afterAll(() => teardown(h));

const B = () => `/v1/businesses/${biz.id}`;

describe('ingredients (spec 2.1)', () => {
  it('₦52,000 for 20 L costs ₦2.60 per ml', async () => {
    const r = await h.call('POST', `${B()}/ingredients`, {
      token: consultant.token,
      body: { name: 'Groundnut oil', purchaseUnit: 'l', packCount: '1', qtyPerPack: '20', standardUnit: 'ml', price: '52000' },
    });
    expect(r.status).toBe(201);
    oil = r.body.ingredient;
    expect(oil.cost_per_standard_unit).toBe('2.600000');
    expect(oil.usable_unit_cost).toBe('2.600000');
  });

  it('₦3,000 with 800 g usable of 1,000 g costs ₦3.75 per usable gram', async () => {
    const r = await h.call('POST', `${B()}/ingredients`, {
      token: consultant.token,
      body: { name: 'Beef', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '3000', usableQty: '800', yieldMethod: 'measured' },
    });
    meat = r.body.ingredient;
    expect(meat.cost_per_standard_unit).toBe('3.000000');
    expect(meat.usable_unit_cost).toBe('3.750000');
  });

  it('refuses to mix weight and volume without a density', async () => {
    const r = await h.call('POST', `${B()}/ingredients`, {
      token: consultant.token,
      body: { name: 'Honey', purchaseUnit: 'l', qtyPerPack: '1', standardUnit: 'g', price: '5000' },
    });
    expect(r.status).toBe(201);
    expect(r.body.ingredient.usable_unit_cost).toBeNull();
    expect(r.body.recalculated[0].ok).toBe(false);
    expect(r.body.recalculated[0].errors[0].code).toBe('INCOMPATIBLE_UNITS');
  });

  it('imports CSV all-or-nothing and reports row errors', async () => {
    const bad = 'name,purchase_unit,qty_per_pack,standard_unit,price\nRice,kg,50,g,90000\nBroken,parsec,1,g,abc\n';
    const r1 = await h.call('POST', `${B()}/ingredients/import`, { token: consultant.token, payload: bad, headers: { 'content-type': 'text/csv' } });
    expect(r1.status).toBe(400);
    expect(r1.body.rows[0].row).toBe(3);
    // One record per ingredient: the same name twice is a row error, not a second record.
    const twice = 'name,purchase_unit,qty_per_pack,standard_unit,price\nRice,kg,50,g,90000\nrice ,kg,25,g,46000\n';
    const r3 = await h.call('POST', `${B()}/ingredients/import`, { token: consultant.token, payload: twice, headers: { 'content-type': 'text/csv' } });
    expect(r3.status).toBe(400);
    expect(r3.body.rows).toEqual([{ row: 3, fields: { name: 'Also on row 2' } }]);
    const good = 'name,purchase_unit,qty_per_pack,standard_unit,price\nRice,kg,50,g,90000\nRice flour,kg,25,g,46000\n';
    const r2 = await h.call('POST', `${B()}/ingredients/import`, { token: consultant.token, payload: good, headers: { 'content-type': 'text/csv' } });
    expect(r2.status).toBe(201);
    expect(r2.body.imported).toBe(2);
    const dup = await h.call('GET', `${B()}/ingredients/duplicates`, { token: consultant.token });
    expect(dup.body.groups).toEqual([]);
  });
});

describe('recipes, overhead and pricing (spec 2.2–2.8)', () => {
  it('300 g of beef at ₦3.75 costs ₦1,125, and direct cost per saleable unit is ₦5,000', async () => {
    const r = await h.call('POST', `${B()}/recipes`, {
      token: consultant.token,
      body: {
        name: 'Suya platter',
        expectedOutput: '1',
        expectedSaleableOutput: '1',
        lines: [{ ingredientId: meat.id, qty: '300', unit: 'g' }],
        directCosts: [
          { kind: 'packaging', description: 'Box', qty: '1', unitCost: '375' },
          { kind: 'labour', description: 'Grill time', qty: '1', unitCost: '2000' },
          { kind: 'other', description: 'Charcoal', qty: '1', unitCost: '1500' },
        ],
      },
    });
    expect(r.status).toBe(201);
    recipe = r.body.recipe;
    expect(recipe.lines[0].line_cost).toBe('1125.0000');
    expect(recipe.batch_direct_cost).toBe('5000.0000');
    expect(recipe.direct_cost_per_unit).toBe('5000.0000');
  });

  it('scaling is a preview that leaves the recipe unchanged', async () => {
    const r = await h.call('POST', `/v1/recipes/${recipe.id}/scale`, { token: consultant.token, body: { newOutput: '2' } });
    expect(r.body.lines[0].qty).toBe('600.000000');
    expect((await h.call('GET', `/v1/recipes/${recipe.id}`, { token: consultant.token })).body.lines[0].qty).toBe('300.000000');
  });

  it('pricing refuses to run without an approved overhead rate', async () => {
    const r = await h.call('PUT', `/v1/recipes/${recipe.id}/pricing`, { token: consultant.token, body: { targetMargin: '0.2', evaluatedPriceType: 'suggested' } });
    expect(r.status).toBe(200);
    expect(r.body.pricing.stale).toBe(true);
    expect(r.body.pricing.calc_errors[0].code).toBe('NO_APPROVED_OVERHEAD_RATE');
  });

  it('overhead rate is total overhead ÷ total revenue (20%), not an average of monthly rates', async () => {
    const months = [['2026-09', '1000', '100'], ['2026-10', '1000', '300'], ['2026-11', '1000', '200']];
    for (const [period, revenue, overhead] of months) {
      await h.call('PUT', `${B()}/revenue/${period}`, { token: consultant.token, body: { revenue } });
      await h.call('POST', `${B()}/expenses`, { token: consultant.token, body: { description: 'Rent', amount: overhead, period, classification: 'overhead', costBehaviour: 'fixed' } });
    }
    const calc = await h.call('POST', `${B()}/overhead-rate/calculate`, { token: consultant.token, body: { fromPeriod: '2026-09', toPeriod: '2026-11' } });
    expect(calc.status).toBe(201);
    expect(calc.body.overheadRate.rate).toBe('0.200000');
    const approve = await h.call('POST', `${B()}/overhead-rate/approve`, { token: consultant.token, body: { overheadRateId: calc.body.overheadRate.id } });
    expect(approve.status).toBe(200);
    expect(approve.body.recalculated.some((x: any) => x.entity === 'pricing' && x.ok)).toBe(true);
  });

  it('suggested price is ₦5,000 ÷ 0.60 = ₦8,333.33 with ₦1,666.67 overhead shown as a breakdown', async () => {
    const p = (await h.call('GET', `/v1/recipes/${recipe.id}/pricing`, { token: consultant.token })).body;
    expect(p.suggested_price).toBe('8333.3333');
    expect(p.evaluated_price).toBe('8333.3300');
    expect(p.overhead_amount).toBe('1666.6660');
    expect(p.total_cost).toBe('6666.6660');
    expect(p.profitability_status).toBe('profit');
    expect(p.stale).toBe(false);
  });

  it('rounds up to a step and flags a price at or below cost', async () => {
    const cur = (await h.call('GET', `/v1/recipes/${recipe.id}/pricing`, { token: consultant.token })).body;
    const r = await h.call('PUT', `/v1/recipes/${recipe.id}/pricing`, {
      token: consultant.token,
      body: { rowVersion: cur.row_version, roundingStep: '50', roundingMode: 'up', evaluatedPriceType: 'rounded' },
    });
    expect(r.body.pricing.rounded_price).toBe('8350.0000');
    const low = await h.call('PUT', `/v1/recipes/${recipe.id}/pricing`, {
      token: consultant.token,
      body: { rowVersion: r.body.pricing.row_version, currentPrice: '6000', evaluatedPriceType: 'current' },
    });
    expect(low.body.pricing.profitability_status).toBe('loss');
    // Today's-price verdict is stored too, and matches when today's price is the assessed one.
    expect(low.body.pricing.current_profit).toBe(low.body.pricing.profit);
    expect(low.body.pricing.current_status).toBe('loss');
  });

  it('a price change on an ingredient flows through to recipe cost and pricing', async () => {
    const current = (await h.call('GET', `${B()}/ingredients`, { token: consultant.token })).body.items.find((i: any) => i.id === meat.id);
    const res = await h.call('PATCH', `/v1/ingredients/${meat.id}`, { token: consultant.token, body: { rowVersion: current.row_version, price: '3200' } });
    expect(res.status).toBe(200);
    const kinds = res.body.recalculated.map((x: any) => x.entity);
    expect(kinds).toEqual(['ingredients', 'recipes', 'pricing']);
    const cost = await h.call('GET', `/v1/recipes/${recipe.id}/cost`, { token: consultant.token });
    expect(cost.body.direct.ingredients).toBe('1200.0000'); // 300 g × 3200/800
    const history = await h.call('GET', `/v1/ingredients/${meat.id}/prices`, { token: consultant.token });
    expect(history.body.items.map((x: any) => x.price)).toContain('3200.0000');
  });

  it('a stale write is refused with 409', async () => {
    const r = await h.call('PATCH', `/v1/ingredients/${meat.id}`, { token: consultant.token, body: { rowVersion: 1, price: '1' } });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('STALE_VERSION');
  });

  it('approving a costing preserves it even after later edits', async () => {
    const a = await h.call('POST', `/v1/recipes/${recipe.id}/approve`, { token: consultant.token });
    expect(a.status).toBe(200);
    const cur = (await h.call('GET', `/v1/recipes/${recipe.id}`, { token: consultant.token })).body;
    await h.call('PATCH', `/v1/recipes/${recipe.id}`, { token: consultant.token, body: { rowVersion: cur.row_version, name: 'Suya platter (large)' } });
    const v = await h.call('GET', `/v1/recipes/${recipe.id}/versions`, { token: consultant.token });
    expect(v.body.items[0].snapshot.name).toBe('Suya platter');
    const after = (await h.call('GET', `/v1/recipes/${recipe.id}`, { token: consultant.token })).body;
    expect(after.version_no).toBe(2);
    expect(after.status).toBe('draft');
  });
});

describe('reports (spec 1.x approval workflow)', () => {
  it('client sees nothing before release', async () => {
    const rep = await h.call('POST', '/v1/reports', { token: consultant.token, body: { businessId: biz.id, type: 'costing', title: 'Costing Q4' } });
    reportId = rep.body.id;
    expect((await h.call('GET', '/v1/me/reports', { token: biz.clientToken })).body.items).toEqual([]);
    expect((await h.call('GET', `/v1/me/reports/${reportId}`, { token: biz.clientToken })).status).toBe(404);
  });

  it('draft → review → approved → released, with an immutable snapshot', async () => {
    expect((await h.call('POST', `/v1/reports/${reportId}/release`, { token: consultant.token })).status).toBe(409);
    expect((await h.call('POST', `/v1/reports/${reportId}/submit`, { token: consultant.token })).body.status).toBe('review');
    const approved = await h.call('POST', `/v1/reports/${reportId}/approve`, { token: consultant.token });
    expect(approved.body.status).toBe('approved');
    expect(approved.body.snapshot_version_id).toBeTruthy();
    expect((await h.call('POST', `/v1/reports/${reportId}/release`, { token: consultant.token })).body.status).toBe('released');

    const mine = await h.call('GET', `/v1/me/reports/${reportId}`, { token: biz.clientToken });
    expect(mine.status).toBe(200);
    expect(mine.body.content.recipes[0].name).toBe('Suya platter (large)');
    expect(mine.body.engine_version).toBe(ENGINE_VERSION);
    expect(JSON.stringify(mine.body)).not.toContain('INTERNAL-');
    expect(h.mailer.outbox.some((m) => m.template === 'report_released' && m.to === biz.email)).toBe(true);
  });
});

describe('phase 3 analyses', () => {
  it('computes contribution per product from actual sales and current costs', async () => {
    await h.call('POST', `${B()}/sales`, { token: consultant.token, body: { period: '2026-11', productName: 'Suya platter (large)', qtySold: '100', revenue: '835000' } });
    await h.call('POST', `${B()}/sales`, { token: consultant.token, body: { period: '2026-11', productName: 'Unknown thing', qtySold: '5', revenue: '100' } });
    const r = await h.call('GET', `${B()}/analysis/contribution?period=2026-11`, { token: consultant.token });
    expect(r.status).toBe(200);
    expect(r.body.unmatchedSalesLines).toBe(1);
    expect(r.body.items[0].averagePrice).toBe('8350.00');
    // Direct cost after the beef price change: 1,200 + 375 + 2,000 + 1,500 = 5,075.
    expect(r.body.items[0].contributionPerUnit).toBe('3275.00'); // 8,350 − 5,075
    expect(r.body.items[0].warnings).toEqual([]);
    const be = await h.call('GET', `${B()}/analysis/break-even?period=2026-11`, { token: consultant.token });
    expect(be.body.fixedCosts).toBe('200.00');
    expect(be.body.breakEvenQuantity).toBe('1');
  });

  it('menu engineering skips unreviewed sales instead of guessing', async () => {
    const r = await h.call('GET', `${B()}/analysis/menu-engineering?period=2026-11`, { token: consultant.token });
    expect(r.body.items).toEqual([]);
    expect(r.body.skipped).toHaveLength(1);
  });

  it('analyses are staff-only; clients get them through released reports', async () => {
    expect((await h.call('GET', `${B()}/analysis/dashboard?period=2026-11`, { token: biz.clientToken })).status).toBe(403);
    expect((await h.call('GET', `${B()}/analysis/dashboard?period=2026-11`, { token: consultant.token })).status).toBe(200);
  });
});

describe('exports and lifecycle', () => {
  it('client export excludes internal notes and unreleased material', async () => {
    const job = await h.call('POST', '/v1/me/export', { token: biz.clientToken });
    expect(job.status).toBe(202);
    await h.deps.queue.drain();
    const status = await h.call('GET', `/v1/me/exports/${job.body.id}`, { token: biz.clientToken });
    expect(status.body.status).toBe('done');
    const url = new URL(status.body.url);
    const file = await h.call('GET', url.pathname + url.search);
    expect(file.status).toBe(200);
    const text = file.raw.body;
    expect(text).not.toContain('INTERNAL-');
    expect(text).not.toContain('internal_notes');
    expect(JSON.parse(text).data.reports.every((r: any) => r.status === 'released')).toBe(true);
  });

  it('suspension makes the client read-only and keeps the data', async () => {
    expect((await h.call('POST', `${B()}/suspend`, { token: h.superToken })).status).toBe(200);
    expect((await h.call('GET', '/v1/me/ingredients', { token: biz.clientToken })).body.items.length).toBeGreaterThan(0);
    const w = await h.call('POST', '/v1/me/ingredients', { token: biz.clientToken, body: { name: 'X', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '1' } });
    expect(w.status).toBe(403);
    expect((await h.call('POST', `${B()}/reactivate`, { token: h.superToken })).status).toBe(200);
  });

  it('permanent delete requires archiving and the exact business name', async () => {
    expect((await h.call('DELETE', B(), { token: h.superToken, body: { confirmBusinessName: 'Gamma Grill' } })).status).toBe(409);
    expect((await h.call('POST', `${B()}/archive`, { token: h.superToken })).status).toBe(200);
    expect((await h.call('DELETE', B(), { token: h.superToken, body: { confirmBusinessName: 'gamma' } })).status).toBe(400);
    expect((await h.call('DELETE', B(), { token: h.superToken, body: { confirmBusinessName: 'Gamma Grill' } })).status).toBe(204);
    expect((await h.call('GET', B(), { token: h.superToken })).status).toBe(404);
    const audit = await h.call('GET', `/v1/audit?business_id=${biz.id}`, { token: h.superToken });
    expect(audit.body.items.some((e: any) => e.action === 'business.purge')).toBe(true);
  });
});
