/**
 * Food costing and pricing engine, part 1: ingredient costing. The numbered scenarios are the
 * ones section 10 of the task asks for; the rest covers what the rework must not break.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrate';
import { createPgliteDatabase } from '../src/db/pglite';
import { setup, teardown, type Harness } from './helpers';

let h: Harness;
let A: Awaited<ReturnType<Harness['activeBusiness']>>;
let other: Awaited<ReturnType<Harness['activeBusiness']>>;
beforeAll(async () => {
  h = await setup();
  A = await h.activeBusiness('Costing Kitchen', null);
  other = await h.activeBusiness('Other Kitchen', null);
});
afterAll(async () => { await teardown(h); });

const url = () => `/v1/businesses/${A.id}`;
const post = (path: string, body: object, token = h.superToken) => h.call('POST', path, { token, body });
const kg = (qty: string) => ({ qty, unit: 'kg', contains: [] });
async function add(body: Record<string, unknown>) {
  const r = await post(`${url()}/ingredients`, body);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.ingredient;
}
const detail = async (id: string) => (await h.call('GET', `/v1/ingredients/${id}`, { token: h.superToken })).body;
async function patch(id: string, body: Record<string, unknown>, token = h.superToken) {
  const { ingredient } = await detail(id);
  return h.call('PATCH', `/v1/ingredients/${id}`, { token, body: { rowVersion: ingredient.row_version, ...body } });
}
const recipe = async (name: string, lines: object[], out = '1') =>
  (await post(`${url()}/recipes`, { name, expectedOutput: out, expectedSaleableOutput: out, lines })).body.recipe;

describe('unit cost from the purchase', () => {
  it('1. bought and used in the same unit', async () => {
    expect(await add({ name: 'Flour', category: 'flour and baking ingredients', purchase: kg('10'), standardUnit: 'kg', price: '9500' }))
      .toMatchObject({ category: 'Flour and Baking Ingredients', purchased_std_qty: '10.000000', cost_per_standard_unit: '950.000000', usable_unit_cost: '950.000000' });
  });
  it('2. kilograms bought, grams used: a 5 kg bag', async () => {
    expect(await add({ name: 'Rice', purchase: { qty: '1', unit: 'Bag', contains: [{ qty: '5', unit: 'kg' }] }, standardUnit: 'g', price: '10000' }))
      .toMatchObject({ purchase_qty: '1.000000', bought_unit: 'bag', purchased_std_qty: '5000.000000', usable_unit_cost: '2.000000' });
  });
  it('3. litres bought, millilitres used', async () => {
    expect(await add({ name: 'Milk', purchase: { qty: '2', unit: 'l' }, standardUnit: 'ml', price: '3000' }))
      .toMatchObject({ purchased_std_qty: '2000.000000', usable_unit_cost: '1.500000' });
  });
  it('4. packaging in levels: 1 carton of 4 containers of 5 litres at 52,000 is 2,600 a litre', async () => {
    const oil = await add({ name: 'Vegetable oil', purchase: { qty: '1', unit: 'carton', contains: [{ qty: '4', unit: 'container' }, { qty: '5', unit: 'l' }] }, standardUnit: 'l', price: '52000' });
    expect(oil).toMatchObject({ purchase_qty: '1.000000', bought_unit: 'carton', purchased_std_qty: '20.000000', usable_unit_cost: '2600.000000' });
    expect(oil.pack_levels).toEqual([{ qty: '4', unit: 'container' }, { qty: '5', unit: 'l' }]);
    // A recipe can measure it in any level.
    const r = await recipe('Frying', [{ ingredientId: oil.id, qty: '1', unit: 'container' }, { ingredientId: oil.id, qty: '0.5', unit: 'carton' }, { ingredientId: oil.id, qty: '250', unit: 'ml' }]);
    expect(r.lines.map((l: any) => l.line_cost).sort()).toEqual(['13000.0000', '26000.0000', '650.0000']);
    // ...so a level a recipe uses cannot quietly disappear.
    const gone = await patch(oil.id, { purchase: { qty: '20', unit: 'l' } });
    expect(gone.body).toMatchObject({ code: 'UNIT_IN_USE' });
  });
  it('three levels deep, and with full precision kept inside', async () => {
    // 2 cartons × 12 packs × 6 sachets × 7 g = 1,008 g for 1,000: 0.992063... a gram.
    const s = await add({ name: 'Seasoning', purchase: { qty: '2', unit: 'carton', contains: [{ qty: '12', unit: 'pack' }, { qty: '6', unit: 'sachet' }, { qty: '7', unit: 'g' }] }, standardUnit: 'g', price: '1000' });
    expect(s).toMatchObject({ purchased_std_qty: '1008.000000', usable_unit_cost: '0.992063' });
    // 1,008,000 g costs exactly 1,000,000, not 1,008,000 × 0.992063 = 999,999.50.
    expect((await recipe('Bulk seasoning', [{ ingredientId: s.id, qty: '1008', unit: 'kg' }])).ingredient_cost).toBe('1000000.0000');
  });
  it('refuses packaging that does not end in a measure, and says which step', async () => {
    const send = (purchase: object) => post(`${url()}/ingredients`, { name: 'Bad pack', purchase, standardUnit: 'g', price: '1' });
    expect((await send({ qty: '1', unit: 'carton' })).body.message).toBe('Say what one carton holds');
    expect((await send({ qty: '1', unit: 'carton', contains: [{ qty: '4', unit: 'tub' }] })).body.message).toContain('Say what one tub holds');
    expect((await send({ qty: '1', unit: 'carton', contains: [{ qty: '4', unit: 'carton' }, { qty: '1', unit: 'kg' }] })).body.message).toContain('its own name');
    expect((await send({ qty: '0', unit: 'kg' })).status).toBe(400);
  });
  it('never converts between weight, volume and count without a factor for that ingredient', async () => {
    const honey = await add({ name: 'Honey', purchase: { qty: '1', unit: 'l' }, standardUnit: 'g', price: '7100' });
    expect(honey.usable_unit_cost).toBeNull();
    expect(honey.calc_errors[0].code).toBe('INCOMPATIBLE_UNITS');
    expect((await patch(honey.id, { densityGPerMl: '1.42' })).body.ingredient).toMatchObject({ usable_unit_cost: '5.000000', calc_errors: null });

    const eggs = await add({ name: 'Eggs', purchase: { qty: '1', unit: 'crate', contains: [{ qty: '30', unit: 'pc' }] }, standardUnit: 'g', price: '4500' });
    expect(eggs.usable_unit_cost).toBeNull();
    expect((await patch(eggs.id, { pieceQty: '50', pieceUnit: 'g' })).body.ingredient).toMatchObject({ purchased_std_qty: '1500.000000', usable_unit_cost: '3.000000' });
    expect((await patch(eggs.id, { pieceUnit: 'pc' })).status).toBe(400);
  });
});

describe('yield', () => {
  it('5. no yield: the purchase quantity is used, and no yield is demanded', async () => {
    expect(await add({ name: 'Sugar', purchase: kg('50'), standardUnit: 'kg', price: '80000' }))
      .toMatchObject({ yield_pct: null, usable_std_qty: null, cost_per_standard_unit: '1600.000000', usable_unit_cost: '1600.000000' });
  });
  it('6. actual yield: 8 kg usable of 10 kg for 10,000 is 80% and 1,250 a usable kilogram, applied once', async () => {
    const fish = await add({ name: 'Fish', purchase: kg('10'), standardUnit: 'kg', price: '10000', yieldTest: { originalQty: '10', usableQty: '8', unit: 'kg' } });
    expect(fish).toMatchObject({ yield_pct: '80.000000', loss_pct: '20.000000', yield_method: 'measured', usable_std_qty: '8.000000', cost_per_standard_unit: '1000.000000', usable_unit_cost: '1250.000000' });
    // 2 usable kg cost 2,500. Taking the yield again would make it 3,125.
    expect((await recipe('Grilled fish', [{ ingredientId: fish.id, qty: '2', unit: 'kg' }])).ingredient_cost).toBe('2500.0000');
    // The next purchase is twice the size: the same proportion holds without weighing again.
    expect((await patch(fish.id, { purchase: kg('20'), price: '22000' })).body.ingredient).toMatchObject({ yield_pct: '80.000000', usable_std_qty: '16.000000', usable_unit_cost: '1375.000000' });
  });
  it('a yield weighed in another unit, or on a sample, gives the same cost at full precision', async () => {
    const f = await add({ name: 'Plantain', purchase: kg('9'), standardUnit: 'g', price: '9000', yieldTest: { originalQty: '3', usableQty: '2', unit: 'kg' } });
    expect(f).toMatchObject({ yield_pct: '66.666667', usable_std_qty: '6000.000000', usable_unit_cost: '1.500000' });
    expect((await recipe('Dodo', [{ ingredientId: f.id, qty: '6', unit: 'kg' }])).ingredient_cost).toBe('9000.0000');
  });
  it('an estimated yield stays marked as an estimate, and can be taken off again', async () => {
    const o = await add({ name: 'Onions', purchase: kg('10'), standardUnit: 'kg', price: '9000', yieldPct: '90', yieldMethod: 'estimated' });
    expect(o).toMatchObject({ yield_method: 'estimated', usable_std_qty: '9.000000', usable_unit_cost: '1000.000000' });
    expect((await patch(o.id, { yieldTest: null, usableQty: null, yieldPct: null, yieldMethod: null })).body.ingredient)
      .toMatchObject({ costing_method: 'standard', yield_pct: null, usable_std_qty: null, usable_unit_cost: '900.000000' });
  });
  it('refuses more usable than was there to begin with', async () => {
    const r = await post(`${url()}/ingredients`, { name: 'Impossible', purchase: kg('1'), standardUnit: 'kg', price: '1', yieldTest: { originalQty: '1', usableQty: '1.2', unit: 'kg' } });
    expect(r.status).toBe(400);
    expect(r.body.fields['yieldTest.usableQty']).toContain('cannot exceed');
  });
  it('a usable quantity recorded the earlier way carries over to a bigger purchase as a proportion', async () => {
    const c = await add({ name: 'Chicken', purchaseUnit: 'kg', qtyPerPack: '10', standardUnit: 'g', price: '10000', usableQty: '7000', yieldMethod: 'measured' });
    expect(c).toMatchObject({ purchase_qty: '10.000000', bought_unit: 'kg', usable_unit_cost: '1.428571' });
    expect((await patch(c.id, { purchase: kg('20'), price: '20000' })).body.ingredient).toMatchObject({ usable_std_qty: '14000.000000', yield_pct: '70.000000', usable_unit_cost: '1.428571' });
  });
});

describe('price updates', () => {
  it('7 and 8. keeps before and after, recalculates every linked recipe, and leaves the approved version alone', async () => {
    const beef = await add({ name: 'Beef', purchase: kg('10'), standardUnit: 'kg', price: '50000', priceDate: '2026-11-01' });
    const stew = await recipe('Beef stew', [{ ingredientId: beef.id, qty: '2', unit: 'kg' }]);
    const suya = await recipe('Suya', [{ ingredientId: beef.id, qty: '500', unit: 'g' }], '5');
    await recipe('Plain rice', [{ ingredientId: (await add({ name: 'Ofada rice', purchase: kg('1'), standardUnit: 'kg', price: '100' })).id, qty: '1', unit: 'kg' }]);
    expect((await post(`/v1/recipes/${stew.id}/approve`, {})).status).toBe(200);

    // Looking first: the figures a save would give, and nothing kept.
    const change = { purchase: kg('10'), price: '60000', priceDate: '2026-12-20' };
    const look = await post(`${url()}/ingredients/preview`, { id: beef.id, ...change });
    expect(look.body.ingredient.usable_unit_cost).toBe('6000.000000');
    expect(look.body.recipes.map((r: any) => [r.name, r.before, r.after])).toEqual([['Beef stew', '10000.0000', '12000.0000'], ['Suya', '500.0000', '600.0000']]);
    expect((await detail(beef.id)).history).toHaveLength(1);
    expect((await detail(beef.id)).ingredient.price).toBe('50000.0000');

    const r = await patch(beef.id, change);
    expect(r.body.recalculated.filter((x: any) => x.entity === 'recipes').map((x: any) => x.id).sort()).toEqual([stew.id, suya.id].sort());
    const d = await detail(beef.id);
    expect(d.history).toHaveLength(2);
    expect(d.history[0]).toMatchObject({ previous_price: '50000.0000', price: '60000.0000', previous_unit_cost: '5000.000000', unit_cost: '6000.000000', effective_from: expect.stringMatching(/^2026-12-20/), purchase_qty: '10.000000', bought_unit: 'kg' });
    expect(d.history[1]).toMatchObject({ previous_price: null, price: '50000.0000', unit_cost: '5000.000000', effective_from: expect.stringMatching(/^2026-11-01/) });
    expect(d.recipes.map((x: any) => [x.name, x.direct_cost_per_unit, x.status, x.changed_since_approval, x.approved_version])).toEqual([
      ['Beef stew', '12000.0000', 'approved', true, 1], ['Suya', '600.0000', 'draft', false, null]]);
    const versions = (await h.call('GET', `/v1/recipes/${stew.id}/versions`, { token: h.superToken })).body.items;
    expect(versions).toHaveLength(1);
    expect(versions[0].snapshot).toMatchObject({ direct_cost_per_unit: '10000.0000' });
    expect(versions[0].snapshot.lines[0]).toMatchObject({ ingredient_unit_cost: '5000.000000', ingredient_unit: 'kg' });
  });
  it('a yield change is part of the history; a new name or note is not', async () => {
    const y = await add({ name: 'Yam', purchase: kg('10'), standardUnit: 'kg', price: '8000' });
    await patch(y.id, { notes: 'From the Tuesday market', category: 'Vegetables' });
    expect((await detail(y.id)).history).toHaveLength(1);
    await patch(y.id, { yieldTest: { originalQty: '10', usableQty: '8', unit: 'kg' } });
    expect((await detail(y.id)).history[0]).toMatchObject({ previous_price: '8000.0000', price: '8000.0000', previous_unit_cost: '800.000000', unit_cost: '1000.000000', yield_pct: '80.000000' });
  });
  it('a price given without a date is dated today, not on the last purchase', async () => {
    const g = await add({ name: 'Garlic', purchase: kg('1'), standardUnit: 'kg', price: '100', priceDate: '2020-01-01' });
    const r = await patch(g.id, { price: '120' });
    expect(r.body.ingredient.price_date > '2026-01-01').toBe(true);
    expect((await detail(g.id)).history[0].effective_from).toBe(r.body.ingredient.price_date);
  });
  it('the history cannot be rewritten', async () => {
    await expect(h.db.transaction(async (q) => {
      await q.query('SET LOCAL ROLE egf_app');
      await q.query(`SELECT set_config('app.role', 'super_admin', true)`);
      await q.query('UPDATE ingredient_prices SET unit_cost = 1');
    })).rejects.toThrow(/permission denied/);
  });
});

describe('one list per business', () => {
  it('filters by category, refuses a second record of the same name, and keeps businesses apart', async () => {
    const pepper = await add({ name: 'Scotch bonnet', category: 'Vegetables', purchase: kg('1'), standardUnit: 'g', price: '3000' });
    const twin = await post(`${url()}/ingredients`, { name: ' scotch  BONNET', purchase: kg('1'), standardUnit: 'g', price: '1' });
    expect(twin.status).toBe(409);
    expect(twin.body).toMatchObject({ code: 'DUPLICATE_NAME', details: { ingredientId: pepper.id } });
    const veg = (await h.call('GET', `${url()}/ingredients?category=vegetables&search=bonnet`, { token: h.superToken })).body;
    expect(veg).toMatchObject({ total: 1, items: [{ id: pepper.id }] });
    expect(veg.items[0].last_costed_at).toBeTruthy();

    // The same name in another business is its own record, and neither side reaches the other's.
    expect((await post(`/v1/businesses/${other.id}/ingredients`, { name: 'Scotch bonnet', purchase: kg('1'), standardUnit: 'g', price: '2500' })).status).toBe(201);
    expect((await h.call('GET', `/v1/ingredients/${pepper.id}`, { token: other.clientToken })).status).toBe(404);
    expect((await post('/v1/me/ingredients/preview', { id: pepper.id, price: '1' }, other.clientToken)).status).toBe(404);
    expect((await post(`/v1/businesses/${other.id}/ingredients/preview`, { id: pepper.id, price: '1' })).status).toBe(404);
    expect((await post(`/v1/businesses/${other.id}/recipes`, { name: 'Borrowed', expectedOutput: '1', expectedSaleableOutput: '1', lines: [{ ingredientId: pepper.id, qty: '1', unit: 'g' }] })).status).toBe(400);
  });
  it('a client updates prices and pack sizes, not units or yields', async () => {
    const t = await add({ name: 'Tomato tins', purchase: { qty: '1', unit: 'carton', contains: [{ qty: '24', unit: 'tin' }, { qty: '400', unit: 'g' }] }, standardUnit: 'g', price: '19200' });
    const carton = (tins: string, unit = 'tin') => ({ purchase: { qty: '2', unit: 'carton', contains: [{ qty: tins, unit }, { qty: '400', unit: 'g' }] } });
    expect((await patch(t.id, { ...carton('12'), price: '20000' }, A.clientToken)).body.ingredient).toMatchObject({ purchased_std_qty: '9600.000000', usable_unit_cost: '2.083333' });
    expect((await patch(t.id, carton('12', 'jar'), A.clientToken)).status).toBe(403);
    expect((await patch(t.id, { yieldTest: { originalQty: '2', usableQty: '1', unit: 'kg' } }, A.clientToken)).status).toBe(403);
    expect((await patch(t.id, { pieceQty: '1', pieceUnit: 'g' }, A.clientToken)).status).toBe(403);
  });
});

describe('migration 027 on records that already exist', () => {
  it('describes each earlier purchase the new way without moving a figure', async () => {
    const db = createPgliteDatabase();
    try {
      await migrate(db);
      // Put a database back to how 026 left it, with records of each earlier shape, then migrate it.
      await db.execAsOwner(`
        DELETE FROM schema_migrations WHERE name = '027_ingredient_costing.sql';
        ALTER TABLE ingredients DROP COLUMN bought_unit, DROP COLUMN pack_levels, DROP COLUMN piece_qty CASCADE, DROP COLUMN piece_unit CASCADE,
          DROP COLUMN yield_original_qty CASCADE, DROP COLUMN yield_usable_qty CASCADE, DROP COLUMN yield_unit CASCADE, DROP COLUMN usable_std_qty;
        ALTER TABLE ingredient_prices DROP COLUMN purchase_qty, DROP COLUMN bought_unit, DROP COLUMN pack_levels, DROP COLUMN purchased_std_qty, DROP COLUMN yield_pct,
          DROP COLUMN yield_method, DROP COLUMN unit_cost, DROP COLUMN standard_unit, DROP COLUMN previous_price, DROP COLUMN previous_unit_cost, DROP COLUMN previous_standard_unit;
        DROP INDEX ingredient_prices_ingredient;
        INSERT INTO businesses (id, client_name, business_name, contact_email) VALUES ('00000000-0000-4000-8000-000000000001', 'O', 'Old', 'o@x.test');
        INSERT INTO ingredients (business_id, name, category, purchase_unit, pack_count, qty_per_pack, standard_unit, price, custom_unit, custom_unit_qty, custom_unit_content, costing_method, usable_qty, yield_pct, purchased_std_qty, usable_unit_cost)
        SELECT '00000000-0000-4000-8000-000000000001', v.* FROM (VALUES
          ('a loose', 'vegetables', 'kg', 1::numeric, 10::numeric, 'g', 100::numeric, NULL, NULL::numeric, NULL, 'direct_usable', 8000::numeric, 80::numeric, 10000::numeric, 0.0125::numeric),
          ('b bags', 'Staples', 'kg', 2, 25, 'g', 100, 'bag', 25, 'kg', 'standard', NULL, NULL, 50000, 0.002),
          ('c by the tin', NULL, 'tin', 1, 6, 'g', 100, 'Tin', 400, 'g', 'standard', NULL, NULL, 2400, 0.041667),
          ('d packs', NULL, 'g', 50, 210, 'g', 100, NULL, NULL, NULL, 'yield_adjusted', NULL, 50, 10500, 0.019048)) AS v;`);
      await migrate(db);
      const rows = await db.transaction(async (q) => (await q.query('SELECT * FROM ingredients ORDER BY name')).rows as any[]);
      const seen = rows.map((r) => [Number(r.purchase_qty), r.bought_unit, r.pack_levels, r.usable_std_qty === null ? null : Number(r.usable_std_qty), Number(r.usable_unit_cost), r.category]);
      expect(seen).toEqual([
        [10, 'kg', [], 8000, 0.0125, 'Vegetables'],
        [2, 'bag', [{ qty: '25', unit: 'kg' }], null, 0.002, 'Staples'],
        [6, 'tin', [{ qty: '400', unit: 'g' }], null, 0.041667, null],
        [50, 'pack', [{ qty: '210', unit: 'g' }], 5250, 0.019048, null],
      ]);
    } finally { await db.close(); }
  });
});
