/**
 * Food costing and pricing engine, part 2: recipe and batch costing. The numbered scenarios are
 * the ones section 11 of the task asks for; the rest covers what the rework must not break.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../src/db/migrate';
import { createPgliteDatabase } from '../src/db/pglite';
import { batchIn, measureIn } from '../src/lib/onboarding-forms';
import { setup, teardown, type Harness } from './helpers';

let h: Harness;
let A: Awaited<ReturnType<Harness['activeBusiness']>>;
let other: Awaited<ReturnType<Harness['activeBusiness']>>;
const ing: Record<string, any> = {};
let jollof: any;

const url = () => `/v1/businesses/${A.id}`;
const send = (method: string, p: string, body?: object, token = h.superToken) => h.call(method as 'POST', p, { token, ...(body ? { body } : {}) });
const ok = async (method: string, p: string, body?: object) => {
  const r = await send(method, p, body);
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};
const load = (id: string) => ok('GET', `/v1/recipes/${id}`);
const sheet = (id: string) => ok('GET', `/v1/recipes/${id}/costing-sheet`);
const patch = async (id: string, body: object, token = h.superToken) => send('PATCH', `/v1/recipes/${id}`, { rowVersion: (await load(id)).row_version, ...body }, token);
const line = (name: string, qty: string, unit: string) => ({ ingredientId: ing[name].id, qty, unit });

beforeAll(async () => {
  h = await setup();
  A = await h.activeBusiness('Batch Kitchen', null);
  other = await h.activeBusiness('Other Batch Kitchen', null);
  const add = async (key: string, body: object) => { ing[key] = (await ok('POST', `${url()}/ingredients`, body)).ingredient; };
  await add('rice', { name: 'Rice', purchase: { qty: '1', unit: 'bag', contains: [{ qty: '50', unit: 'kg' }] }, standardUnit: 'kg', price: '75000' }); // 1,500 a kg
  await add('oil', { name: 'Oil', purchase: { qty: '1', unit: 'carton', contains: [{ qty: '4', unit: 'container' }, { qty: '5', unit: 'l' }] }, standardUnit: 'l', price: '52000' }); // 2,600 a litre
  await add('beef', { name: 'Beef', purchase: { qty: '10', unit: 'kg' }, standardUnit: 'kg', price: '10000', yieldTest: { originalQty: '10', usableQty: '8', unit: 'kg' }, yieldMethod: 'measured' }); // 1,250 a usable kg
  await add('egg', { name: 'Egg', purchase: { qty: '1', unit: 'crate', contains: [{ qty: '30', unit: 'pc' }] }, standardUnit: 'pc', price: '3000' }); // 100 each
});
afterAll(async () => { await teardown(h); });

describe('recipe costing', () => {
  it('1 to 4. several ingredients, in different units, one with a yield, all from the ingredient list', async () => {
    jollof = (await ok('POST', `${url()}/recipes`, {
      name: 'Party jollof', category: 'rice dishes', batchSize: '10', batchUnit: 'kg', expectedOutput: '20', productionUnit: 'kg',
      expectedSaleableOutput: '38', outputUnit: 'portion', portionQty: '500', portionUnit: 'g', currentPrice: '1000',
      lines: [line('rice', '10', 'kg'), line('oil', '500', 'ml'), line('beef', '2400', 'g'), line('egg', '12', 'pc'), line('oil', '1', 'container')],
    })).recipe;
    const s = await sheet(jollof.id);
    // 15,000 + 1,300 + 3,000 + 1,200 + 13,000, in the order they were entered.
    expect(s.ingredients.map((l: any) => [l.name, l.effectiveUnitCost, l.costPerRecipeUnit, l.cost])).toEqual([
      ['Rice', '1500.000000', '1500.000000', '15000.0000'], ['Oil', '2600.000000', '2.600000', '1300.0000'], ['Beef', '1250.000000', '1.250000', '3000.0000'],
      ['Egg', '100.000000', '100.000000', '1200.0000'], ['Oil', '2600.000000', '13000.000000', '13000.0000']]);
    expect(s.ingredients[2]).toMatchObject({ yieldPct: '80.000000', yieldMethod: 'measured' });
    expect(s.ingredientCost.batch).toBe('33500.0000');
    expect(s.product).toMatchObject({ name: 'Party jollof', category: 'Rice Dishes', business: { name: 'Batch Kitchen' }, currentSellingPrice: '1000.0000' });
    expect(jollof).toMatchObject({ portion_size: '500 g', ingredient_cost: '33500.0000' });
    // Using an ingredient twice, or in another recipe, adds nothing to the ingredient list.
    expect((await ok('GET', `${url()}/ingredients`)).items).toHaveLength(4);
  });

  it('9. cost per saleable unit is over the 38 that can be sold, not the 40 it could make', async () => {
    const s = await sheet(jollof.id);
    expect(s.output).toMatchObject({ production: { qty: '20.000000', unit: 'kg' }, saleable: { qty: '38.000000', unit: 'portion' }, theoreticalPortions: '40.000000', problem: null });
    expect(s.ingredientCost.perSaleableUnit).toBe('881.5789'); // 33,500 ÷ 38
  });

  it('10. the current price against the ingredient cost, and never against a finished total', async () => {
    const s = await sheet(jollof.id);
    expect(s.currentPriceCheck).toEqual({ price: '1000.0000', afterIngredients: '118.4211', ingredientPct: '88.1579' });
    await patch(jollof.id, { directCosts: [{ kind: 'labour', description: 'Cook', qty: '1', unitCost: '3800' }] });
    const after = await sheet(jollof.id);
    expect(after.ingredientCost).toEqual(s.ingredientCost);
    expect(after.otherCosts).toMatchObject({ labour: '3800.0000', batchDirectCost: '37300.0000', directCostPerUnit: '981.5789' });
  });

  it('5. a changed quantity moves the line, the total and the unit cost', async () => {
    const l = jollof.lines.map((x: any) => ({ ingredientId: x.ingredient_id, qty: x.qty, unit: x.unit }));
    l[0].qty = '12';
    const r = (await patch(jollof.id, { lines: l })).body.recipe;
    expect(r).toMatchObject({ ingredient_cost: '36500.0000', ingredient_cost_per_unit: '960.5263' });
    l[0].qty = '10';
    expect((await patch(jollof.id, { lines: l })).body.recipe.ingredient_cost).toBe('33500.0000');
    // The other direct costs were not sent, and are still there.
    expect((await load(jollof.id)).directCosts).toHaveLength(1);
  });

  it('6, 7. scales up and down from the original batch size and keeps the recipe as it was', async () => {
    for (const [size, factor, rice, cost, saleable] of [['25', '2.5', '25.000000', '83750.0000', '95.000000'], ['4', '0.4', '4.000000', '13400.0000', '15.200000']] as const) {
      expect((await patch(jollof.id, { productionBatchSize: size })).status).toBe(200);
      const s = await sheet(jollof.id);
      expect(s.recipe).toMatchObject({ batchSize: '10.000000', batchUnit: 'kg', scalingFactor: factor });
      expect(s.ingredients[0]).toMatchObject({ qty: '10.000000', scaledQty: rice });
      expect(s.scaled).toMatchObject({ ingredientCost: cost, saleable });
      expect(s.ingredientCost).toMatchObject({ batch: '33500.0000', perSaleableUnit: '881.5789' });
      expect((await ok('POST', `/v1/recipes/${jollof.id}/scale`, { newBatchSize: size }))).toMatchObject({ factor, ingredientCost: cost });
    }
    // A thousandfold batch is a thousand times the exact cost, with no rounded line multiplied up.
    const s = await ok('POST', `${url()}/ingredients`, { name: 'Nutmeg', purchase: { qty: '7', unit: 'g' }, standardUnit: 'g', price: '1' });
    const tiny = (await ok('POST', `${url()}/recipes`, { name: 'Spice', batchSize: '1', batchUnit: 'pot', expectedOutput: '1', expectedSaleableOutput: '1', lines: [{ ingredientId: s.ingredient.id, qty: '1', unit: 'g' }] })).recipe;
    expect((await ok('POST', `/v1/recipes/${tiny.id}/scale`, { newBatchSize: '7000' })).ingredientCost).toBe('1000.0000');
    const kept = (await ok('POST', `/v1/recipes/${tiny.id}/scale/save`, { newBatchSize: '7000' })).recipe;
    expect(kept).toMatchObject({ name: 'Spice (batch of 7000 pot)', batch_size: '7000.000000', batch_unit: 'pot', ingredient_cost: '1000.0000' });
  });

  it('8. a different saleable output changes the unit cost, within what the batch can give', async () => {
    expect((await patch(jollof.id, { expectedSaleableOutput: '40' })).body.recipe.ingredient_cost_per_unit).toBe('837.5000');
    const over = await patch(jollof.id, { expectedSaleableOutput: '41' });
    expect(over.status).toBe(400);
    expect(over.body.message).toContain('20 kg gives at most 40 at 500 g each');
    expect((await patch(jollof.id, { expectedSaleableOutput: '0' })).status).toBe(400);
    await patch(jollof.id, { expectedSaleableOutput: '38' });
  });

  it('sold by weight: cost per kilogram, and per portion beside it', async () => {
    const r = (await ok('POST', `${url()}/recipes`, { name: 'Rice by weight', batchSize: '1', batchUnit: 'pot', expectedOutput: '20', productionUnit: 'kg', expectedSaleableOutput: '19000', outputUnit: 'g', portionQty: '500', portionUnit: 'g', lines: [line('rice', '19', 'kg')] })).recipe;
    expect((await sheet(r.id)).ingredientCost).toEqual({ batch: '28500.0000', perSaleableUnit: '1.5000', perPortion: '750.0000' });
    expect((await patch(r.id, { expectedSaleableOutput: '21000' })).status).toBe(400);
  });

  it('11. a new ingredient price reaches every linked recipe; the approved version keeps its own', async () => {
    const second = (await ok('POST', `${url()}/recipes`, { name: 'Plain rice', expectedOutput: '10', expectedSaleableOutput: '10', lines: [line('rice', '5', 'kg')] })).recipe;
    await ok('POST', `/v1/recipes/${jollof.id}/approve`, { confirmLabourNotInOverhead: true, labourNote: 'Paid per batch, not on payroll' });
    const approved = await sheet(jollof.id);
    const rice = (await ok('GET', `/v1/ingredients/${ing.rice.id}`)).ingredient;
    await ok('PATCH', `/v1/ingredients/${rice.id}`, { rowVersion: rice.row_version, price: '100000' }); // 2,000 a kg
    expect((await load(second.id)).ingredient_cost).toBe('10000.0000');
    const now = await sheet(jollof.id);
    expect(now.recipe).toMatchObject({ status: 'approved', changedSinceApproval: true });
    expect(now.ingredientCost.batch).toBe('38500.0000');
    expect(now.approved).toMatchObject({ versionNo: approved.recipe.versionNo, ingredientCost: '33500.0000', ingredientCostPerUnit: '881.5789' });
    expect(now.approved.ingredients[0]).toMatchObject({ name: 'Rice', unitCost: '1500.000000', cost: '15000.0000' });
    // The current selling price is the client's own and nothing here moved it.
    expect(now.product.currentSellingPrice).toBe('1000.0000');
  });

  it('planning a batch or noting a price leaves an approval standing; a recipe change does not', async () => {
    await ok('POST', `/v1/recipes/${jollof.id}/approve`, { confirmLabourNotInOverhead: true, labourNote: 'Paid per batch, not on payroll' });
    expect((await patch(jollof.id, { productionBatchSize: '30', currentPrice: '1200' })).body.recipe).toMatchObject({ status: 'approved', changed_since_approval: false });
    expect((await sheet(jollof.id)).product.currentSellingPrice).toBe('1200.0000');
    expect((await patch(jollof.id, { notes: 'Less oil next time' })).body.recipe.status).toBe('draft');
  });
});

describe('the live preview', () => {
  const preview = (body: object) => ok('POST', `${url()}/recipes/preview`, body);
  it('is the same sheet the saved recipe has', async () => {
    const r = await load(jollof.id);
    const p = await preview({
      batchSize: r.batch_size, batchUnit: r.batch_unit, productionBatchSize: r.production_batch_size, expectedOutput: r.expected_output, productionUnit: r.production_unit,
      expectedSaleableOutput: r.expected_saleable_output, outputUnit: r.output_unit, portionQty: r.portion_qty, portionUnit: r.portion_unit, currentPrice: r.pricing.current_price,
      lines: r.lines.map((l: any) => ({ ingredientId: l.ingredient_id, qty: l.qty, unit: l.unit })),
    });
    const s = await sheet(jollof.id);
    const plain = (x: any) => x.ingredients.map(({ id, ...l }: any) => l);
    expect(plain(p.sheet)).toEqual(plain(s));
    for (const k of ['ingredientCost', 'output', 'currentPriceCheck']) expect(p.sheet[k]).toEqual(s[k]);
  });
  it('costs the lines before the output is known, and says what is wrong line by line', async () => {
    const p = await preview({ lines: [line('rice', '1', 'kg'), line('egg', '200', 'g'), line('egg', '2', 'pc'), line('oil', '1', 'kg')] });
    expect(p.sheet.ingredients.map((l: any) => l.cost)).toEqual(['2000.0000', null, '200.0000', null]);
    expect(p.sheet.ingredients[1].error).toMatch(/Egg: Cannot convert/);
    expect(p.sheet.ingredients[3].error).toMatch(/density/);
    // No total that leaves a line out, and no unit cost without a saleable output.
    expect(p.sheet.ingredientCost).toEqual({ batch: null, perSaleableUnit: null, perPortion: null });
    expect(p.errors).toHaveLength(2);
    const good = await preview({ lines: [line('rice', '1', 'kg')] });
    expect(good.sheet.ingredientCost).toMatchObject({ batch: '2000.0000', perSaleableUnit: null });
    expect(good.sheet.output).toMatchObject({ production: null, saleable: null });
    const over = await preview({ expectedOutput: '20', productionUnit: 'kg', expectedSaleableOutput: '41', outputUnit: 'plate', portionQty: '500', portionUnit: 'g', lines: [line('rice', '1', 'kg')] });
    expect(over.sheet.output.problem).toContain('at most 40');
    expect(over.sheet.ingredientCost.perSaleableUnit).toBeNull();
  });
});

describe('records and access', () => {
  it('a line that cannot be costed keeps no old figure, and the recipe cannot be approved', async () => {
    const r = (await ok('POST', `${url()}/recipes`, { name: 'Omelette', expectedOutput: '1', expectedSaleableOutput: '1', lines: [line('egg', '3', 'pc')] })).recipe;
    expect(r.lines[0].line_cost).toBe('300.0000');
    const bad = (await patch(r.id, { lines: [line('egg', '150', 'g')] })).body.recipe;
    expect(bad).toMatchObject({ ingredient_cost: null, direct_cost_per_unit: null });
    expect(bad.lines[0].line_cost).toBeNull();
    expect((await send('POST', `/v1/recipes/${r.id}/approve`, {})).status).toBe(409);
    expect((await patch(r.id, { lines: [{ ...line('egg', '0', 'pc') }] })).status).toBe(400);
  });
  it('refuses a second recipe of the same name, and numbers copies', async () => {
    const again = await send('POST', `${url()}/recipes`, { name: ' party  JOLLOF ', expectedOutput: '1', expectedSaleableOutput: '1', lines: [] });
    expect(again.body).toMatchObject({ code: 'DUPLICATE_NAME' });
    expect((await patch((await ok('GET', `${url()}/recipes`)).items.find((r: any) => r.name === 'Omelette').id, { name: 'Party jollof' })).status).toBe(409);
    expect((await ok('POST', `/v1/recipes/${jollof.id}/duplicate`, {})).recipe.name).toBe('Party jollof (copy)');
    expect((await ok('POST', `/v1/recipes/${jollof.id}/duplicate`, {})).recipe).toMatchObject({ name: 'Party jollof (copy 2)', production_unit: 'kg', output_unit: 'portion', portion_qty: '500.000000' });
  });
  it('keeps recipes and ingredients inside their business', async () => {
    const theirs = `/v1/businesses/${other.id}/recipes`;
    expect((await send('POST', theirs, { name: 'Borrowed', expectedOutput: '1', expectedSaleableOutput: '1', lines: [line('rice', '1', 'kg')] })).status).toBe(400);
    expect((await ok('GET', theirs)).items).toHaveLength(0);
    expect((await send('GET', `/v1/recipes/${jollof.id}/costing-sheet`, undefined, other.clientToken)).status).toBe(404);
  });
  it('a client sees the sheet without the approval record, and prices only with that right', async () => {
    const mine = await send('GET', `/v1/recipes/${jollof.id}/costing-sheet`, undefined, A.clientToken);
    expect(mine.status).toBe(200);
    expect(mine.body.approved).toBeNull();
    expect((await patch(jollof.id, { currentPrice: '1250' }, A.clientToken)).status).toBe(200);
    await h.db.execAsOwner(`INSERT INTO role_rights (role, right_key, allowed) VALUES ('client', 'client.pricing', false)`);
    expect((await patch(jollof.id, { currentPrice: '1300' }, A.clientToken)).status).toBe(403);
    expect((await patch(jollof.id, { notes: 'From the client' }, A.clientToken)).status).toBe(200);
    await h.db.execAsOwner(`DELETE FROM role_rights WHERE right_key = 'client.pricing'`);
  });
  it('lists what the recipe list shows', async () => {
    const r = (await ok('GET', `${url()}/recipes`)).items.find((x: any) => x.id === jollof.id);
    expect(r).toMatchObject({ business_name: 'Batch Kitchen', batch_size: '10.000000', batch_unit: 'kg', ingredient_count: 5, pricing: { current_price: '1250.0000' } });
  });
});

describe('records that were there before', () => {
  it('reads the batch and portion out of the client’s own words', () => {
    expect(batchIn('5kg of dough')).toEqual({ qty: '5', unit: 'kg' });
    expect(batchIn('one mixing bowl')).toEqual({ qty: '1', unit: 'mixing bowl' });
    expect(batchIn('10 litres of sauce')).toEqual({ qty: '10', unit: 'litres' });
    expect(batchIn('as usual')).toBeNull();
    expect(measureIn('500g of rice')).toEqual({ qty: '500', unit: 'g' });
    expect(measureIn('5 glasses')).toBeNull();
    expect(measureIn('one piece of chicken')).toBeNull();
  });
  it('migration 028 describes earlier recipes the new way without moving a figure or a date', async () => {
    const db = createPgliteDatabase();
    try {
      await migrate(db);
      await db.execAsOwner(`
        ALTER TABLE recipes DROP COLUMN batch_unit, DROP COLUMN production_unit, DROP COLUMN portion_qty CASCADE, DROP COLUMN portion_unit CASCADE, DROP COLUMN production_batch_size;
        ALTER TABLE recipe_lines DROP COLUMN position;
        INSERT INTO businesses (id, client_name, business_name, contact_email) VALUES ('00000000-0000-4000-8000-000000000001', 'O', 'Old', 'o@x.test');
        INSERT INTO recipes (business_id, name, category, batch_size, expected_output, expected_saleable_output, output_unit, portion_size, direct_cost_per_unit, updated_at) VALUES
          ('00000000-0000-4000-8000-000000000001', 'a', 'main meals', NULL, 20, 19, 'plate', '500g of rice', 12.5, '2026-01-01'),
          ('00000000-0000-4000-8000-000000000001', 'b', 'Grill', 3, 1, 1, 'portion', '5 glasses', 9, '2026-01-01'),
          ('00000000-0000-4000-8000-000000000001', 'c', NULL, NULL, 2, 2, 'kg', NULL, NULL, '2026-01-01');`);
      await db.execAsOwner(`BEGIN;\n${await readFile(path.join(MIGRATIONS_DIR, '028_recipe_batch_costing.sql'), 'utf8')}\nCOMMIT;`);
      const rows = await db.transaction(async (q) => (await q.query(`SELECT *, updated_at::date::text AS day FROM recipes ORDER BY name`)).rows as any[]);
      expect(rows.map((r) => [r.category, r.batch_size, r.batch_unit, r.production_unit, r.output_unit, r.portion_qty, r.portion_unit, r.portion_size, r.direct_cost_per_unit, r.day, r.row_version])).toEqual([
        ['Main Meals', '20.000000', 'plate', 'plate', 'plate', '500.000000', 'g', '500g of rice', '12.5000', '2026-01-01', 1],
        ['Grill', '3.000000', null, 'portion', 'portion', null, null, '5 glasses', '9.0000', '2026-01-01', 1],
        [null, '2.000000', 'kg', 'kg', 'kg', null, null, null, null, '2026-01-01', 1],
      ]);
    } finally { await db.close(); }
  });
});
