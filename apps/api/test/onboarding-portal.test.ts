/**
 * The reworked client onboarding portal: sections are saved as the client goes and sent
 * together from the review page, the review knows what each section still needs, and the
 * client is told the dates they were given.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, teardown, type Harness } from './helpers';

let h: Harness;
beforeAll(async () => { h = await setup(); });
afterAll(async () => { await teardown(h); });

async function start(name: string, email: string) {
  const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Ada Obi', businessName: name, contactEmail: email } });
  const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
  const headers = { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! };
  const save = (section: string, payload: object) => h.call('PUT', `/v1/onboarding/submissions/${section}`, { headers, body: { payload, submit: false } });
  const forms = async () => (await h.call('GET', '/v1/onboarding/forms', { headers })).body;
  return { id: b.body.id as string, headers, save, forms };
}

const PROFILE = { businessType: 'Restaurant', operatingModels: ['Takeaway'], country: 'NG', region: 'Lagos', city: 'Ikeja', address: '1 Allen Avenue', currency: 'NGN' };
const INGREDIENTS = { ingredients: [{ name: 'Rice', id: 'i-rice', category: 'Grains and Cereals', purchaseQty: '10', purchaseUnit: 'Kilogram (kg)', price: '20000' }] };
const RECIPES = { recipes: [{
  id: 'r-rice', name: 'Jollof rice', category: 'Rice Dishes', ingredients: [{ ingredient: 'Rice', ingredientId: 'i-rice', qty: '2', unit: 'Kilogram (kg)' }],
  batchQty: 'One pot', outputQty: '10', outputUnit: 'Portion', saleableQty: '10', sellingPrice: '2500', priceFor: 'One portion',
}] };

describe('review and one submission', () => {
  it('names the nine sections as specified and says what each still needs', async () => {
    const b = await start('Review Kitchen', 'review@client.test');
    const f = await b.forms();
    expect(f.forms.map((x: any) => x.title)).toEqual([
      'Business Profile', 'Ingredient Information', 'Ingredient Yield Information', 'Packaging Information', 'Recipe Information',
      'Other Direct Production Costs', 'Operating Expenses', 'Product Sales Information', 'Projected Sales',
    ]);
    // Every section says why it is asked for and gives a tip.
    expect(f.forms.every((x: any) => x.why && x.tip)).toBe(true);
    expect(f.forms[2].why).toBe('It helps us understand your actual yield, reduce waste and calculate accurate costs.');
    // Sections that may be left empty need nothing; the others say what is missing.
    expect(f.problems.ingredient_yield).toEqual([]);
    expect(f.problems.packaging).toEqual([]);
    expect(f.problems.projected_figures).toEqual([]);
    expect(f.problems.ingredients.length).toBe(1);
    expect(f.problems.direct_costs[0]).toContain('tick that you have none');
    expect(f.timeline).toMatchObject({ days: null, startedAt: null, dueAt: null, submittedAt: null });
  });

  it('sends nothing while a section is not ready, then sends every section together', async () => {
    const b = await start('Submit Kitchen', 'submit@client.test');
    await b.save('business_profile', PROFILE);
    await b.save('ingredients', INGREDIENTS);
    const early = await h.call('POST', '/v1/onboarding/submit', { headers: b.headers, body: {} });
    expect(early.status).toBe(400);
    expect(early.body.message).toContain('Recipe Information');
    expect((await b.forms()).submissions.every((s: any) => s.status === 'pending')).toBe(true);

    await b.save('recipes', RECIPES);
    await b.save('direct_costs', { none: 'yes' });
    await b.save('operating_costs', { none: 'yes' });
    await b.save('sales_history', { none: 'yes' });
    expect(Object.values((await b.forms()).problems).flat()).toEqual([]);
    const mailsBefore = h.mailer.outbox.filter((m) => m.to === 'submit@client.test' && m.template === 'submission_received').length;
    const sent = await h.call('POST', '/v1/onboarding/submit', { headers: b.headers, body: {} });
    expect(sent.status).toBe(200);
    expect(sent.body.submitted).toHaveLength(9);
    const after = await b.forms();
    // Sections never opened (yield, packaging, projections) are sent empty; all nine are with the consultant.
    expect(after.submissions).toHaveLength(9);
    expect(after.submissions.every((s: any) => s.status === 'submitted')).toBe(true);
    // One confirmation to the client, and it does not claim the costing is done.
    const mails = h.mailer.outbox.filter((m) => m.to === 'submit@client.test' && m.template === 'submission_received');
    expect(mails.length).toBe(mailsBefore + 1);
    expect(mails.at(-1)!.text).toContain('does not mean your food costing has been completed or approved');
    const biz = await h.call('GET', `/v1/businesses/${b.id}`, { token: h.superToken });
    expect(biz.body.engagement_status).toBe('information_submitted');
    // Nothing left to send.
    expect((await h.call('POST', '/v1/onboarding/submit', { headers: b.headers, body: {} })).status).toBe(409);
  });
});

describe('countdown and deadline', () => {
  it('starts once on Get Started, runs against the stored deadline, and stops when everything is submitted', async () => {
    const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Time Owner', businessName: 'Time Kitchen', contactEmail: 'time@client.test' } });
    const url = `/v1/businesses/${b.body.id}`;
    const delivery = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
    const set = await h.call('PUT', `${url}/timeframe`, { token: h.superToken, body: { onboardingDays: 10, deliveryDueOn: delivery, clientNote: 'Please have your supplier invoices ready.' } });
    expect(set.body).toMatchObject({ onboarding_days: 10, onboarding_started_at: null, onboarding_due_at: null, delivery_due_on: delivery });
    const link = await h.call('POST', `${url}/onboarding-link`, { token: h.superToken });
    const headers = { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! };
    // The link is not what limits the client: it outlasts the onboarding period.
    expect(new Date(link.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 300 * 86_400_000);
    const invite = h.mailer.outbox.filter((m) => m.to === 'time@client.test' && m.template === 'onboarding_link').at(-1)!;
    expect(invite.text).toContain('Onboarding period: 10 days, counted from when you start');
    expect(invite.text).toContain('Results scheduled for delivery by: ');

    // Opening the link does not start the clock.
    const opened = (await h.call('GET', '/v1/onboarding/forms', { headers })).body.timeline;
    expect((await h.call('GET', '/v1/onboarding/forms', { headers })).body.engagement.label).toBe('Onboarding in Progress');
    expect(opened).toMatchObject({ days: 10, startedAt: null, dueAt: null, submittedAt: null, deliveryDueOn: delivery, note: 'Please have your supplier invoices ready.' });
    expect(typeof opened.now).toBe('string');
    const first = await h.call('POST', '/v1/onboarding/start', { headers, body: {} });
    expect(new Date(first.body.dueAt).getTime() - new Date(first.body.startedAt).getTime()).toBe(10 * 86_400_000);
    // Coming back, or asking again, never restarts it.
    const again = await h.call('POST', '/v1/onboarding/start', { headers, body: {} });
    expect(again.body).toEqual(first.body);

    // The team moves the deadline with a reason, and the change is kept.
    expect((await h.call('POST', `${url}/onboarding-deadline`, { token: h.superToken, body: { dueOn: '2020-01-01', reason: 'In the past' } })).status).toBe(400);
    expect((await h.call('POST', `${url}/onboarding-deadline`, { token: h.superToken, body: { dueOn: delivery, reason: '' } })).status).toBe(400);
    const later = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
    const moved = await h.call('POST', `${url}/onboarding-deadline`, { token: h.superToken, body: { dueOn: later, reason: 'Approved: supplier price list delayed' } });
    expect(moved.status).toBe(200);
    expect(moved.body.onboarding_due_at.slice(0, 10)).toBe(later);
    expect(moved.body.onboarding_deadline_log).toHaveLength(1);
    expect(moved.body.onboarding_deadline_log[0]).toMatchObject({ reason: 'Approved: supplier price list delayed' });
    // What it was moved from is kept beside what it was moved to.
    expect(new Date(moved.body.onboarding_deadline_log[0].from).getTime()).toBe(new Date(first.body.dueAt).getTime());
    expect((await h.call('GET', '/v1/onboarding/forms', { headers })).body.timeline.dueAt.slice(0, 10)).toBe(later);

    // Submitting everything records the moment and completes onboarding; the link still opens.
    const save = (section: string, payload: object) => h.call('PUT', `/v1/onboarding/submissions/${section}`, { headers, body: { payload, submit: false } });
    await save('business_profile', PROFILE); await save('ingredients', INGREDIENTS); await save('recipes', RECIPES);
    for (const s of ['direct_costs', 'operating_costs', 'sales_history']) await save(s, { none: 'yes' });
    expect((await h.call('POST', '/v1/onboarding/submit', { headers, body: {} })).status).toBe(200);
    const done = (await h.call('GET', '/v1/onboarding/forms', { headers })).body;
    expect(done.timeline.submittedAt).toBeTruthy();
    // The client is told the deadline moved, not why; and the status reads in their words.
    expect(done.timeline.deadlineChanges).toHaveLength(1);
    expect(done.timeline.deadlineChanges[0].reason).toBeUndefined();
    expect(done.engagement).toMatchObject({ key: 'onboarding_submitted', label: 'Onboarding Submitted', step: 1 });
    expect(done.engagement.steps).toEqual(['Onboarding in Progress', 'Onboarding Submitted', 'Under Review', 'Costing in Progress', 'Report Preparation', 'Completed']);
    // A section sent back for changes reads as more information being needed.
    const sub = done.submissions.find((x: any) => x.section === 'ingredients');
    const back = await h.call('POST', `/v1/submissions/${sub.id}/request-correction`, { token: h.superToken, body: { requestedChanges: 'Please add the price of rice per bag.' } });
    expect(back.status).toBe(200);
    expect((await h.call('GET', '/v1/onboarding/forms', { headers })).body.engagement.label).toBe('Additional Information Required');
    expect(done.submissions).toHaveLength(9);
  });

  it('a client with no period set starts without a deadline, and gets one when the days are set', async () => {
    const b = await h.call('POST', '/v1/businesses', { token: h.superToken, body: { clientName: 'Open Owner', businessName: 'Open Kitchen', contactEmail: 'open@client.test' } });
    const link = await h.call('POST', `/v1/businesses/${b.body.id}/onboarding-link`, { token: h.superToken });
    const headers = { 'x-onboarding-token': link.body.url.split('/onboard/')[1]! };
    const started = await h.call('POST', '/v1/onboarding/start', { headers, body: {} });
    expect(started.body.dueAt).toBeNull();
    const set = await h.call('PUT', `/v1/businesses/${b.body.id}/timeframe`, { token: h.superToken, body: { onboardingDays: 7, deliveryDueOn: null } });
    expect(new Date(set.body.onboarding_due_at).getTime() - new Date(set.body.onboarding_started_at).getTime()).toBe(7 * 86_400_000);
  });
});

describe('the team changes a client’s answers', () => {
  const put = (id: string, section: string, body: object, token = h.superToken) => h.call('PUT', `/v1/businesses/${id}/submissions/${section}`, { token, body });
  const read = async (id: string) => (await h.call('GET', `/v1/businesses/${id}/submissions`, { token: h.superToken })).body;

  it('saves a change to a draft, keeps its state, and records who changed what', async () => {
    const b = await start('Edit Kitchen', 'edit@client.test');
    await b.save('business_profile', PROFILE);
    const before = (await read(b.id)).submissions.find((s: any) => s.section === 'business_profile');
    const r = await put(b.id, 'business_profile', { payload: { ...PROFILE, city: 'Lekki' }, rowVersion: before.row_version });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('pending');
    // The client sees the changed answer in their portal.
    expect((await b.forms()).submissions.find((s: any) => s.section === 'business_profile').payload.city).toBe('Lekki');
    const log = await h.call('GET', `/v1/audit?business_id=${b.id}&action=submission.staff_edit`, { token: h.superToken });
    const entry = log.body.items.find((e: any) => e.action === 'submission.staff_edit');
    expect(entry.before.city).toBe('Ikeja');
    expect(entry.after.city).toBe('Lekki');
    // A save made from an older copy is refused, not written over the newer one.
    const stale = await put(b.id, 'business_profile', { payload: PROFILE, rowVersion: before.row_version });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('STALE_VERSION');
  });

  it('starts a section the client has not opened, and gives the dropdowns the client’s own records', async () => {
    const b = await start('Start Kitchen', 'startfor@client.test');
    const r = await put(b.id, 'ingredients', { payload: INGREDIENTS, rowVersion: 0 });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('pending');
    const data = await read(b.id);
    expect(data.refs.ingredients.map((o: any) => o.name)).toEqual(['Rice']);
    expect(data.regions.NG).toContain('Lagos');
    expect(data.sections.find((s: any) => s.section === 'ingredients').status).toBe('pending');
  });

  it('keeps a submitted section complete, and passes every change on to the costing records', async () => {
    const b = await start('Closed Kitchen', 'closed@client.test');
    await b.save('business_profile', PROFILE);
    await b.save('ingredients', INGREDIENTS);
    await b.save('recipes', RECIPES);
    await b.save('direct_costs', { none: 'yes' });
    await b.save('operating_costs', { none: 'yes' });
    await b.save('sales_history', { none: 'yes' });
    expect((await h.call('POST', '/v1/onboarding/submit', { headers: b.headers, body: {} })).status).toBe(200);
    // Submitted: emptying a required list is refused, a correction is accepted and stays submitted.
    expect((await put(b.id, 'ingredients', { payload: { ingredients: [] } })).status).toBe(400);
    const fixed = await put(b.id, 'ingredients', { payload: { ingredients: [{ ...INGREDIENTS.ingredients[0], price: '21000' }] } });
    expect(fixed.status).toBe(200);
    expect(fixed.body.status).toBe('submitted');
    // The correction is on the ingredient record, and in the recipe that uses it: 2 kg of 10 kg at 21,000.
    const url = `/v1/businesses/${b.id}`;
    const ingredients = async () => (await h.call('GET', `${url}/ingredients`, { token: h.superToken })).body.items as any[];
    const recipe = async () => (await h.call('GET', `${url}/recipes`, { token: h.superToken })).body.items[0];
    expect(fixed.body.sync.changes.updated).toEqual(['Ingredient: Rice']);
    expect(fixed.body.sync.affected.map((a: any) => a.name)).toEqual(['Jollof rice']);
    expect((await ingredients()).map((i) => [i.name, i.price])).toEqual([['Rice', '21000.0000']]);
    expect((await recipe()).ingredient_cost).toBe('4200.0000');

    // Validated, and the costing approved: the section stays open to the team, and the approved version is kept.
    const sub = (await read(b.id)).submissions.find((s: any) => s.section === 'ingredients');
    expect((await h.call('POST', `/v1/submissions/${sub.id}/validate`, { token: h.superToken })).status).toBe(200);
    const dish = await recipe();
    expect((await h.call('POST', `/v1/recipes/${dish.id}/approve`, { token: h.superToken, body: { rowVersion: dish.row_version } })).status).toBe(200);
    const still = await put(b.id, 'ingredients', { payload: { ingredients: [{ ...INGREDIENTS.ingredients[0], price: '22000' }, { name: 'Pepper', category: 'Vegetables', purchaseQty: '1', purchaseUnit: 'Kilogram (kg)', price: '3000' }] } });
    expect(still.status).toBe(200);
    expect(still.body.status).toBe('validated');
    expect(still.body.sync.changes).toEqual({ added: ['Ingredient: Pepper'], updated: ['Ingredient: Rice'], removed: [] });
    expect(still.body.sync.affected).toEqual([expect.objectContaining({ name: 'Jollof rice', status: 'approved', changedSinceApproval: true })]);
    expect((await ingredients()).map((i) => [i.name, i.price])).toEqual([['Pepper', '3000.0000'], ['Rice', '22000.0000']]);
    const versions = (await h.call('GET', `/v1/recipes/${dish.id}/versions`, { token: h.superToken })).body;
    expect(JSON.stringify(versions)).toContain('4200'); // the approved figures, as approved
    expect((await recipe()).ingredient_cost).toBe('4400.0000');
    // The price history shows each change made through onboarding.
    const rice = (await ingredients()).find((i) => i.name === 'Rice');
    expect((await h.call('GET', `/v1/ingredients/${rice.id}/prices`, { token: h.superToken })).body.items.map((p: any) => p.price)).toEqual(['22000.0000', '21000.0000', '20000.0000']);

    // An ingredient a recipe still uses is kept when its entry is taken out; an unused one is retired.
    const removed = await put(b.id, 'ingredients', { payload: { ingredients: [{ name: 'Salt', category: 'Spices and Seasonings', purchaseQty: '1', purchaseUnit: 'Kilogram (kg)', price: '500' }] } });
    expect(removed.status).toBe(200);
    expect(removed.body.sync.changes.removed).toEqual(['Ingredient: Pepper']);
    expect(removed.body.sync.skipped).toEqual([expect.objectContaining({ item: 'Rice', reason: expect.stringContaining('still used in Jollof rice') })]);
    expect((await ingredients()).map((i) => i.name)).toEqual(['Rice', 'Salt']);
    expect((await ingredients()).map((i) => i.from_onboarding)).toEqual([true, true]);

    // Earlier submissions and changes: each version, who made it, and what changed in it.
    const history = (await h.call('GET', `${url}/onboarding-history`, { token: h.superToken })).body.items.filter((v: any) => v.section === 'ingredients');
    expect(history.map((v: any) => [v.action, v.actor_type, v.status])).toEqual([
      ['team_edit', 'staff', 'validated'], ['team_edit', 'staff', 'validated'], ['validated', 'staff', 'validated'], ['team_edit', 'staff', 'submitted'], ['submitted', 'onboarding', 'submitted'],
    ]);
    expect(history[0].actor_name).toBe('Owner');
    expect(history[3].changes).toEqual(['Ingredients: changed Rice (Current purchase price 20000 → 21000)']);
    expect(history[1].changes).toEqual(['Ingredients: changed Rice (Current purchase price 21000 → 22000)', 'Ingredients: added Pepper']);
    expect(history[0].changes.join(' | ')).toContain('took out');
    const first = (await h.call('GET', `${url}/onboarding-history/${history[4].id}`, { token: h.superToken })).body;
    expect(first.payload.ingredients).toEqual([expect.objectContaining({ name: 'Rice', price: '20000' })]);
    // A waived section is closed too, and the link's own token cannot use the staff route.
    await h.call('POST', `/v1/businesses/${b.id}/submissions/packaging/waive`, { token: h.superToken, body: { reason: 'No packaging' } });
    expect((await put(b.id, 'packaging', { payload: { items: [] } })).body.code).toBe('SECTION_WAIVED');
    expect((await h.call('PUT', `/v1/businesses/${b.id}/submissions/ingredients`, { headers: b.headers, body: { payload: INGREDIENTS } })).status).toBe(401);
  });
});
