/**
 * Local demo data, created through the real API (so every rule and recalculation applies).
 * Usage (from apps/api): DATABASE_URL=pglite:./.pgdata npm run seed:demo
 * Never run against staging or production.
 */
import { loadConfig } from '../config';
import { openDatabase } from '../db/index';
import { migrate } from '../db/migrate';
import { seedSuperAdmin } from '../db/seed';
import { buildApp } from '../app';
import { OutboxMailer } from '../lib/mailer';
import { currentTotp } from '../auth/totp';

const PASSWORD = 'Demo-password-2026';
const OWNER = 'owner@demo.test';
const CLIENT = 'amaka@mamaput.test';

const cfg = loadConfig();
if (cfg.NODE_ENV === 'production' || !cfg.DATABASE_URL.startsWith('pglite:')) {
  console.error('seed:demo only runs against a local PGlite database.');
  process.exit(1);
}
const db = await openDatabase(cfg);
await migrate(db);
const mailer = new OutboxMailer();
const { app } = await buildApp({ config: cfg, db, mailer });

async function call(method: string, url: string, opts: { token?: string; body?: unknown; headers?: Record<string, string>; csv?: string } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.csv) headers['content-type'] = 'text/csv';
  const res = await app.inject({ method: method as 'GET', url, headers, payload: opts.csv ?? (opts.body as object | undefined) });
  const body = res.body ? JSON.parse(res.body) : null;
  if (res.statusCode >= 400) throw new Error(`${method} ${url} → ${res.statusCode} ${res.body}`);
  return body;
}
const tokenFor = (email: string) => /token=([\w-]+)/.exec([...mailer.outbox].reverse().find((m) => m.to === email && m.text.includes('token='))!.text)![1]!;

try {
  await seedSuperAdmin(db, OWNER, 'Ellen Okafor', PASSWORD);
} catch {
  console.error('Demo data already exists. Delete the .pgdata folder to start again.');
  process.exit(1);
}

const login = await call('POST', '/v1/auth/staff/login', { body: { email: OWNER, password: PASSWORD } });
const secret = login.secret as string;
const t = (await call('POST', '/v1/auth/staff/2fa', { body: { challengeToken: login.challengeToken, code: currentTotp(secret) } })).accessToken as string;

// A consultant, assigned below.
await call('POST', '/v1/staff', { token: t, body: { email: 'tunde@ellengreat.test', fullName: 'Tunde Bakare', role: 'consultant' } });
await call('POST', '/v1/auth/password/reset', { body: { token: tokenFor('tunde@ellengreat.test'), password: PASSWORD } });
const consultantId = (await call('GET', '/v1/staff/directory', { token: t })).items.find((s: any) => s.role === 'consultant').id;

// Business through onboarding to an active workspace.
const biz = await call('POST', '/v1/businesses', { token: t, body: { clientName: 'Amaka Eze', businessName: 'Mama Put Kitchen', contactEmail: CLIENT, contactPhone: '0803 000 0000', internalNotes: 'Price-sensitive; prefers WhatsApp follow-ups.' } });
const B = `/v1/businesses/${biz.id}`;
await call('PUT', `${B}/assignment`, { token: t, body: { consultantId } });
const link = await call('POST', `${B}/onboarding-link`, { token: t });
const onb = { 'x-onboarding-token': link.url.split('/onboard/')[1]! };
const payloads: Record<string, unknown> = {
  business_profile: { businessType: 'Restaurant', operatingModels: ['Dine-in', 'Takeaway', 'Delivery'], country: 'NG', region: 'Lagos', city: 'Ikeja', address: '14 Allen Avenue', currency: 'NGN' },
  ingredients: { ingredients: [{ name: 'Long grain rice', category: 'Grains and Cereals', purchaseQty: '1', purchaseUnit: 'Bag', packSizeQty: '50', packSizeUnit: 'Kilogram (kg)', price: '92000' }] },
  ingredient_yield: { yields: [] },
  packaging: { items: [{ name: 'Takeaway pack', category: 'Takeaway Packs', purchaseQty: '1', purchaseUnit: 'Carton', packSize: '200', price: '30000', unitsInPurchase: '200', usedQty: '1', usedPer: 'Product' }] },
  recipes: { recipes: [{
    name: 'Jollof rice with chicken', category: 'Rice Dishes', ingredients: [{ ingredient: 'Long grain rice', qty: '3', unit: 'Kilogram (kg)' }], batchQty: 'one large pot',
    outputQty: '20', outputUnit: 'Portion', saleableQty: '19', portionSize: '1 plate', sellingPrice: '4500', priceFor: 'One portion', packaging: [{ item: 'Takeaway pack', qty: '1', per: 'Product' }],
  }] },
  direct_costs: { none: 'yes', costs: [] },
  // The demo's expenses and sales are entered through the workspace further down.
  operating_costs: { none: 'yes', expenses: [], projected: [] },
  sales_history: { none: 'yes', productSales: [] },
  projected_figures: { figures: [] },
};
for (const [section, payload] of Object.entries(payloads)) {
  await call('PUT', `/v1/onboarding/submissions/${section}`, { headers: onb, body: { payload, submit: true } });
}
for (const s of (await call('GET', `${B}/submissions`, { token: t })).submissions) await call('POST', `/v1/submissions/${s.id}/validate`, { token: t });
await call('PUT', `${B}/licence`, { token: t, body: { startsOn: new Date().toISOString().slice(0, 10), expiresOn: new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10), status: 'active', note: 'First year' } });
await call('POST', `${B}/activate`, { token: t });
await call('POST', '/v1/auth/password/reset', { body: { token: tokenFor(CLIENT), password: PASSWORD } });

// Ingredients.
const ing: Record<string, string> = {};
const add = async (key: string, body: object) => { ing[key] = (await call('POST', `${B}/ingredients`, { token: t, body })).ingredient.id; };
// The rice is already an ingredient record: it came from the client's onboarding (phase 2A), so it is not added again.
const fromOnboarding = async (path: string, name: string) => (await call('GET', `${B}/${path}`, { token: t })).items.find((x: any) => x.name === name);
ing.rice = (await fromOnboarding('ingredients', 'Long grain rice')).id;
// The rest stand in for records made before onboarding fed the modules; a team adds new ones in the client's onboarding.
await add('oil', { name: 'Vegetable oil', category: 'Oils and Fats', purchase: { qty: '1', unit: 'carton', contains: [{ qty: '4', unit: 'container' }, { qty: '5', unit: 'l' }] }, standardUnit: 'l', price: '52000', supplier: 'Mile 12 market' });
await add('chicken', { name: 'Chicken (whole)', category: 'Meat and Poultry', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '6500', usableQty: '700', yieldMethod: 'measured' });
await add('beef', { name: 'Beef (suya cut)', category: 'Meat and Poultry', purchase: { qty: '10', unit: 'kg' }, standardUnit: 'g', price: '90000', yieldTest: { originalQty: '10', usableQty: '8', unit: 'kg' } });
await add('goat', { name: 'Goat meat', category: 'Meat and Poultry', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '10500', yieldPct: '75', yieldMethod: 'estimated' });
await add('tomato', { name: 'Tomato paste', category: 'Sauces and Condiments', purchase: { qty: '1', unit: 'carton', contains: [{ qty: '50', unit: 'tin' }, { qty: '210', unit: 'g' }] }, standardUnit: 'g', price: '36000' });
await add('pepper', { name: 'Scotch bonnet pepper', category: 'Vegetables', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '3000', yieldPct: '90', yieldMethod: 'estimated' });
await add('onion', { name: 'Onions', category: 'Vegetables', purchaseUnit: 'kg', qtyPerPack: '10', standardUnit: 'g', price: '15000', yieldPct: '85', yieldMethod: 'estimated' });
await add('suya', { name: 'Suya spice (yaji)', category: 'Seasonings and Spices', purchaseUnit: 'kg', qtyPerPack: '1', standardUnit: 'g', price: '8000' });

// Recipes.
const recipe = async (body: object) => (await call('POST', `${B}/recipes`, { token: t, body })).recipe.id as string;
// The jollof is already a product, made from the client's Recipe Information: the team completes its costing here.
const given = await fromOnboarding('recipes', 'Jollof rice with chicken');
const complete = async (body: object) => (await call('PATCH', `/v1/recipes/${given.id}`, { token: t, body: { ...body, rowVersion: given.row_version } })).recipe.id as string;
const jollof = await complete({
  name: 'Jollof rice with chicken', category: 'Rice Dishes', batchSize: '3', batchUnit: 'kg', expectedOutput: '10', productionUnit: 'kg', expectedSaleableOutput: '19', portionQty: '500', portionUnit: 'g',
  lines: [
    { ingredientId: ing.rice, qty: '3', unit: 'kg' }, { ingredientId: ing.oil, qty: '600', unit: 'ml' }, { ingredientId: ing.tomato, qty: '840', unit: 'g' },
    { ingredientId: ing.pepper, qty: '300', unit: 'g' }, { ingredientId: ing.onion, qty: '800', unit: 'g' }, { ingredientId: ing.chicken, qty: '4', unit: 'kg' },
  ],
  directCosts: [{ kind: 'packaging', description: 'Takeaway pack', qty: '20', unitCost: '150' }, { kind: 'labour', description: 'Cook time', qty: '3', unitCost: '2500' }, { kind: 'other', description: 'Gas', qty: '1', unitCost: '3000' }],
});
const suya = await recipe({
  name: 'Suya platter', category: 'Snacks and Small Chops', batchSize: '1', batchUnit: 'platter', expectedOutput: '1', productionUnit: 'platter', expectedSaleableOutput: '1', outputUnit: 'platter', portionQty: '300', portionUnit: 'g',
  lines: [{ ingredientId: ing.beef, qty: '300', unit: 'g' }, { ingredientId: ing.suya, qty: '25', unit: 'g' }, { ingredientId: ing.onion, qty: '60', unit: 'g' }],
  directCosts: [{ kind: 'packaging', description: 'Foil and paper', qty: '1', unitCost: '200' }, { kind: 'labour', description: 'Grill time', qty: '1', unitCost: '500' }, { kind: 'other', description: 'Charcoal', qty: '1', unitCost: '350' }],
});
const soup = await recipe({
  name: 'Goat meat pepper soup', category: 'Soups and Stews', batchSize: '1', batchUnit: 'pot', expectedOutput: '12', productionUnit: 'bowl', expectedSaleableOutput: '12', outputUnit: 'bowl', portionSize: '1 bowl',
  lines: [{ ingredientId: ing.goat, qty: '2.5', unit: 'kg' }, { ingredientId: ing.pepper, qty: '200', unit: 'g' }, { ingredientId: ing.onion, qty: '400', unit: 'g' }],
  directCosts: [{ kind: 'labour', description: 'Cook time', qty: '2', unitCost: '2500' }, { kind: 'other', description: 'Gas', qty: '1', unitCost: '2000' }],
});

// Overhead: three months of revenue and overhead, then the rate.
for (const [period, revenue] of [['2026-09', '6100000'], ['2026-10', '6400000'], ['2026-11', '6500000']]) {
  await call('PUT', `${B}/revenue/${period}`, { token: t, body: { revenue } });
  for (const [description, amount, behaviour] of [['Rent', '450000', 'fixed'], ['Diesel', '380000', 'variable'], ['Salaries (front of house)', '520000', 'fixed'], ['Cleaning and sundries', '60000', 'variable']]) {
    await call('POST', `${B}/expenses`, { token: t, body: { description, amount, period, classification: 'overhead', costBehaviour: behaviour } });
  }
}
const rate = await call('POST', `${B}/overhead-rate/calculate`, { token: t, body: { fromPeriod: '2026-09', toPeriod: '2026-11' } });
await call('POST', `${B}/overhead-rate/approve`, { token: t, body: { overheadRateId: rate.overheadRate.id } });

// Pricing: current menu prices, one of which is below cost.
// The jollof already has a pricing record, holding the selling price the client gave at onboarding.
const jollofPricing = (await call('GET', `/v1/recipes/${jollof}`, { token: t })).pricing;
await call('PUT', `/v1/recipes/${jollof}/pricing`, { token: t, body: { targetMargin: '0.25', roundingStep: '100', roundingMode: 'up', currentPrice: '4500', evaluatedPriceType: 'rounded', rowVersion: jollofPricing.row_version } });
await call('PUT', `/v1/recipes/${suya}/pricing`, { token: t, body: { targetMargin: '0.25', roundingStep: '100', roundingMode: 'up', currentPrice: '6000', evaluatedPriceType: 'current' } });
await call('PUT', `/v1/recipes/${soup}/pricing`, { token: t, body: { targetMargin: '0.2', roundingStep: '50', roundingMode: 'nearest', currentPrice: '3500', evaluatedPriceType: 'current' } });

for (const [competitor, price] of [['Item 7 Lekki', '6500'], ['Suya Spot Ikeja', '5500'], ['Glover Court Suya', '7000']]) {
  await call('POST', `/v1/recipes/${suya}/competitors`, { token: t, body: { product: 'Beef suya (300 g)', competitor, price, observedOn: '2026-11-20', source: 'Visited' } });
}

// November sales, reviewed.
await call('POST', `${B}/sales/import`, { token: t, csv: 'period,product,qty_sold,revenue\n2026-11,Jollof rice with chicken,820,3690000\n2026-11,Suya platter,310,1860000\n2026-11,Goat meat pepper soup,270,945000\n2026-11,Zobo drink,400,200000\n' });
for (const s of (await call('GET', `${B}/sales?period=2026-11`, { token: t })).items.filter((x: any) => x.matched)) {
  await call('PATCH', `/v1/sales/${s.id}`, { token: t, body: { rowVersion: s.row_version, reviewed: true } });
}

// The salaries in overhead are front of house; the cooks' time is on the recipes. Each costing is
// approved with that said, as spec 2.3.4 asks, so the report below has no open labour question.
for (const id of [jollof, suya, soup]) {
  await call('POST', `/v1/recipes/${id}/approve`, { token: t, body: { confirmLabourNotInOverhead: true, labourNote: 'Overhead salaries are front-of-house staff; kitchen time is costed on the recipe.' } });
}

// A released report.
const rep = await call('POST', '/v1/reports', { token: t, body: { businessId: biz.id, type: 'costing', title: 'Menu costing, December 2026' } });
await call('POST', `/v1/reports/${rep.id}/submit`, { token: t });
await call('POST', `/v1/reports/${rep.id}/approve`, { token: t });
await call('POST', `/v1/reports/${rep.id}/release`, { token: t });

// A second business part-way through onboarding, to show the client's side of it: everything up
// to its recipes and direct costs is in, and the phase 3 sections are next. Operating expenses
// has a draft with an actual and a projected expense; sales and projected figures are untouched.
const monthsAgo = (n: number) => { const d = new Date(); const t = d.getFullYear() * 12 + d.getMonth() - n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
const bakery = await call('POST', '/v1/businesses', { token: t, body: { clientName: 'Chidi Nwosu', businessName: 'Sweet Crumbs Bakery', contactEmail: 'chidi@sweetcrumbs.test', contactPhone: '0805 222 3333' } });
await call('PUT', `/v1/businesses/${bakery.id}/assignment`, { token: t, body: { consultantId } });
// Ten days for onboarding, counted from Get Started, and a delivery date four weeks out.
await call('PUT', `/v1/businesses/${bakery.id}/timeframe`, { token: t, body: { onboardingDays: 10, deliveryDueOn: new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10), clientNote: null } });
const bakeryLink = await call('POST', `/v1/businesses/${bakery.id}/onboarding-link`, { token: t });
const bakes = { 'x-onboarding-token': bakeryLink.url.split('/onboard/')[1]! };
await call('POST', '/v1/onboarding/start', { headers: bakes, body: {} });
const item = (id: string, row: object) => ({ id, ...row });
const bakery1: Record<string, unknown> = {
  business_profile: { businessType: 'Bakery / Pastry Business', operatingModels: ['Takeaway', 'Pre-orders'], country: 'NG', region: 'Lagos', city: 'Surulere', address: '8 Adeniran Ogunsanya Street', currency: 'NGN' },
  ingredients: { ingredients: [
    item('ing-flour', { name: 'Flour', category: 'Flour and Baking Ingredients', purchaseQty: '1', purchaseUnit: 'Bag', packSizeQty: '50', packSizeUnit: 'Kilogram (kg)', price: '68000' }),
    item('ing-butter', { name: 'Butter', category: 'Dairy and Eggs', purchaseQty: '10', purchaseUnit: 'Kilogram (kg)', price: '85000' }),
    item('ing-sugar', { name: 'Sugar', category: 'Flour and Baking Ingredients', purchaseQty: '1', purchaseUnit: 'Bag', packSizeQty: '50', packSizeUnit: 'Kilogram (kg)', price: '82000' }),
    item('ing-eggs', { name: 'Eggs', category: 'Dairy and Eggs', purchaseQty: '30', purchaseUnit: 'Piece', price: '6000' }),
    item('ing-beef', { name: 'Minced beef', category: 'Meat and Poultry', purchaseQty: '5', purchaseUnit: 'Kilogram (kg)', price: '42500' }),
  ] },
  ingredient_yield: { yields: [] },
  packaging: { items: [
    item('pack-bag', { name: 'Pie paper bag', category: 'Paper Bags', purchaseQty: '1', purchaseUnit: 'Pack', packSize: '100', price: '4500', unitsInPurchase: '100', usedQty: '1', usedPer: 'Product' }),
    item('pack-box', { name: 'Cake box (8 inch)', category: 'Food Containers', purchaseQty: '1', purchaseUnit: 'Bundle', packSize: '25', price: '15000', unitsInPurchase: '25', usedQty: '1', usedPer: 'Product' }),
  ] },
  recipes: { recipes: [
    item('rec-pie', {
      name: 'Meat pie', category: 'Pastries and Baked Products', batchQty: '5kg of dough', outputQty: '30', outputUnit: 'Piece', saleableQty: '28', portionSize: 'one pie',
      sellingPrice: '1500', priceFor: 'One piece or unit',
      ingredients: [{ ingredient: 'Flour', ingredientId: 'ing-flour', qty: '3', unit: 'Kilogram (kg)' }, { ingredient: 'Butter', ingredientId: 'ing-butter', qty: '1', unit: 'Kilogram (kg)' }, { ingredient: 'Minced beef', ingredientId: 'ing-beef', qty: '1500', unit: 'Gram (g)' }],
      packaging: [{ item: 'Pie paper bag', itemId: 'pack-bag', qty: '1', per: 'Product' }],
    }),
    item('rec-cake', {
      name: 'Vanilla sponge cake (8 inch)', category: 'Pastries and Baked Products', batchQty: 'one mixing bowl', outputQty: '4', outputUnit: 'Piece', saleableQty: '4', portionSize: 'one cake',
      sellingPrice: '18000', priceFor: 'One piece or unit',
      ingredients: [{ ingredient: 'Flour', ingredientId: 'ing-flour', qty: '2', unit: 'Kilogram (kg)' }, { ingredient: 'Sugar', ingredientId: 'ing-sugar', qty: '1.5', unit: 'Kilogram (kg)' }, { ingredient: 'Eggs', ingredientId: 'ing-eggs', qty: '24', unit: 'Piece' }],
      packaging: [{ item: 'Cake box (8 inch)', itemId: 'pack-box', qty: '1', per: 'Product' }],
    }),
  ] },
  direct_costs: { none: 'yes', costs: [] },
};
for (const [section, payload] of Object.entries(bakery1)) {
  await call('PUT', `/v1/onboarding/submissions/${section}`, { headers: bakes, body: { payload, submit: true } });
}
await call('PUT', '/v1/onboarding/submissions/operating_costs', { headers: bakes, body: { submit: false, payload: {
  expenses: [
    { category: 'Rent', description: 'Shop rent', amount: '1800000', frequency: 'Annually', period: monthsAgo(3), notes: 'Paid once a year' },
    { category: 'Staff Salaries', description: 'Sales assistant', amount: '85000', frequency: 'Monthly', period: monthsAgo(3) },
  ],
  projected: [{ category: 'Equipment Expenses', description: 'Second oven lease', amount: '90000', frequency: 'Quarterly', period: monthsAgo(-2), notes: 'Starts when the new oven arrives' }],
} } });

console.log(`
Demo data ready.

Staff (Super Admin):  ${OWNER} / ${PASSWORD}
  Two-step key for your authenticator app: ${secret}
Operator:            tunde@ellengreat.test / ${PASSWORD} (enrols two-step at first sign-in)
Client:              ${CLIENT} / ${PASSWORD}

Onboarding link for Sweet Crumbs Bakery (everything up to its recipes is sent; Operating Expenses has a draft, then Product Sales Information and Projected Sales; the 10-day countdown is running):
  ${bakeryLink.url}
`);
await app.close();
await db.close();
