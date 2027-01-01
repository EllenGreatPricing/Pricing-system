/**
 * Client onboarding, phase 3: operating expenses, product sales information and projected
 * business figures. Actual figures are carried onto the existing expense and sales records;
 * projections go to tables of their own and are never added to what actually happened.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answers, setup, teardown, type Harness } from './helpers';
import { planExpense, planExpenses, planProjection, planSale } from '../src/lib/onboarding-forms';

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
  const review = async () => (await h.call('GET', `${url}/submissions`, { token: h.superToken })).body;
  const validateAll = async () => {
    for (const s of (await review()).submissions) if (s.status === 'submitted') await h.call('POST', `/v1/submissions/${s.id}/validate`, { token: h.superToken });
  };
  const upload = (csv: string) => h.call('POST', '/v1/onboarding/submissions/sales_history/import', { headers: { ...headers, 'content-type': 'text/csv' }, payload: csv });
  /** The sections before phase 3, sent with one product ("Test dish", id rec-dish) on the list. */
  const earlier = async () => {
    for (const s of ['business_profile', 'ingredients', 'ingredient_yield', 'packaging', 'direct_costs']) await put(s, answers(s));
    await put('recipes', { recipes: [{ ...(answers('recipes').recipes as any[])[0], id: 'rec-dish' }] });
  };
  return { id: b.body.id as string, url, headers, put, forms, review, validateAll, upload, earlier };
}

const rent = { category: 'Rent', description: 'Shop rent', amount: '1,200,000', frequency: 'Annually', period: '2026-09', notes: 'Paid every January' };
const EXPENSES = {
  expenses: [
    rent,
    { category: 'Electricity', description: '', amount: '40000', frequency: 'Monthly', period: '2026-09' },
    { category: 'Electricity', description: '', amount: '46000', frequency: 'Monthly', period: '2026-10' },
    { category: 'Staff Salaries', description: 'Cashier', amount: '3500', frequency: 'Daily', period: '2026-09' },
    { category: 'Other', categoryOther: 'Security levy', description: 'Estate levy', amount: '30000', frequency: 'Other', frequencyOther: 'Every two months', period: '2026-09' },
  ],
  projected: [
    { category: 'Equipment Expenses', description: 'Second oven lease', amount: '90000', frequency: 'Quarterly', period: '2027-02', notes: 'From February' },
    { category: 'Subscriptions', description: 'POS software', amount: '15000', frequency: 'Other', frequencyOther: 'Per terminal', period: '2027-02' },
  ],
};
const SALES = { productSales: [
  { product: 'Test dish', productId: 'rec-dish', qtySold: '300', revenue: '300000', period: '2026-09' },
  { product: 'Test dish', productId: 'rec-dish', qtySold: '340', revenue: '340000', period: '2026-10' },
  { product: 'Zobo drink', productId: 'unlisted', qtySold: '120', revenue: '60000', period: '2026-10' },
] };
const PROJECTED = { figures: [{ revenue: '2000000', expenses: '500000', period: '2027-01', notes: 'Opening in January with two staff' }] };

describe('the phase 3 forms', () => {
  it('are the sections, fields, choices and notes Ellen Great Consulting specified', async () => {
    const b = await start('Form Cafe', 'p3-form@client.test');
    const forms = (await b.forms()).forms as any[];
    expect(forms.map((f) => f.section).slice(-3)).toEqual(['operating_costs', 'sales_history', 'projected_figures']);

    const costs = forms.find((f) => f.section === 'operating_costs');
    expect(costs.title).toBe('Operating Expenses');
    expect(costs.fields[0]).toMatchObject({ type: 'confirm', label: 'We have no additional operating expenses to report' });
    // Historical and projected expenses are separate lists, each saying which it is.
    expect(costs.fields.slice(1).map((f: any) => [f.key, f.basis, f.orNone])).toEqual([['expenses', 'actual', 'none'], ['projected', 'projected', 'none']]);
    const cols = costs.fields[1].columns as any[];
    expect(cols.map((c) => c.label)).toEqual(['Expense category', 'Expense description', 'Amount', 'Payment frequency', 'Relevant period', 'Notes']);
    expect(cols[0].options.map((o: any) => o.label)).toEqual(['Rent', 'Electricity', 'Water', 'Gas', 'Internet and Communication', 'Staff Salaries', 'Administrative Expenses', 'Cleaning',
      'Maintenance and Repairs', 'Equipment Expenses', 'Transportation and Logistics', 'Subscriptions', 'Other']);
    expect(cols[0]).toMatchObject({ other: true, hint: 'Select the category that best describes the expense.' });
    expect(cols[3].options.map((o: any) => o.label)).toEqual(['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Annually', 'Other']);
    expect(cols[3].hint).toBe('Select how frequently the expense is incurred or paid.');
    expect(cols[5].hint).toBe('Provide any additional information that may help explain the expense.');
    // The client is never asked to say fixed or variable.
    expect(JSON.stringify(costs.fields.map((f: any) => f.columns)).toLowerCase()).not.toMatch(/"key":"(behaviour|classification|fixed|variable)"/);

    const sales = forms.find((f) => f.section === 'sales_history');
    expect(sales.title).toBe('Product Sales Information');
    expect(sales.note).toContain('Three months or more');
    const list = sales.fields[1];
    expect(list).toMatchObject({ basis: 'actual', orNone: 'none' });
    expect(list.required).toBeUndefined(); // not a condition of the food costing
    expect(list.upload.columns).toEqual(['period', 'product', 'quantity_sold', 'revenue']);
    expect(list.columns.map((c: any) => c.label)).toEqual(['Product name', 'Quantity sold', 'Total sales revenue', 'Reporting period']);
    expect(list.columns[0]).toMatchObject({ type: 'ref', source: 'recipes', unlisted: true });
    expect(list.columns[3]).toMatchObject({ type: 'month', range: 'past' });
    expect(JSON.stringify(sales).toLowerCase()).not.toMatch(/"key":"(customer|customername|transaction)/);

    const projected = forms.find((f) => f.section === 'projected_figures');
    expect(projected.fields[0]).toMatchObject({ basis: 'projected' });
    expect(projected.fields[0].columns.map((c: any) => c.label)).toEqual(['Projected monthly sales revenue', 'Projected monthly operating expenses', 'Relevant period', 'Notes / assumptions']);
  });

  it('take a "nothing to report" answer, a draft, and entries for several periods', async () => {
    const b = await start('Rules Cafe', 'p3-rules@client.test');
    await b.earlier();
    // Progress is saved however incomplete.
    expect((await b.put('operating_costs', { expenses: [{ category: 'Rent' }] }, false)).status).toBe(200);
    expect((await b.put('operating_costs', { expenses: [], projected: [] })).body.message).toContain('tick that you have none');
    expect((await b.put('operating_costs', { none: 'yes', expenses: [rent], projected: [] })).body.message).toContain('You ticked that there is nothing to list');
    expect((await b.put('operating_costs', { none: 'yes', expenses: [], projected: [] })).status).toBe(200);
    // Only projected expenses is an answer too.
    expect((await b.put('operating_costs', { expenses: [], projected: EXPENSES.projected })).status).toBe(200);
    expect((await b.put('operating_costs', { expenses: [{ ...rent, frequency: 'Other' }] })).body.message).toContain('say what "Other" is');
    expect((await b.put('operating_costs', { expenses: [{ ...rent, period: 'last year' }] })).body.message).toContain('Relevant period: choose a month');
    // An actual figure cannot be for a month that has not come; a projection can.
    expect((await b.put('operating_costs', { expenses: [{ ...rent, period: '2099-01' }] })).body.message).toContain('Actual figures cannot be for a future month');
    expect((await b.put('operating_costs', { expenses: [], projected: [{ ...rent, period: '2099-01' }] })).status).toBe(200);
    expect((await b.put('operating_costs', EXPENSES)).status).toBe(200);

    expect((await b.put('sales_history', { productSales: [] })).body.message).toContain('tick that you have none');
    expect((await b.put('sales_history', { none: 'yes', productSales: [] })).status).toBe(200);
    expect((await b.put('sales_history', { productSales: [SALES.productSales[0], SALES.productSales[0]] })).body.message).toContain('"Test dish" is listed more than once for September 2026');
    expect((await b.put('sales_history', { productSales: [{ ...SALES.productSales[0], period: '2099-01' }] })).body.message).toContain('future month');
    // The same product in two months, and a product that is not in the list, are both accepted.
    expect((await b.put('sales_history', SALES)).status).toBe(200);

    expect((await b.put('projected_figures', { figures: [] })).status).toBe(200); // an established business has nothing to add
    expect((await b.put('projected_figures', { figures: [{ ...PROJECTED.figures[0], revenue: '0' }] })).body.message).toContain('must be above 0');
    expect((await b.put('projected_figures', { figures: [PROJECTED.figures[0], PROJECTED.figures[0]] })).body.message).toContain('"January 2027" is listed more than once');
    expect((await b.put('projected_figures', PROJECTED)).status).toBe(200);
    expect((await b.review()).sections.every((s: any) => s.status === 'submitted')).toBe(true);
  });
});

describe('reading the answers', () => {
  it('keeps the amount and frequency as given, with a comparable monthly figure beside them', () => {
    expect(planExpense(rent)).toMatchObject({ name: 'Shop rent', category: 'Rent', amount: '1200000', frequencyLabel: 'Annually', frequency: 'annual', monthlyAmount: '100000.0000', period: '2026-09' });
    expect(planExpense({ ...rent, amount: '9000', frequency: 'Quarterly' }).monthlyAmount).toBe('3000.0000');
    expect(planExpense({ ...rent, amount: '12000', frequency: 'Weekly' }).monthlyAmount).toBe('52000.0000');
    expect(planExpense({ ...rent, amount: '1200', frequency: 'Daily' }).monthlyAmount).toBe('36500.0000');
    expect(planExpense({ ...rent, amount: '75000', frequency: 'Monthly' })).toMatchObject({ frequency: 'every_month', monthlyAmount: '75000.0000' });
    // No description: the category names the expense.
    expect(planExpense(EXPENSES.expenses[1]!).name).toBe('Electricity');
    // "Other" has no set conversion, so nothing is guessed.
    expect(planExpense(EXPENSES.expenses[4]!)).toMatchObject({ category: 'Security levy', frequencyLabel: 'Every two months', frequency: null, monthlyAmount: null });
    expect(planExpense(EXPENSES.expenses[4]!).problem).toContain('no set conversion');
    expect(planExpense({ ...rent, amount: 'plenty' }).problem).toContain('amount');
  });

  it('counts a monthly expense given for several months in each of those months only', () => {
    const plans = planExpenses(EXPENSES.expenses);
    expect(plans.filter((p) => p.name === 'Electricity').map((p) => [p.period, p.frequency, p.repeated])).toEqual([['2026-09', 'monthly', true], ['2026-10', 'monthly', true]]);
    expect(plans.find((p) => p.name === 'Shop rent')).toMatchObject({ frequency: 'annual', repeated: false });
  });

  it('reads a sales record and a projection, and says what is missing', () => {
    expect(planSale(SALES.productSales[0]!)).toEqual({ product: 'Test dish', productId: 'rec-dish', period: '2026-09', qtySold: '300', revenue: '300000' });
    expect(planSale(SALES.productSales[2]!).productId).toBe(''); // typed, not picked
    expect(planSale({ product: 'Test dish', qtySold: '5', period: '2026-09' }).problem).toContain('revenue');
    expect(planProjection(PROJECTED.figures[0]!)).toEqual({ period: '2027-01', revenue: '2000000', expenses: '500000', notes: 'Opening in January with two staff' });
    expect(planProjection({ revenue: '1', expenses: '1' }).problem).toContain('period');
  });
});

describe('a spreadsheet of sales', () => {
  it('adds its rows to the list, matched to the client’s products, or adds nothing at all', async () => {
    const b = await start('Upload Cafe', 'p3-upload@client.test');
    await b.earlier();
    await b.put('sales_history', { productSales: [SALES.productSales[0]] }, false);
    // The product is a record already, so a row read from the file is tied to that record.
    const dishId = (await h.call('GET', `${b.url}/recipes`, { token: h.superToken })).body.items[0].id;

    expect((await b.upload('product,revenue\nTest dish,1000\n')).body.message).toContain('Missing: period, quantity_sold');
    // One bad row and nothing is added: a month already in the list, and a quantity that is not a number.
    const bad = await b.upload('period,product,quantity_sold,revenue\n2026-09,test dish,10,10000\n2026-11,Test dish,lots,5000\n2026-11,Zobo drink,40,20000\n');
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('IMPORT_INVALID');
    expect(bad.body.rows).toEqual([{ row: 2, problem: '"Test dish" is listed more than once for September 2026' }, { row: 3, problem: 'Quantity sold must be a number' }]);
    expect((await b.forms()).submissions.find((s: any) => s.section === 'sales_history').payload.productSales).toHaveLength(1);

    // Other column names, a date for the month, thousands separators, and a template row left empty.
    const ok = await b.upload('Reporting Period,Product Name,Quantity Sold,Total Sales Revenue\n2026-10-01,TEST DISH,340,"340,000"\n2026-10,Zobo drink,120,60000\n2026-11,Test dish,,\n');
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ added: 2, unmatched: ['Zobo drink'], blank: 1 });
    const saved = (await b.forms()).submissions.find((s: any) => s.section === 'sales_history');
    expect(saved.status).toBe('pending');
    expect(saved.payload.productSales).toEqual([
      SALES.productSales[0],
      { product: 'Test dish', productId: dishId, qtySold: '340', revenue: '340000', period: '2026-10' },
      { product: 'Zobo drink', productId: 'unlisted', qtySold: '120', revenue: '60000', period: '2026-10' },
    ]);
    expect((await b.put('sales_history', saved.payload)).status).toBe(200);
    await b.validateAll();
    expect((await b.upload('period,product,quantity_sold,revenue\n2026-11,Test dish,10,10000\n')).status).toBe(409);
  });
});

describe('review and carry-over', () => {
  it('tells the reviewer what is actual, what is projected and what needs a decision', async () => {
    const b = await start('Review Cafe', 'p3-review@client.test');
    await b.earlier();
    await b.put('operating_costs', EXPENSES);
    await b.put('sales_history', SALES);
    await b.put('projected_figures', PROJECTED);
    const r = await b.review();
    const notes = (section: string) => (r.reviewNotes[section] as { item: string; note: string }[]).map((n) => `${n.item}: ${n.note}`).join('\n');
    expect(notes('operating_costs')).toContain('Nothing here is marked fixed or variable');
    // 1,200,000 ÷ 12 + 40,000 + 46,000 + 3,500 × 365 ÷ 12
    expect(notes('operating_costs')).toContain('Comparable monthly figure (actual): 292,458.33 a month across 4 expenses, with 1 more that could not be converted');
    expect(notes('operating_costs')).toContain('Comparable monthly figure (projected): 30,000.00 a month across 1 projected expense, with 1 more');
    expect(notes('operating_costs')).toContain('Estate levy (September 2026): It is paid “Every two months”');
    expect(notes('operating_costs')).toContain('Electricity: Given for more than one month, so each amount is counted in its own month only.');
    expect(notes('sales_history')).toContain('Zobo drink: Not one of the client’s products. For internal review');
    expect(notes('sales_history')).toContain('Covers 2 months');
    expect(notes('projected_figures')).toContain('Projected, not actual');
    const lists = r.forms.flatMap((f: any) => f.fields).filter((f: any) => f.basis).map((f: any) => [f.key, f.basis]);
    expect(lists).toEqual([['expenses', 'actual'], ['projected', 'projected'], ['productSales', 'actual'], ['figures', 'projected']]);
  });

  it('puts actual figures on the existing records and keeps projections in their own', async () => {
    const b = await start('Carry Cafe', 'p3-carry@client.test');
    const other = await start('Other Cafe', 'p3-other@client.test');
    await b.earlier();
    await b.put('operating_costs', EXPENSES);
    await b.put('sales_history', SALES);
    await b.put('projected_figures', PROJECTED);
    await b.validateAll();
    const imp = await h.call('POST', `${b.url}/onboarding-import`, { token: h.superToken });
    expect(imp.status).toBe(200);
    expect(imp.body.created).toMatchObject({ expenses: 4, projectedExpenses: 2, salesLines: 3, salesUnmatched: 1, projections: 1, revenueMonths: 0 });
    const skipped = imp.body.skipped.map((s: any) => `${s.item}: ${s.reason}`).join('\n');
    expect(skipped).toContain('Estate levy (September 2026): It is paid “Every two months”');
    expect(skipped).toContain('Zobo drink (October 2026): Not one of the products in the workspace');
    expect(skipped).toContain('POS software (February 2027), projected');

    // Operating expenses: on the Overhead tab, as given, with the monthly figure, and unclassified.
    const expenses = (await h.call('GET', `${b.url}/expenses`, { token: h.superToken })).body.items as any[];
    expect(expenses.map((e) => e.description).sort()).toEqual(['Cashier', 'Electricity', 'Electricity', 'Shop rent']);
    expect(expenses.find((e) => e.description === 'Shop rent')).toMatchObject({
      category: 'Rent', amount: '1200000.0000', frequency: 'annual', monthly_amount: '100000.0000', period: '2026-09', classification: 'overhead', cost_behaviour: 'unclassified',
      notes: 'From onboarding: paid annually. Client note: Paid every January',
    });
    expect(expenses.find((e) => e.description === 'Cashier')).toMatchObject({ amount: '3500.0000', frequency: 'daily', monthly_amount: '106458.3333' });
    expect(expenses.filter((e) => e.description === 'Electricity').map((e) => [e.period, e.frequency, e.amount]).sort()).toEqual([['2026-09', 'monthly', '40000.0000'], ['2026-10', 'monthly', '46000.0000']]);
    // Nothing projected is among them.
    expect(JSON.stringify(expenses)).not.toMatch(/oven|POS software/i);

    // Sales: actual lines, tied to the product record; the unknown product waits for review.
    const sales = (await h.call('GET', `${b.url}/sales?period=2026-10`, { token: h.superToken })).body.items as any[];
    const dish = (await h.call('GET', `${b.url}/recipes`, { token: h.superToken })).body.items[0];
    expect(sales.find((s) => s.product_name === 'Test dish')).toMatchObject({ product_id: dish.id, matched: true, qty_sold: '340.000000', revenue: '340000.0000' });
    expect(sales.find((s) => s.product_name === 'Zobo drink')).toMatchObject({ product_id: null, matched: false, reviewed: false });
    // The projected revenue is not revenue: no month has any on record.
    expect((await h.call('GET', `${b.url}/revenue`, { token: h.superToken })).body.items).toEqual([]);

    // Projections: read on their own, labelled, with the client's own figures.
    const p = (await h.call('GET', `${b.url}/projections`, { token: h.superToken })).body;
    expect(p.basis).toBe('projected');
    expect(p.figures).toHaveLength(1);
    expect(p.figures[0]).toMatchObject({ period: '2027-01', monthly_revenue: '2000000.0000', monthly_expenses: '500000.0000', assumptions: 'Opening in January with two staff' });
    expect(p.expenses.map((e: any) => [e.description, e.amount, e.frequency, e.monthly_amount, e.period])).toEqual([
      ['POS software', '15000.0000', 'Per terminal', null, '2027-02'], ['Second oven lease', '90000.0000', 'Quarterly', '30000.0000', '2027-02'],
    ]);
    expect(p).toMatchObject({ expensesMonthlyTotal: '30000.0000', expensesNotConverted: 1 });
    // Another business sees none of it.
    expect((await h.call('GET', `${other.url}/projections`, { token: h.superToken })).body).toMatchObject({ figures: [], expenses: [] });

    // A historical rate reads actual expenses only: September is rent, electricity and the cashier.
    await h.call('PUT', `${b.url}/revenue/2026-09`, { token: h.superToken, body: { revenue: '1000000' } });
    const historical = await h.call('POST', `${b.url}/overhead-rate/calculate`, { token: h.superToken, body: { fromPeriod: '2026-09', toPeriod: '2026-09' } });
    expect(historical.body.overheadRate).toMatchObject({ method: 'historical', total_overhead: '246458.3333' });
    // The client's projection feeds a projected rate, which is labelled as one.
    const projectedRate = await h.call('POST', `${b.url}/overhead-rate/calculate`, { token: h.superToken, body: { method: 'projected', projectedOverhead: p.figures[0].monthly_expenses, projectedRevenue: p.figures[0].monthly_revenue } });
    expect(projectedRate.body.overheadRate).toMatchObject({ method: 'projected', rate: '0.250000' });
    // Asked for again, nothing is added twice.
    expect((await h.call('POST', `${b.url}/onboarding-import`, { token: h.superToken })).body.changes).toEqual({ added: [], updated: [], removed: [] });
    expect((await h.call('GET', `${b.url}/expenses`, { token: h.superToken })).body.items).toHaveLength(4);
  });

  it('matches sales given before their product once the product is in the workspace', async () => {
    const b = await start('Waiting Cafe', 'p3-wait@client.test');
    await b.put('sales_history', { productSales: [SALES.productSales[1]] });
    const sales = async () => (await h.call('GET', `${b.url}/sales?period=2026-10`, { token: h.superToken })).body.items as any[];
    expect(await sales()).toEqual([expect.objectContaining({ product_name: 'Test dish', matched: false })]);
    await b.earlier();
    // One live line, now tied to the product; the unmatched one is voided, not erased.
    expect(await sales()).toEqual([expect.objectContaining({ product_name: 'Test dish', matched: true, qty_sold: '340.000000' })]);
  });

  it('passes a change the team makes in onboarding on to the Overhead and Sales records, and keeps the team’s own decisions', async () => {
    const b = await start('Edit Cafe', 'p3-edit@client.test');
    await b.earlier();
    await b.put('operating_costs', { expenses: [rent], projected: [EXPENSES.projected[0]] });
    await b.put('sales_history', { productSales: [SALES.productSales[0]] });
    await b.put('projected_figures', PROJECTED);
    const staff = (section: string, payload: object) => h.call('PUT', `${b.url}/submissions/${section}`, { token: h.superToken, body: { payload } });
    const stored = async (section: string) => (await b.review()).submissions.find((s: any) => s.section === section).payload;
    const expenses = async (q = '') => (await h.call('GET', `${b.url}/expenses${q}`, { token: h.superToken })).body.items as any[];

    // The team classifies the rent on the Overhead tab, then corrects its amount in onboarding.
    const [shopRent] = await expenses();
    await h.call('PATCH', `/v1/expenses/${shopRent.id}`, { token: h.superToken, body: { rowVersion: shopRent.row_version, costBehaviour: 'fixed' } });
    const costs = await stored('operating_costs');
    const r = await staff('operating_costs', { ...costs, expenses: [{ ...costs.expenses[0], amount: '1500000' }, { category: 'Internet', description: 'Fibre', amount: '25000', frequency: 'Monthly', period: '2026-09' }] });
    expect(r.status).toBe(200);
    expect(r.body.sync.changes).toEqual({ added: ['Expense: Fibre (September 2026)'], updated: ['Expense: Shop rent (September 2026)'], removed: [] });
    const after = await expenses();
    expect(after.map((e) => [e.description, e.amount, e.monthly_amount, e.cost_behaviour]).sort()).toEqual([
      ['Fibre', '25000.0000', '25000.0000', 'unclassified'], ['Shop rent', '1500000.0000', '125000.0000', 'fixed'],
    ]);
    expect(after.find((e) => e.description === 'Shop rent').id).toBe(shopRent.id); // the same record, not a second one

    // An entry taken out of onboarding is retired on the Overhead tab, never erased.
    const now = await stored('operating_costs');
    const gone = await staff('operating_costs', { ...now, expenses: [now.expenses[0]], projected: [] });
    expect(gone.body.sync.changes.removed).toEqual(['Expense: Fibre (September 2026)', 'Projected expense: Second oven lease (February 2027)']);
    expect((await expenses()).map((e) => e.description)).toEqual(['Shop rent']);
    expect((await expenses('?retired=true')).map((e) => e.description)).toEqual(['Fibre']);
    expect((await h.call('GET', `${b.url}/projections`, { token: h.superToken })).body.expenses).toEqual([]);

    // A corrected sales figure replaces the line: the earlier one is voided and kept.
    const sale = await stored('sales_history');
    await staff('sales_history', { ...sale, productSales: [{ ...sale.productSales[0], qtySold: '310' }] });
    const lines = (await h.call('GET', `${b.url}/sales?period=2026-09`, { token: h.superToken })).body.items as any[];
    expect(lines).toEqual([expect.objectContaining({ qty_sold: '310.000000', matched: true })]);

    // A projection is corrected in place.
    const proj = await stored('projected_figures');
    await staff('projected_figures', { figures: [{ ...proj.figures[0], revenue: '2500000' }] });
    expect((await h.call('GET', `${b.url}/projections`, { token: h.superToken })).body.figures).toEqual([expect.objectContaining({ period: '2027-01', monthly_revenue: '2500000.0000' })]);

    // Who changed what, and what it did, is on record.
    const log = (await h.call('GET', `/v1/audit?business_id=${b.id}&action=onboarding.sync`, { token: h.superToken })).body.items;
    expect(log.some((e: any) => e.actor_type === 'staff' && JSON.stringify(e.after).includes('Expense: Shop rent'))).toBe(true);
  });
});
