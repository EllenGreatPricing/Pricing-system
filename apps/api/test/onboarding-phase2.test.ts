/**
 * Client onboarding, phase 2: recipe information and other direct production costs. A recipe
 * picks its ingredients and packaging from the client's own records, and the pick ends up as a
 * real link to the one ingredient or packaging record, never a retyped name or a second copy.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, teardown, type Harness } from './helpers';
import { PRICE_FOR, buildRefs, planDirectCost, planRecipe, resolveRef } from '../src/lib/onboarding-forms';

let h: Harness;
beforeAll(async () => { h = await setup(); });
afterAll(async () => { await teardown(h); });

async function start(name: string, email: string) {
  const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Ada Obi', businessName: name, contactEmail: email } });
  const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
  const headers = { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! };
  const put = (section: string, payload: object, submit = true) => h.call('PUT', `/v1/onboarding/submissions/${section}`, { headers, body: { payload, submit } });
  const forms = async () => (await h.call('GET', '/v1/onboarding/forms', { headers })).body;
  const url = `/v1/businesses/${b.body.id}`;
  const validateAll = async () => {
    for (const s of (await h.call('GET', `${url}/submissions`, { token: h.superToken })).body.submissions) {
      if (s.status === 'submitted') await h.call('POST', `/v1/submissions/${s.id}/validate`, { token: h.superToken });
    }
  };
  return { id: b.body.id as string, url, headers, put, forms, validateAll };
}

const PROFILE = { businessType: 'Bakery / Pastry Business', operatingModels: ['Takeaway'], country: 'NG', region: 'Lagos', city: 'Ikeja', address: '1 Test Road', currency: 'NGN' };
const INGREDIENTS = { ingredients: [
  { id: 'ing-flour', name: 'Flour', category: 'Flour and Baking Ingredients', purchaseQty: '50', purchaseUnit: 'Kilogram (kg)', price: '60000' },
  { id: 'ing-beef', name: 'Minced beef', category: 'Meat and Poultry', purchaseQty: '5', purchaseUnit: 'Kilogram (kg)', price: '40000' },
  { id: 'ing-oil', name: 'Vegetable oil', category: 'Oils and Fats', purchaseQty: '20', purchaseUnit: 'Litre (L)', price: '50000' },
] };
const PACKAGING = { items: [
  { id: 'pack-bag', name: 'Pie bag', category: 'Paper Bags', purchaseQty: '1', purchaseUnit: 'Pack', price: '5000', unitsInPurchase: '100', usedQty: '1', usedPer: 'Product' },
  { id: 'pack-box', name: 'Carton box', category: 'Food Containers', purchaseQty: '1', purchaseUnit: 'Pack', price: '10000', unitsInPurchase: '50' },
] };
const PIE = {
  id: 'rec-pie', name: 'Meat pie', category: 'Pastries and Baked Products', batchQty: '5kg of dough', outputQty: '30', outputUnit: 'Piece', saleableQty: '28', portionSize: 'one pie',
  sellingPrice: '1500', priceFor: PRICE_FOR.each,
  ingredients: [
    { ingredient: 'Flour', ingredientId: 'ing-flour', qty: '3', unit: 'Kilogram (kg)' },
    { ingredient: 'Minced beef', ingredientId: 'ing-beef', qty: '1500', unit: 'Gram (g)' },
    { ingredient: 'Vegetable oil', ingredientId: 'ing-oil', qty: '2', unit: 'Other', unitOther: 'ladle' },
  ],
  otherPrices: [{ option: 'Box of 6', price: '8000' }],
  packaging: [{ item: 'Pie bag', itemId: 'pack-bag', qty: '1', per: 'Product' }, { item: 'Carton box', itemId: 'pack-box', qty: '2', per: 'Batch' }],
};
const COSTS = { costs: [
  { description: 'Frying hand', category: 'Temporary Production Labour', amount: '3000', product: 'Meat pie', productId: 'rec-pie', frequency: 'one helper per batch', notes: 'Paid in cash' },
  { description: 'Oven gas', category: 'Special Production Costs', amount: '1200', product: 'Meat pie', productId: 'rec-pie' },
] };

describe('the recipe form', () => {
  it('is the form Ellen Great Consulting specified, and asks for no preparation method', async () => {
    const b = await start('Form Bakery', 'form@client.test');
    const forms = (await b.forms()).forms as any[];
    expect(forms.map((f) => f.section)).toEqual(['business_profile', 'ingredients', 'ingredient_yield', 'packaging', 'recipes', 'direct_costs', 'operating_costs', 'sales_history', 'projected_figures']);
    const recipes = forms.find((f) => f.section === 'recipes');
    expect(recipes.note).toContain('You are not required to develop new recipes or change your existing measurements');
    const cols = recipes.fields[0].columns as any[];
    const col = (key: string) => cols.find((c) => c.key === key);
    expect(col('category').options.map((o: any) => o.label)).toEqual(['Main Meals', 'Rice Dishes', 'Soups and Stews', 'Pasta and Noodles', 'Snacks and Small Chops', 'Pastries and Baked Products', 'Sandwiches and Wraps', 'Pizza', 'Burgers', 'Beverages', 'Desserts', 'Other']);
    const line = col('ingredients').columns as any[];
    expect(line.map((c) => c.key)).toEqual(['ingredient', 'qty', 'unit']);
    expect(line[0]).toMatchObject({ type: 'ref', source: 'ingredients', addMissing: true });
    expect(line[2].options.map((o: any) => o.label)).toEqual(['Kilogram (kg)', 'Gram (g)', 'Litre (L)', 'Millilitre (ml)', 'Piece', 'Portion', 'Unit', 'Other']);
    expect(line[2].other).toBe(true);
    expect(col('batchQty').hint).toContain('one pot, one mixing bowl, 5kg of dough or 10 litres of sauce');
    expect(col('sellingPrice')).toMatchObject({ required: true, money: true });
    expect(col('packaging').columns[0]).toMatchObject({ source: 'packaging', addMissing: true });
    expect(JSON.stringify(recipes).toLowerCase()).not.toMatch(/"key":"(method|preparation|instructions)"/);
    const costs = forms.find((f) => f.section === 'direct_costs');
    expect(costs.fields[1].columns.find((c: any) => c.key === 'category').options.map((o: any) => o.label)).toEqual(['Direct Production Labour', 'Temporary Production Labour', 'Special Production Costs', 'Other Direct Costs']);
    expect(costs.fields[1].columns.find((c: any) => c.key === 'product')).toMatchObject({ source: 'recipes', required: true });
  });

  it('offers the client’s own ingredients and packaging, each once, and nobody else’s', async () => {
    const a = await start('Mine Bakery', 'mine@client.test');
    const other = await start('Theirs Bakery', 'theirs@client.test');
    await other.put('ingredients', { ingredients: [{ ...INGREDIENTS.ingredients[0], name: 'Secret spice' }] }, false);
    await h.call('POST', `${other.url}/ingredients`, { token: h.superToken, body: { name: 'Their saffron', purchaseUnit: 'g', qtyPerPack: '10', standardUnit: 'g', price: '9000' } });
    // Already in the Ingredient Master, and typed again by the client: offered once, as the master record.
    const master = await h.call('POST', `${a.url}/ingredients`, { token: h.superToken, body: { name: 'flour', purchaseUnit: 'kg', qtyPerPack: '50', standardUnit: 'g', price: '60000' } });
    await h.call('POST', `${a.url}/ingredients`, { token: h.superToken, body: { name: 'Butter', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '9000' } });
    await a.put('ingredients', INGREDIENTS, false);
    await a.put('packaging', PACKAGING, false);
    const refs = (await a.forms()).refs;
    expect(refs.ingredients.map((o: any) => o.name)).toEqual(['Butter', 'flour', 'Minced beef', 'Vegetable oil']);
    const flour = refs.ingredients.find((o: any) => o.name === 'flour');
    expect(flour).toMatchObject({ value: master.body.ingredient.id, masterId: master.body.ingredient.id });
    expect(flour.ids).toContain('ing-flour');
    expect(refs.packaging.map((o: any) => o.name)).toEqual(['Carton box', 'Pie bag']);
    // What the client said a product normally uses is offered as the starting quantity.
    expect(refs.packaging[1].fill).toEqual({ qty: '1', per: 'Product' });
    expect(JSON.stringify(refs)).not.toMatch(/Secret spice|saffron/);
  });

  it('adds a missing ingredient to the Ingredient information section, where the dropdown then finds it', async () => {
    const b = await start('Missing Bakery', 'missing@client.test');
    await b.put('ingredients', INGREDIENTS); // submitted for review
    const add = (section: string, row: object) => h.call('POST', `/v1/onboarding/submissions/${section}/items`, { headers: b.headers, body: { row } });
    const sugar = { name: 'Sugar', category: 'Flour and Baking Ingredients', purchaseQty: '50', purchaseUnit: 'Kilogram (kg)', price: '70000' };
    expect((await add('ingredients', { ...sugar, name: 'flour' })).body.message).toContain('listed more than once');
    expect((await add('ingredients', { ...sugar, price: '' })).body.message).toContain('Current purchase price is missing');
    const added = await add('ingredients', sugar);
    expect(added.status).toBe(201);
    const forms = await b.forms();
    const section = forms.submissions.find((s: any) => s.section === 'ingredients');
    expect(section.status).toBe('submitted'); // still with the consultant, now with four ingredients
    expect(section.payload.ingredients.map((r: any) => r.name)).toEqual(['Flour', 'Minced beef', 'Vegetable oil', 'Sugar']);
    // The list is with the consultant, so the new entry is an ingredient record at once; the dropdown offers that record, known by the entry's id too.
    const sugarRecord = (await h.call('GET', `${b.url}/ingredients`, { token: h.superToken })).body.items.find((i: any) => i.name === 'Sugar');
    expect(forms.refs.ingredients.find((o: any) => o.name === 'Sugar')).toMatchObject({ value: sugarRecord.id, ids: expect.arrayContaining([added.body.row.id]) });
    // Packaging works the same way, even before that section has been started.
    expect((await add('packaging', PACKAGING.items[0]!)).status).toBe(201);
    expect((await b.forms()).refs.packaging.map((o: any) => o.name)).toEqual(['Pie bag']);
    // Once the consultant has validated the list it is closed to the client.
    await b.validateAll();
    expect((await add('ingredients', { ...sugar, name: 'Salt' })).status).toBe(409);
    expect((await add('recipes', PIE)).status).toBe(400);
  });

  it('checks a recipe before it is submitted', async () => {
    const b = await start('Checks Bakery', 'checks2@client.test');
    await b.put('ingredients', INGREDIENTS, false);
    await b.put('packaging', PACKAGING, false);
    const send = (change: object) => b.put('recipes', { recipes: [{ ...PIE, ...change }] });
    expect((await send({ ingredients: [] })).body.message).toContain('Ingredients: add at least one ingredient');
    expect((await send({ ingredients: [{ ingredient: 'Flour', ingredientId: 'ing-flour', qty: '', unit: 'Kilogram (kg)' }] })).body.message).toContain('Ingredients, line 1: Quantity is missing');
    expect((await send({ ingredients: [PIE.ingredients[0], PIE.ingredients[0]] })).body.message).toContain('"Flour" is listed more than once');
    expect((await send({ ingredients: [{ ingredient: 'Unicorn dust', ingredientId: 'nope', qty: '1', unit: 'Gram (g)' }] })).body.message).toContain('"Unicorn dust" is not in your ingredient list');
    expect((await send({ ingredients: [{ ...PIE.ingredients[0], unit: 'Other', unitOther: '' }] })).body.message).toContain('say what "Other" is');
    expect((await send({ saleableQty: '31' })).body.message).toContain('saleable output cannot be more than the production output');
    expect((await send({ sellingPrice: '' })).body.message).toContain('Current selling price is missing');
    expect((await send({ packaging: [{ item: 'Gold leaf box', qty: '1', per: 'Product' }] })).body.message).toContain('is not in your packaging item list');
    expect((await send({ otherPrices: [{ option: 'Box of 6', price: '' }] })).body.message).toContain('Other sizes or serving options, line 1: Selling price is missing');
    expect((await send({})).status).toBe(200);
    // Packaging and other prices are optional; several products can be listed, each named once.
    expect((await b.put('recipes', { recipes: [PIE, { ...PIE, id: 'rec-roll', name: 'Sausage roll', packaging: [], otherPrices: [] }] })).status).toBe(200);
    expect((await b.put('recipes', { recipes: [PIE, { ...PIE, id: 'rec-2', name: 'meat pie' }] })).body.message).toContain('listed more than once');
  });

  it('takes either a list of direct costs or a plain "we have none"', async () => {
    const b = await start('Costs Bakery', 'costs@client.test');
    await b.put('ingredients', INGREDIENTS, false);
    await b.put('recipes', { recipes: [PIE] }, false);
    expect((await b.put('direct_costs', { costs: [] })).body.message).toContain('tick that you have none');
    expect((await b.put('direct_costs', { none: 'yes', costs: COSTS.costs })).body.message).toContain('Untick it, or remove them');
    expect((await b.put('direct_costs', { costs: [{ ...COSTS.costs[0], category: 'Rent' }] })).body.message).toContain('choose one from the list');
    expect((await b.put('direct_costs', { costs: [{ ...COSTS.costs[0], product: 'Chin chin', productId: '' }] })).body.message).toContain('is not in your product list');
    expect((await b.put('direct_costs', { costs: [{ ...COSTS.costs[0], amount: '0' }] })).body.message).toContain('must be above 0');
    expect((await b.put('direct_costs', COSTS)).status).toBe(200);
    expect((await b.put('direct_costs', { none: 'yes', costs: [] })).status).toBe(200);
  });
});

describe('reading a recipe', () => {
  it('keeps the batch, the output and the price, and spreads a whole-batch price over what is sold', () => {
    const pie = planRecipe(PIE);
    expect(pie.input).toMatchObject({ name: 'Meat pie', category: 'Pastries and Baked Products', expectedOutput: '30', expectedSaleableOutput: '28', outputUnit: 'piece', portionSize: 'one pie', currentPrice: '1500' });
    expect(pie.input!.notes).toBe('From onboarding. Standard batch: 5kg of dough. Other selling prices: Box of 6 8000.');
    expect(pie.lines).toEqual([
      { id: 'ing-flour', name: 'Flour', qty: '3', unit: 'kg', unitLabel: 'Kilogram (kg)' }, { id: 'ing-beef', name: 'Minced beef', qty: '1500', unit: 'g', unitLabel: 'Gram (g)' },
      { id: 'ing-oil', name: 'Vegetable oil', qty: '2', unit: 'ladle', unitLabel: 'ladle' },
    ]);
    expect(pie.packaging).toEqual([{ id: 'pack-bag', name: 'Pie bag', qty: '1', per: 'product' }, { id: 'pack-box', name: 'Carton box', qty: '2', per: 'batch' }]);
    const tray = planRecipe({ ...PIE, sellingPrice: '42000', priceFor: PRICE_FOR.batch, otherPrices: [] });
    expect(tray.input!.currentPrice).toBe('1500'); // 42,000 ÷ 28 saleable
    expect(tray.attention[0]).toContain('for the whole batch');
    expect(planRecipe({ name: 'Old entry', sellingPrice: '900' }).problem).toContain('expected production output is missing');
  });
  it('reads a direct cost as labour or another direct cost, never an operating expense', () => {
    expect(planDirectCost(COSTS.costs[0]!).input).toEqual({ kind: 'labour', amount: '3000', description: 'Frying hand (Temporary Production Labour; one helper per batch)' });
    expect(planDirectCost(COSTS.costs[1]!).input).toMatchObject({ kind: 'other', description: 'Oven gas (Special Production Costs)' });
    expect(planDirectCost({ description: 'Helper', category: 'Other Direct Costs' }).problem).toContain('amount is missing');
  });
  it('finds a picked record by its id even after it is renamed, and by name when it has no id', () => {
    const refs = buildRefs({ ingredients: { ingredients: [{ id: 'ing-flour', name: 'Bread flour' }, { name: 'Salt' }] } }, { ingredients: [], packaging: [], recipes: [] });
    expect(resolveRef(refs.ingredients, 'ing-flour', 'Flour')?.name).toBe('Bread flour');
    expect(resolveRef(refs.ingredients, '', 'salt')?.name).toBe('Salt');
    expect(resolveRef(refs.ingredients, 'gone', 'Pepper')).toBeNull();
  });
});

describe('validated recipes reach the existing records', () => {
  it('builds each product from the one ingredient and packaging record it picked, with its direct costs', async () => {
    const b = await start('Carry Bakery', 'carry2@client.test');
    await b.put('business_profile', PROFILE);
    await b.put('ingredients', INGREDIENTS);
    await b.put('ingredient_yield', { yields: [] });
    await b.put('packaging', PACKAGING);
    await b.put('recipes', { recipes: [PIE] });
    await b.put('direct_costs', COSTS);

    const review = await h.call('GET', `${b.url}/submissions`, { token: h.superToken });
    expect(review.body.reviewNotes.recipes).toEqual([expect.objectContaining({ item: 'Meat pie', note: expect.stringContaining('Box of 6 at 8000') })]);
    expect(review.body.reviewNotes.direct_costs.map((n: any) => n.item)).toEqual(['Classify each cost', 'Frying hand']);

    // Phase 2A: everything submitted is in its module already; validating changes none of it.
    const sub = (section: string) => review.body.submissions.find((s: any) => s.section === section).id;
    for (const s of ['business_profile', 'ingredients', 'ingredient_yield', 'packaging', 'recipes']) await h.call('POST', `/v1/submissions/${sub(s)}/validate`, { token: h.superToken });
    const first = await h.call('POST', `${b.url}/onboarding-import`, { token: h.superToken });
    expect(first.body.created).toMatchObject({ ingredients: 3, packaging: 2, products: 1, recipeLines: 2, packagingLines: 2, directCosts: 2 });
    expect(first.body.changes).toEqual({ added: [], updated: [], removed: [] });
    expect(first.body.skipped.map((s: any) => s.reason)).toEqual([
      expect.stringContaining('“Vegetable oil” is measured in ladle'), expect.stringContaining('Also sold as Box of 6 at 8000'),
    ]);

    const recipes = (await h.call('GET', `${b.url}/recipes`, { token: h.superToken })).body.items;
    expect(recipes).toHaveLength(1);
    const pie = (await h.call('GET', `/v1/recipes/${recipes[0].id}`, { token: h.superToken })).body;
    expect(pie).toMatchObject({ name: 'Meat pie', category: 'Pastries and Baked Products', expected_output: '30.000000', expected_saleable_output: '28.000000', output_unit: 'piece', portion_size: 'one pie' });
    expect(pie.notes).toContain('Standard batch: 5kg of dough');
    const ingredients = (await h.call('GET', `${b.url}/ingredients`, { token: h.superToken })).body.items as any[];
    expect(ingredients).toHaveLength(3); // nothing duplicated by the recipe
    const idOf = (name: string) => ingredients.find((i) => i.name === name).id;
    expect(pie.lines.map((l: any) => [l.ingredient_id, l.qty, l.unit, l.line_cost])).toEqual([
      [idOf('Flour'), '3.000000', 'kg', '3600.0000'], [idOf('Minced beef'), '1500.000000', 'g', '12000.0000'],
    ]);
    const packs = (await h.call('GET', `${b.url}/packaging-items`, { token: h.superToken })).body.items as any[];
    const packaging = pie.directCosts.filter((d: any) => d.kind === 'packaging');
    // One bag for each pie sold is 28 for the batch; two boxes for the batch stay two.
    expect(packaging.map((d: any) => [d.description, d.qty, d.packaging_item_id])).toEqual([
      ['Carton box', '2.000000', packs.find((p) => p.name === 'Carton box').id], ['Pie bag', '28.000000', packs.find((p) => p.name === 'Pie bag').id],
    ]);
    expect(pie.pricing).toMatchObject({ current_price: '1500.0000' });
    expect(pie.packaging_cost).toBe('1800.0000'); // 28 × 50 + 2 × 200

    // Direct costs are on the same product.
    await h.call('POST', `/v1/submissions/${sub('direct_costs')}/validate`, { token: h.superToken });
    const after = (await h.call('GET', `/v1/recipes/${recipes[0].id}`, { token: h.superToken })).body;
    expect(after).toMatchObject({ labour_cost: '3000.0000', other_cost: '1200.0000', batch_direct_cost: '21600.0000' }); // 15,600 + 1,800 + 3,000 + 1,200
    expect(after.directCosts.find((d: any) => d.kind === 'labour').description).toBe('Frying hand (Temporary Production Labour; one helper per batch)');
    expect(after.notes).toContain('Client note on “Frying hand”: Paid in cash');
    // They are costs of the product, not operating expenses.
    expect((await h.call('GET', `${b.url}/expenses`, { token: h.superToken })).body.items).toHaveLength(0);
  });

  it('a recipe given before its ingredients gains its lines when they arrive', async () => {
    const b = await start('Late Bakery', 'late@client.test');
    // The team enters the recipe for the client before the ingredient list is in.
    expect((await h.call('PUT', `${b.url}/submissions/recipes`, { token: h.superToken, body: { payload: { recipes: [{ ...PIE, packaging: [], otherPrices: [] }] } } })).status).toBe(200);
    const recipe = async () => {
      const r = (await h.call('GET', `${b.url}/recipes`, { token: h.superToken })).body.items[0];
      return (await h.call('GET', `/v1/recipes/${r.id}`, { token: h.superToken })).body;
    };
    expect((await recipe()).lines).toEqual([]);
    const notes = (await h.call('GET', `${b.url}/submissions`, { token: h.superToken })).body.sync.recipes.notes.map((n: any) => n.note).join(' ');
    expect(notes).toContain('Ingredient “Flour” is not in the workspace');
    await b.put('ingredients', INGREDIENTS);
    expect((await recipe()).lines.map((l: any) => l.ingredient_name)).toEqual(['Flour', 'Minced beef']);
    expect((await h.call('GET', `${b.url}/recipes`, { token: h.superToken })).body.items).toHaveLength(1);
  });

  it('ties a recipe line to an ingredient that was renamed after the client picked it', async () => {
    const b = await start('Rename Bakery', 'rename@client.test');
    await b.put('ingredients', INGREDIENTS);
    await b.put('packaging', { items: [] });
    await b.put('recipes', { recipes: [{ ...PIE, packaging: [], otherPrices: [], ingredients: [PIE.ingredients[0]] }] });
    // The client then corrects the name in their ingredient list; the recipe still says "Flour".
    await b.put('ingredients', { ingredients: [{ ...INGREDIENTS.ingredients[0], name: 'Bread flour' }, ...INGREDIENTS.ingredients.slice(1)] });
    expect((await h.call('GET', `${b.url}/submissions`, { token: h.superToken })).body.reviewNotes.recipes).toEqual([]);
    await b.validateAll();
    const imp = await h.call('POST', `${b.url}/onboarding-import`, { token: h.superToken });
    expect(imp.body.created).toMatchObject({ ingredients: 3, products: 1, recipeLines: 1 });
    expect(imp.body.skipped).toEqual([]);
    const recipe = (await h.call('GET', `${b.url}/recipes`, { token: h.superToken })).body.items[0];
    expect((await h.call('GET', `/v1/recipes/${recipe.id}`, { token: h.superToken })).body.lines[0].ingredient_name).toBe('Bread flour');
  });
});
