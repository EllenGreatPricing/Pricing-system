/**
 * Client onboarding, phase 1: business profile, ingredients, ingredient yield and packaging.
 * What the client enters through their own link lands on the one existing business record and
 * in the existing ingredient and packaging records, never in a second copy.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answers, setup, teardown, type Harness } from './helpers';
import { planIngredient, planPackaging, planYield, YIELD } from '../src/lib/onboarding-forms';

let h: Harness;
beforeAll(async () => { h = await setup(); });
afterAll(async () => { await teardown(h); });

async function start(name: string, email: string) {
  const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Ada Obi', businessName: name, contactEmail: email, contactPhone: '0800 000 0000' } });
  const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
  const headers = { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! };
  const put = (section: string, payload: object, submit = true) => h.call('PUT', `/v1/onboarding/submissions/${section}`, { headers, body: { payload, submit } });
  return { id: b.body.id as string, url: `/v1/businesses/${b.body.id}`, headers, put };
}

const PROFILE = {
  businessType: 'Other', businessTypeOther: 'Suya spot', operatingModels: ['Takeaway', 'Delivery', 'Other'], operatingModelsOther: 'Office lunch rounds',
  country: 'GH', region: 'Greater Accra', city: 'Accra', address: '12 Oxford Street, Osu', currency: 'GHS',
};
const INGREDIENTS = { ingredients: [
  { name: 'Rice', category: 'Grains and Cereals', purchaseQty: '2', purchaseUnit: 'Bag', packSizeQty: '25', packSizeUnit: 'Kilogram (kg)', price: '100000' },
  { name: 'Vegetable oil', category: 'Oils and Fats', purchaseQty: '20', purchaseUnit: 'Litre (L)', price: '52000' },
  { name: 'Whole chicken', category: 'Meat and Poultry', purchaseQty: '10', purchaseUnit: 'Kilogram (kg)', price: '65000' },
  { name: 'Onions', category: 'Vegetables', purchaseQty: '1', purchaseUnit: 'Bag', price: '15000' },
  { name: 'Plantain', category: 'Other', categoryOther: 'Staples', purchaseQty: '40', purchaseUnit: 'Piece', price: '8000' },
] };
const YIELDS = { yields: [
  { ingredient: 'Whole chicken', response: YIELD.actual, originalQty: '10', originalUnit: 'Kilogram (kg)', usableQty: '7000', usableUnit: 'Gram (g)', notes: 'Weighed last week' },
  { ingredient: 'Plantain', response: YIELD.unavailable },
  { ingredient: 'Rice', response: YIELD.notApplicable },
] };
const PACKAGING = { items: [
  { name: '750 ml bowl', category: 'Food Containers', purchaseQty: '2', purchaseUnit: 'Carton', packSize: '500', price: '90000', unitsInPurchase: '1000', usedQty: '1', usedPer: 'Product' },
] };

describe('the onboarding link opens on the client’s own business record', () => {
  it('shows what is already held, and the form with its choices and notes', async () => {
    const b = await start('Profile Kitchen', 'profile@client.test');
    const forms = await h.call('GET', '/v1/onboarding/forms', { headers: b.headers });
    expect(forms.status).toBe(200);
    expect(forms.body.business).toMatchObject({ businessName: 'Profile Kitchen', clientName: 'Ada Obi', contactEmail: 'profile@client.test', contactPhone: '0800 000 0000' });
    // The costing currency on record is offered as the starting answer.
    expect(forms.body.prefill.business_profile).toMatchObject({ currency: 'NGN', country: '' });
    expect(forms.body.forms.slice(0, 4).map((f: any) => f.section)).toEqual(['business_profile', 'ingredients', 'ingredient_yield', 'packaging']);
    const profile = forms.body.forms[0].fields;
    expect(profile.find((f: any) => f.key === 'businessType').options.map((o: any) => o.label)).toContain('Quick Service Restaurant (QSR)');
    expect(profile.find((f: any) => f.key === 'operatingModels').type).toBe('multiselect');
    expect(profile.find((f: any) => f.key === 'currency').options[0]).toEqual({ value: 'NGN', label: 'Nigerian Naira (NGN / ₦)' });
    expect(forms.body.regions.NG).toContain('Lagos');
    const cols = forms.body.forms[1].fields[0].columns;
    expect(cols.find((c: any) => c.key === 'purchaseQty').hint).toBe('Enter the quantity normally purchased at a time, for example, 5, 10 or 25.');
    expect(forms.body.forms[2].note).toContain('You do not need to complete this section for every ingredient');
  });

  it('saves progress as a draft and gives it back on the next visit', async () => {
    const b = await start('Draft Kitchen', 'draft@client.test');
    expect((await b.put('business_profile', { businessType: 'Bakery / Pastry Business', currency: 'USD' }, false)).status).toBe(200);
    const again = await h.call('GET', '/v1/onboarding/forms', { headers: b.headers });
    expect(again.body.submissions[0]).toMatchObject({ section: 'business_profile', status: 'pending', payload: { businessType: 'Bakery / Pastry Business' } });
    expect(again.body.currency).toBe('USD'); // prices in the form are now labelled in the chosen currency
  });

  it('never shows one client another client’s answers', async () => {
    const a = await start('Tenant A', 'tenant-a@client.test');
    const b = await start('Tenant B', 'tenant-b@client.test');
    await a.put('ingredients', INGREDIENTS, false);
    const seen = await h.call('GET', '/v1/onboarding/forms', { headers: b.headers });
    expect(seen.body.businessName).toBe('Tenant B');
    expect(seen.body.submissions).toEqual([]);
  });
});

describe('what a section needs before it can be submitted', () => {
  it('asks for "Other" to be spelled out, and for choices from the list', async () => {
    const b = await start('Checks Kitchen', 'checks@client.test');
    expect((await b.put('business_profile', { ...PROFILE, businessTypeOther: '' })).body.message).toContain('say what "Other" is');
    expect((await b.put('business_profile', { ...PROFILE, operatingModels: [] })).body.fields).toHaveProperty('operatingModels');
    expect((await b.put('business_profile', { ...PROFILE, country: 'Narnia' })).body.fields).toHaveProperty('country');
    // "Other" currency is a pick from the full list of currencies, not free text.
    expect((await b.put('business_profile', { ...PROFILE, currency: 'Other', currencyOther: 'Cowries' })).status).toBe(400);
    expect((await b.put('business_profile', { ...PROFILE, currency: 'Other', currencyOther: 'RWF' })).status).toBe(200);
  });

  it('checks each ingredient and packaging row, and does not ask for a yield on every ingredient', async () => {
    const b = await start('Rows Kitchen', 'rows@client.test');
    const one = INGREDIENTS.ingredients[0]!;
    expect((await b.put('ingredients', { ingredients: [{ ...one, category: '' }] })).body.message).toContain('Ingredient category is missing');
    expect((await b.put('ingredients', { ingredients: [{ ...one, purchaseQty: '0' }] })).body.message).toContain('must be above 0');
    expect((await b.put('ingredients', { ingredients: [one, { ...one, name: 'rice' }] })).body.message).toContain('listed more than once');
    expect((await b.put('ingredients', INGREDIENTS)).status).toBe(200);
    // Yield is optional: an empty section is a complete answer.
    expect((await b.put('ingredient_yield', { yields: [] })).status).toBe(200);
    // "Not currently available" needs no quantities; "actual" needs both, and usable cannot exceed original.
    expect((await b.put('ingredient_yield', { yields: [{ ingredient: 'Rice', response: YIELD.unavailable }] })).status).toBe(200);
    expect((await b.put('ingredient_yield', { yields: [{ ingredient: 'Rice', response: YIELD.actual, originalQty: '10', originalUnit: 'Kilogram (kg)' }] })).body.message).toContain('Usable quantity is missing');
    expect((await b.put('ingredient_yield', { yields: [{ ingredient: 'Rice', response: YIELD.actual, originalQty: '1', originalUnit: 'Kilogram (kg)', usableQty: '1200', usableUnit: 'Gram (g)' }] })).body.message)
      .toContain('cannot be more than the original');
    expect((await b.put('packaging', { items: [{ ...PACKAGING.items[0], unitsInPurchase: '' }] })).body.message).toContain('Number of units contained in purchase is missing');
    expect((await b.put('packaging', { items: [] })).status).toBe(200);
  });
});

describe('reading the answers', () => {
  it('turns a purchase into a costed pack', () => {
    expect(planIngredient(INGREDIENTS.ingredients[0]!).input).toMatchObject({ packCount: '2', qtyPerPack: '25', purchaseUnit: 'kg', standardUnit: 'g', customUnit: 'bag', customUnitQty: '25', customUnitContent: 'kg' });
    expect(planIngredient(INGREDIENTS.ingredients[1]!).input).toMatchObject({ packCount: '1', qtyPerPack: '20', purchaseUnit: 'l', standardUnit: 'ml' });
    expect(planIngredient(INGREDIENTS.ingredients[4]!).input).toMatchObject({ category: 'Staples', purchaseUnit: 'pc', qtyPerPack: '40', standardUnit: 'pc' });
    // A bag with nothing to say what it holds is left for staff, not guessed.
    expect(planIngredient(INGREDIENTS.ingredients[3]!).problem).toContain('no pack size');
    // An answer saved under the earlier form, with the pack size typed as "50 kg", is still read.
    expect(planIngredient({ name: 'Rice', packSize: '50 kg', price: '75000' }).input).toMatchObject({ qtyPerPack: '50', purchaseUnit: 'kg', price: '75000' });
  });
  it('works the yield out for the client, across units', () => {
    expect(planYield(YIELDS.yields[0]!)).toMatchObject({ response: 'actual', yieldPct: '70' });
    expect(planYield({ ingredient: 'Eggs', response: YIELD.actual, originalQty: '1', originalUnit: 'Kilogram (kg)', usableQty: '10', usableUnit: 'Piece' }).problem).toContain('cannot be compared');
  });
  it('costs packaging from the pieces in the whole purchase', () => {
    expect(planPackaging(PACKAGING.items[0]!).input).toMatchObject({ packCount: '2', unitsPerPack: '500', purchaseUnit: 'carton', usualQty: '1', usualPer: 'product' });
    expect(planPackaging({ ...PACKAGING.items[0], unitsInPurchase: '900' }).note).toContain('1000');
  });
});

describe('validated answers reach the existing records', () => {
  it('fills the business record, Ingredient Management and Packaging, and flags yields for review', async () => {
    const b = await start('Carry Kitchen', 'carry@client.test');
    await b.put('business_profile', PROFILE);
    await b.put('ingredients', INGREDIENTS);
    await b.put('ingredient_yield', YIELDS);
    await b.put('packaging', PACKAGING);

    // The reviewer sees what needs a decision before validating.
    const review = await h.call('GET', `${b.url}/submissions`, { token: h.superToken });
    expect(review.body.reviewNotes.ingredients).toEqual([expect.objectContaining({ item: 'Onions' })]);
    expect(review.body.reviewNotes.ingredient_yield).toEqual([expect.objectContaining({ item: 'Plantain', note: expect.stringContaining('For internal review') })]);

    const validate = async (section: string) => {
      const s = (await h.call('GET', `${b.url}/submissions`, { token: h.superToken })).body.sections.find((x: any) => x.section === section);
      return h.call('POST', `/v1/submissions/${s.submissionId}/validate`, { token: h.superToken });
    };
    // Phase 2A: what was submitted is in the modules already, before anyone validates it.
    expect((await h.call('GET', `${b.url}/ingredients`, { token: h.superToken })).body.items).toHaveLength(4);
    expect(review.body.sync.ingredients).toMatchObject({ connected: 4, notes: [expect.objectContaining({ item: 'Onions' })] });
    for (const s of ['ingredient_yield', 'business_profile', 'ingredients', 'packaging']) await validate(s);

    const imp = await h.call('POST', `${b.url}/onboarding-import`, { token: h.superToken });
    expect(imp.status).toBe(200);
    expect(imp.body.created).toMatchObject({ profile: 1, ingredients: 4, yields: 1, yieldFlags: 1, packaging: 1 });
    expect(imp.body.skipped).toEqual([expect.objectContaining({ section: 'ingredients', item: 'Onions' })]);

    // One business, now carrying the profile and the chosen costing currency.
    const biz = (await h.call('GET', b.url, { token: h.superToken })).body;
    expect(biz).toMatchObject({ id: b.id, business_type: 'Suya spot', operating_models: ['Takeaway', 'Delivery', 'Office lunch rounds'], country: 'GH', region: 'Greater Accra', city: 'Accra', address: '12 Oxford Street, Osu', currency: 'GHS' });
    expect((await h.call('GET', '/v1/businesses?search=Carry', { token: h.superToken })).body.items).toHaveLength(1);

    const ing = (await h.call('GET', `${b.url}/ingredients`, { token: h.superToken })).body.items as any[];
    const by = (name: string) => ing.find((i) => i.name === name);
    expect(ing.map((i) => i.name).sort()).toEqual(['Plantain', 'Rice', 'Vegetable oil', 'Whole chicken']);
    expect(by('Rice')).toMatchObject({ category: 'Grains and Cereals', cost_per_standard_unit: '2.000000', custom_unit: 'bag', yield_review: null }); // 100,000 ÷ 50,000 g
    expect(by('Whole chicken')).toMatchObject({ yield_pct: '70.000000', yield_method: 'measured', costing_method: 'yield_adjusted', yield_review: null });
    expect(by('Whole chicken').notes).toContain('Weighed last week');
    expect(by('Plantain')).toMatchObject({ yield_pct: null, yield_review: 'needed', category: 'Staples' });

    const packs = (await h.call('GET', `${b.url}/packaging-items`, { token: h.superToken })).body.items;
    expect(packs).toHaveLength(1);
    expect(packs[0]).toMatchObject({ name: '750 ml bowl', category: 'Food Containers', cost_per_unit: '90.000000', usual_qty: '1.000000', usual_per: 'product' });

    // Nothing is made twice, however often it is asked for.
    expect((await h.call('POST', `${b.url}/onboarding-import`, { token: h.superToken })).body.changes).toEqual({ added: [], updated: [], removed: [] });
    expect((await h.call('GET', `${b.url}/ingredients`, { token: h.superToken })).body.items).toHaveLength(4);

    // The team settles the flagged yield: recording one clears the flag, as does saying none is needed.
    const plantain = by('Plantain');
    const set = await h.call('PATCH', `/v1/ingredients/${plantain.id}`, { token: h.superToken, body: { rowVersion: plantain.row_version, yieldPct: '65', yieldMethod: 'estimated' } });
    expect(set.body.ingredient).toMatchObject({ yield_review: null, yield_method: 'estimated' });
  });

  it('keeps an existing ingredient instead of adding a second one with the same name', async () => {
    const b = await start('Dedupe Kitchen', 'dedupe@client.test');
    await h.call('POST', `${b.url}/ingredients`, { token: h.superToken, body: { name: 'rice', purchaseUnit: 'kg', qtyPerPack: '50', standardUnit: 'g', price: '90000' } });
    for (const s of ['business_profile', 'ingredients', 'ingredient_yield', 'packaging']) await b.put(s, s === 'ingredients' ? { ingredients: [INGREDIENTS.ingredients[0]] } : answers(s));
    for (const s of (await h.call('GET', `${b.url}/submissions`, { token: h.superToken })).body.submissions) await h.call('POST', `/v1/submissions/${s.id}/validate`, { token: h.superToken });
    const imp = await h.call('POST', `${b.url}/onboarding-import`, { token: h.superToken });
    // The record that was there is tied to the entry and left as it was: no second "Rice".
    expect(imp.body.created.ingredients).toBe(1);
    expect(imp.body.skipped[0]).toMatchObject({ item: 'Rice', reason: expect.stringContaining('already exists') });
    const list = (await h.call('GET', `${b.url}/ingredients`, { token: h.superToken })).body.items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'rice', price: '90000.0000' });
  });
});
