import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import pdfmake from 'pdfmake';
import { formatter, humanize, type Formatter } from '../lib/format';

/**
 * Server-generated PDF reports (spec 3.7: "Reports should support PDF and spreadsheet export").
 * Built from the report's frozen content only: nothing is recalculated, so the file shows what
 * was approved, as the screen does. Pure JavaScript (pdfmake on pdfkit), no headless browser.
 */

const require = createRequire(import.meta.url);
const ROBOTO = require('pdfmake/fonts/Roboto.js') as Record<string, Record<string, string>>;
const FONT_DIR = dirname(ROBOTO.Roboto!.normal!);
pdfmake.setFonts(ROBOTO);
// Reports never load anything from outside: no URLs, and only the bundled fonts from disk.
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((path: string) => path.startsWith(FONT_DIR));

const TYPE_LABEL: Record<string, string> = {
  costing: 'Costing', pricing: 'Pricing', profitability: 'Profitability', summary: 'Costing and pricing summary',
  sales_performance: 'Product sales performance', product_profitability: 'Product profitability', break_even: 'Break-even analysis',
  menu_engineering: 'Menu engineering', dashboard: 'Business performance dashboard',
};
const MENU_CLASSES: Record<string, { title: string; one: string; meaning: string; action: string }> = {
  star: { title: 'Stars', one: 'Star', meaning: 'High popularity and high contribution.', action: 'Maintain quality, consistency and availability. Protect their profitability.' },
  plowhorse: { title: 'Plowhorses', one: 'Plowhorse', meaning: 'High popularity but lower contribution.', action: 'Review portion sizes, ingredient costs, pricing and production efficiency without cutting customer value.' },
  puzzle: { title: 'Puzzles', one: 'Puzzle', meaning: 'Low popularity but high contribution.', action: 'Review positioning, visibility, promotion and customer awareness.' },
  dog: { title: 'Dogs', one: 'Dog', meaning: 'Low popularity and low contribution.', action: 'Review pricing, relevance, production effort and whether it should stay on the menu.' },
};
const COSTING_TAG: Record<string, string> = { approved: 'Costing approved', approved_changed: 'Changed since approval', draft: 'Draft costing' };
const RESULT: Record<string, string> = { profit: 'Profit', break_even: 'Break-even', loss: 'Loss' };
const MARGIN: Record<string, string> = { target_achieved: 'Target margin achieved', above_target: 'Margin above target', below_target: 'Margin below target' };
const SOURCE: Record<string, string> = {
  realised: 'average price actually charged this month', current: 'current selling price', assessed: 'assessed price',
  costing: 'current costing', approved_costing: 'approved costing', draft_costing: 'draft costing (not yet approved)',
  approved_and_draft_costing: 'approved costing, with draft costing for products not yet approved',
  expenses: 'recorded fixed expenses', assumption: 'consultant assumption',
};
const BASIS: Record<string, string> = {
  approved: 'Actual sales submitted for the month, with the approved costing',
  mixed: 'Actual sales submitted for the month, with the approved costing (draft costing where a product is not yet approved, marked as such)',
  draft: 'Actual sales submitted for the month, with draft costing (not yet approved)',
  current: 'Actual sales submitted for the month, with the costing current when this report was prepared',
};

/**
 * Which parts of a costing report its type shows (spec 2.10.2). A summary shows everything;
 * a report frozen before layout 2 also shows everything, so it reads as it did when released.
 */
export type CostingSections = { ingredients: boolean; overhead: boolean; costing: boolean; pricing: boolean; profitability: boolean; competitors: boolean };
export function costingSections(type: string | undefined, layout: number | undefined): CostingSections {
  const all = { ingredients: true, overhead: true, costing: true, pricing: true, profitability: true, competitors: true };
  if (!layout || layout < 2) return all;
  if (type === 'costing') return { ingredients: true, overhead: true, costing: true, pricing: false, profitability: false, competitors: false };
  if (type === 'pricing') return { ingredients: false, overhead: true, costing: false, pricing: true, profitability: false, competitors: true };
  if (type === 'profitability') return { ingredients: false, overhead: false, costing: false, pricing: false, profitability: true, competitors: true };
  return all;
}
const OUR_PRICE: Record<string, string> = { current: 'Current price', suggested: 'Suggested price', proposed: 'Proposed price' };
const YIELD_BASIS: Record<string, string> = { measured: 'Measured', estimated: 'Estimated' };
const COSTING_METHOD: Record<string, string> = { standard: 'No yield loss', yield_adjusted: 'Adjusted for yield', direct_usable: 'Priced as usable' };
const FREQUENCY = (f: string | null | undefined) => (f === 'one_off' ? 'One-off' : f === 'monthly' ? 'This month only' : humanize(f));

/** Where a report stands, in words: "in review", "approved but not yet released". */
const STATUS_PHRASE: Record<string, string> = {
  draft: 'a draft', review: 'in review, not yet approved', approved: 'approved but not yet released', rejected: 'rejected and being revised', released: 'released',
};

const INK = '#1f2328';
const MUTED = '#656d76';
const RULE = '#d0d7de';
const LOSS = '#b42318';
const WARN_BG = '#fff8e6';

export type PdfReport = {
  id: string;
  title: string;
  type: string;
  version_no: number;
  status: string;
  period?: string | null;
  approved_at?: string | null;
  released_at?: string | null;
  content: any;
};

type Node = any;

const h3 = (text: string): Node => ({ text, style: 'h3', margin: [0, 14, 0, 6] });
const small = (text: string, extra: Node = {}): Node => ({ text, style: 'small', ...extra });
const isNeg = (v: unknown) => typeof v === 'string' && v.startsWith('-');

/** A table with a header row, numbers right-aligned, repeated header on each page. */
function table(head: string[], rows: Node[][], numeric: boolean[], widths?: (string | number)[]): Node {
  return {
    table: {
      headerRows: 1,
      dontBreakRows: true,
      widths: widths ?? head.map((_, i) => (i === 0 ? '*' : 'auto')),
      body: [
        head.map((t, i) => ({ text: t, style: 'th', alignment: numeric[i] ? 'right' : 'left' })),
        ...rows.map((r) => r.map((c, i) => (typeof c === 'object' && c !== null ? { alignment: numeric[i] ? 'right' : 'left', ...c } : { text: String(c ?? '—'), alignment: numeric[i] ? 'right' : 'left' }))),
      ],
    },
    layout: {
      hLineWidth: (i: number, node: any) => (i === 0 || i === 1 || i === node.table.body.length ? 0.6 : 0.3),
      vLineWidth: () => 0,
      hLineColor: () => RULE,
      paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 3, paddingBottom: () => 3,
    },
    fontSize: 8.5,
    margin: [0, 0, 0, 4],
  };
}

/** Label and value pairs in two columns, as the "Figures" strips on screen. */
function figures(items: [string, Node][]): Node {
  const cells = items.map(([label, value]) => ({
    stack: [{ text: label, style: 'small' }, typeof value === 'object' ? { fontSize: 11, bold: true, ...value } : { text: String(value), fontSize: 11, bold: true }],
    margin: [0, 0, 8, 6],
  }));
  const rows: Node[][] = [];
  for (let i = 0; i < cells.length; i += 3) rows.push([cells[i], cells[i + 1] ?? {}, cells[i + 2] ?? {}]);
  return { table: { widths: ['*', '*', '*'], body: rows }, layout: 'noBorders', margin: [0, 2, 0, 4] };
}

function keyValues(items: [string, Node][]): Node {
  return {
    table: { widths: [130, '*'], body: items.map(([k, v]) => [{ text: k, style: 'small', margin: [0, 1, 0, 1] }, typeof v === 'object' ? v : { text: String(v) }]) },
    layout: 'noBorders',
  };
}

function notice(lines: Node, tone: 'warn' | 'loss' = 'warn'): Node {
  return {
    table: { widths: ['*'], body: [[{ stack: Array.isArray(lines) ? lines : [lines], margin: [6, 5, 6, 5], color: tone === 'loss' ? LOSS : INK }]] },
    layout: { fillColor: () => (tone === 'loss' ? '#fdecea' : WARN_BG), hLineWidth: () => 0, vLineWidth: () => 0 },
    margin: [0, 4, 0, 6],
  };
}

const unavailable = (why: string | null | undefined): Node => ({ text: `Not yet available. ${why ?? ''}`.trim(), color: MUTED, italics: true, margin: [0, 2, 0, 4] });
const names = (refs: { name?: string | null }[] | undefined | null) => (refs && refs.length ? refs.map((r) => r.name ?? 'Unnamed').join(', ') : '—');

// ── Phase 3 blocks ──────────────────────────────────────────────────────
function salesPerformance(d: any, f: Formatter): Node[] {
  if (!d?.available) return [unavailable(d?.reason ?? 'No sales recorded for this month.')];
  const range = d.toPeriod && d.toPeriod !== d.period;
  const rank = (id: string) => { const i = (d.bestSellers ?? []).indexOf(id); return i < 0 ? 99 : i; };
  const rows = [...d.items].sort((a: any, b: any) => rank(a.productId) - rank(b.productId))
    .map((i: any) => [i.name, f.plain(i.qtySold), f.money(i.revenue), f.pct(i.revenueSharePct), f.money(i.averagePrice)]);
  if (d.unmatched) rows.push([{ text: `Not matched to a recipe (${d.unmatched.lines} sales line${d.unmatched.lines === 1 ? '' : 's'})`, italics: true }, f.plain(d.unmatched.qtySold), f.money(d.unmatched.revenue), f.pct(d.unmatched.revenueSharePct), '—']);
  return [
    figures([
      ['Units sold', f.plain(d.totalQty)],
      ['Sales revenue', f.money(d.totalRevenue)],
      ...(d.unmatched ? [['Of which matched to recipes', f.money(d.matchedRevenue)] as [string, Node]] : []),
      ['Products sold', String(d.items.length)],
    ]),
    table(['Product', 'Units sold', 'Revenue', 'Share of revenue', 'Average price charged'], rows, [false, true, true, true, true]),
    small(`Actual sales as submitted for ${range ? `${f.monthLabel(d.period)} to ${f.monthLabel(d.toPeriod)}` : 'the month'}, not projections.`),
  ];
}

function contribution(d: any, f: Formatter): Node[] {
  if (!d?.items?.length) return [unavailable('No matched sales for this month.')];
  const order: string[] = d.rankings?.highestTotalContribution ?? [];
  const at = (id: string) => { const i = order.indexOf(id); return i < 0 ? 99 : i; };
  const rows = [...d.items].sort((a: any, b: any) => at(a.productId) - at(b.productId)).map((i: any) => {
    if (i.error) return [i.name, f.plain(i.qtySold), f.money(i.revenue), { text: i.error, colSpan: 5, color: MUTED, alignment: 'left' }, '', '', '', ''];
    const cost = i.costSource === 'draft' ? `${f.money(i.variableCost)}\n(draft)` : i.costVersion ? `${f.money(i.variableCost)}\n(approved v${i.costVersion})` : f.money(i.variableCost);
    return [
      i.name, f.plain(i.qtySold), f.money(i.revenue), f.money(i.averagePrice), cost,
      { text: f.money(i.contributionPerUnit), color: isNeg(i.contributionPerUnit) ? LOSS : INK, bold: isNeg(i.contributionPerUnit) },
      { text: f.money(i.totalContribution), color: isNeg(i.totalContribution) ? LOSS : INK, bold: isNeg(i.totalContribution) },
      f.pct(i.contributionMarginPct),
    ];
  });
  return [
    figures([['Total contribution', f.money(d.totalContribution)], ['Products with negative contribution', String(d.negativeContribution?.length ?? 0)]]),
    table(['Product', 'Units sold', 'Revenue', 'Price charged', 'Direct cost per unit', 'Contribution per unit', 'Total contribution', 'Margin'], rows,
      [false, true, true, true, true, true, true, true], ['*', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto']),
    small(`Contribution is price less direct cost, before overhead. It is not net profit. ${d.costBasisNote ?? ''}`),
  ];
}

function breakEven(d: any, f: Formatter): Node[] {
  if (!d) return [];
  if (d.error) return [figures([['Fixed costs for the month', f.money(d.fixedCosts)]]), unavailable(`${d.error}.`)];
  const none = d.warnings?.includes('NON_POSITIVE_CONTRIBUTION');
  const u = d.unclassifiedExpenses && d.unclassifiedExpenses.count > 0 ? d.unclassifiedExpenses : null;
  const out: Node[] = [];
  if (u) out.push(notice(`${u.count} expense${u.count === 1 ? '' : 's'} for this month (${f.money(u.total)}) ${u.count === 1 ? 'is' : 'are'} not yet marked fixed or variable, so ${u.count === 1 ? 'it is' : 'they are'} left out of fixed costs below.`));
  out.push(figures([
    ['Fixed costs for the month', f.money(d.fixedCosts)],
    ['Selling price per unit', f.money(d.price)],
    ['Variable cost per unit', f.money(d.variableCost)],
    ['Contribution per unit', { text: f.money(d.contributionPerUnit), color: none ? LOSS : INK }],
    ...(none ? [] : [['Break-even quantity', `${f.plain(d.breakEvenQuantity)} units`], ['Break-even revenue', f.money(d.breakEvenRevenue)]] as [string, Node][]),
    ...(d.qtySold ? [['Sold this month', `${f.plain(d.qtySold)} units`]] as [string, Node][] : []),
  ]));
  if (none) out.push(notice('The selling price does not cover the variable cost, so no amount of sales breaks even. Raise the price or reduce the cost.', 'loss'));
  if (d.sources) {
    out.push(small(`Price: ${SOURCE[d.sources.price ?? ''] ?? '—'}. Variable cost: ${SOURCE[d.sources.variableCost ?? ''] ?? '—'}. Fixed costs: ${SOURCE[d.sources.fixedCosts ?? ''] ?? '—'}. Fixed costs already hold the overhead expenses, so overhead is not added a second time.`));
  }
  return out;
}

function menuCounts(counts: Record<string, number>): Node {
  return figures(Object.entries(MENU_CLASSES).map(([k, c]) => [c.title, String(counts?.[k] ?? 0)] as [string, Node]));
}

function menuEngineering(d: any, f: Formatter): Node[] {
  if (!d?.items?.length) return [unavailable(d?.reason ?? 'No reviewed, costed sales for this month, so nothing can be classified.')];
  const rows = d.items.map((i: any) => {
    const c = MENU_CLASSES[i.class] ?? { one: humanize(i.class), meaning: '', action: '' };
    return [
      i.name, f.plain(i.qtySold), f.money(i.revenue), f.money(i.contributionPerUnit), f.money(i.totalContribution),
      { stack: [{ text: c.one, bold: true }, { text: c.meaning, style: 'small' }] },
      { text: i.observation ?? c.action, color: i.observation ? INK : MUTED, fontSize: 8 },
    ];
  });
  const out: Node[] = [
    menuCounts(d.counts),
    table(['Product', 'Units sold', 'Revenue', 'Contribution per unit', 'Total contribution', 'Class', 'Observation'], rows,
      [false, true, true, true, true, false, false], [70, 'auto', 'auto', 'auto', 'auto', 80, '*']),
  ];
  if (d.skipped?.length) out.push(small(`Not classified: ${d.skipped.map((s: any) => `${s.name ?? 'Unnamed'} (${String(s.reason).toLowerCase()})`).join('; ')}.`));
  out.push(small(`${d.rule ?? ''} Averages: ${f.plain(d.averageQty)} units and ${f.money(d.averageContribution)} per unit.`));
  return out;
}

function dashboard(d: any, f: Formatter): Node[] {
  const out: Node[] = [];
  out.push(h3('Business overview'), figures([
    ['Menu products', String(d.overview?.products ?? 0)],
    ['Products costed', String(d.overview?.productsCosted ?? 0)],
    ['With approved costing', String(d.overview?.productsWithApprovedPrices ?? 0)],
    ['Revenue for the month', d.overview?.totalRevenue ? f.money(d.overview.totalRevenue) : 'No sales yet'],
  ]));
  const cp = d.costingPricing ?? {};
  out.push(h3('Costing and pricing'), figures([
    ['Direct cost, one of each', f.money(cp.totalDirectCost)],
    ['Priced below the recommended price', { text: String(cp.belowRecommended?.length ?? 0), color: cp.belowRecommended?.length ? LOSS : INK }],
    ['Selling at or below direct cost', { text: String(cp.lowOrNegativeContribution?.length ?? 0), color: cp.lowOrNegativeContribution?.length ? LOSS : INK }],
  ]));
  if (cp.belowRecommended?.length) out.push(small(`Below recommended: ${cp.belowRecommended.map((p: any) => `${p.name} (${f.money(p.currentPrice, 0)} against ${f.money(p.suggestedPrice, 0)})`).join('; ')}.`));
  if (cp.productsOnDraftCosting) out.push(small(`${cp.productsOnDraftCosting} product${cp.productsOnDraftCosting === 1 ? ' is' : 's are'} on draft costing, not yet approved.`));

  out.push(h3('Sales performance (actual sales)'));
  out.push(d.sales?.available
    ? figures([
        ['Sales revenue', f.money(d.sales.totalRevenue)],
        ['Units sold', f.plain(d.sales.totalQty)],
        ['Best seller', names(d.sales.bestSeller ? [d.sales.bestSeller] : [])],
        ['Highest revenue', names(d.sales.topRevenue ? [d.sales.topRevenue] : [])],
        ['Lowest selling', names(d.sales.lowestSelling)],
      ])
    : unavailable(d.sales?.reason ?? 'No sales recorded for this month.'));

  const p = d.profitability ?? {};
  out.push(h3('Profitability'));
  if (p.available) {
    out.push(figures([
      ['Total contribution', f.money(p.totalContribution)],
      ['Average contribution margin', f.pct(p.averageContributionMarginPct)],
      ['Highest contribution', names(p.highestContribution)],
      ['Lowest contribution', names(p.lowestContribution)],
      ['Negative contribution', { text: p.negativeContribution?.length ? names(p.negativeContribution) : 'None', color: p.negativeContribution?.length ? LOSS : INK }],
    ]));
    if (p.note) out.push(small(p.note));
  } else out.push(unavailable(`${p.reason ?? ''}.`));

  const be = d.breakEven;
  out.push(h3(`Break-even${be?.scope === 'product' && be?.name ? `: ${be.name}` : ''}`), ...breakEven(be, f));

  const m = d.menuEngineering ?? {};
  out.push(h3('Menu engineering'));
  out.push(m.available && m.counts ? menuCounts(m.counts) : unavailable(`${m.reason ?? ''}.`));
  if (m.skipped > 0) out.push(small(`${m.skipped} product${m.skipped === 1 ? ' is' : 's are'} left unclassified until sales are reviewed and costs calculated.`));
  return out;
}

// ── Phase 2 costing ─────────────────────────────────────────────────────
function costingSummary(recipes: any[], f: Formatter, sec: CostingSections): Node {
  // A costing report stops at cost; prices and results belong to the pricing and profitability reports.
  if (!sec.pricing && !sec.profitability) {
    return table(['Product', 'Batch direct cost', 'Saleable output', 'Direct cost per unit'],
      recipes.map((r) => [
        { stack: [{ text: r.name }, ...(r.costing_status && r.costing_status !== 'approved' ? [{ text: COSTING_TAG[r.costing_status], style: 'small' }] : [])] },
        f.money(r.batch_direct_cost), `${f.plain(r.expected_saleable_output)} ${r.output_unit ?? ''}`.trim(), f.money(r.direct_cost_per_unit),
      ]), [false, true, true, true]);
  }
  const today = recipes.some((r) => r.current_price && r.current_status);
  const head = ['Product', 'Direct cost per unit', ...(today ? ['You charge today', 'Result today'] : []), 'Assessed price', 'Margin', 'Result at assessed price'];
  const numeric = [false, true, ...(today ? [true, false] : []), true, true, false];
  const rows = recipes.map((r) => [
    { stack: [{ text: r.name }, ...(r.costing_status && r.costing_status !== 'approved' ? [{ text: COSTING_TAG[r.costing_status], style: 'small' }] : [])] },
    f.money(r.direct_cost_per_unit),
    ...(today ? [
      f.money(r.current_price),
      r.current_status
        ? { text: isNeg(r.current_profit) ? `Loses ${f.money(String(r.current_profit).slice(1))}` : `Earns ${f.money(r.current_profit)}`, color: isNeg(r.current_profit) ? LOSS : INK }
        : '—',
    ] : []),
    f.money(r.evaluated_price),
    f.pct(r.actual_margin_pct),
    { text: r.profitability_status ? RESULT[r.profitability_status] ?? humanize(r.profitability_status) : 'Not priced', color: r.profitability_status === 'loss' ? LOSS : INK },
  ]);
  return table(head, rows, numeric);
}

/** Spec 2.10.2 "Ingredient costing": purchase, conversion, yield and usable unit cost. */
function ingredientRegister(items: any[], f: Formatter): Node[] {
  if (!items?.length) return [unavailable('No ingredients were recorded.')];
  const rows = items.map((i: any) => {
    const pack = `${f.plain(i.pack_count)} × ${f.plain(i.qty_per_pack, 3)} ${i.purchase_unit ?? ''}`.trim();
    const custom = i.custom_unit ? `\n1 ${i.custom_unit} = ${f.plain(i.custom_unit_qty, 3)} ${i.custom_unit_content}` : '';
    return [
      { stack: [{ text: i.name }, { text: [i.supplier, i.category].filter(Boolean).join(' · ') || ' ', style: 'small' }] },
      `${pack}${custom}`,
      { stack: [{ text: f.money(i.price) }, { text: i.price_date ? f.date(i.price_date) : ' ', style: 'small' }] },
      `${f.plain(i.purchased_std_qty, 3)} ${i.standard_unit ?? ''}`.trim(),
      `${f.money(i.cost_per_standard_unit, 4)} / ${i.standard_unit ?? 'unit'}`,
      i.yield_pct ? { stack: [{ text: `${f.pct(i.yield_pct)} usable` }, { text: YIELD_BASIS[i.yield_method] ?? 'Not stated', style: 'small' }] } : 'No loss',
      `${f.money(i.usable_unit_cost, 4)} / ${i.standard_unit ?? 'unit'}`,
    ];
  });
  return [
    table(['Ingredient', 'Bought as', 'Price paid', 'Quantity bought', 'Cost per unit', 'Yield', 'Usable unit cost'], rows,
      [false, false, true, true, true, false, true], ['*', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto']),
    small('Usable unit cost is the cost of each unit that ends up in the dish, after trimming and cooking loss. Estimated yields have not been measured in the kitchen.'),
  ];
}

/** Spec 2.10.2 "Overhead": expenses, period, basis, assumptions and the resulting rate. */
function overheadBasis(o: any, rate: string | null | undefined, f: Formatter): Node[] {
  if (!o) return [unavailable('No overhead recovery rate had been approved.')];
  const projected = o.method === 'projected';
  const period = projected ? 'One projected month' : String(o.assessment_period ?? '').split('..').map((p: string) => f.monthLabel(p)).join(' to ');
  const out: Node[] = [figures([
    ['Basis', projected ? 'Projected figures' : 'Historical figures'],
    ['Assessment period', period],
    ['Total overhead', f.money(o.total_overhead)],
    [projected ? 'Projected revenue' : 'Total revenue', f.money(o.total_revenue)],
    ['Overhead recovery rate', `${f.rateAsPct(rate ?? o.rate)} of selling price`],
    ['Approved', f.date(o.approved_at)],
  ])];
  if (o.months?.length > 1) {
    out.push(table(['Month', 'Overhead', 'Revenue'], o.months.map((m: any) => [f.monthLabel(m.period), f.money(m.overhead), f.money(m.revenue)]), [false, true, true], ['*', 80, 80]));
  }
  if (o.expenses?.length) {
    out.push(table(['Operating expense', 'Frequency', 'Per month', 'Months', 'In the period'],
      o.expenses.map((e: any) => [{ stack: [{ text: e.description }, ...(e.category ? [{ text: e.category, style: 'small' }] : [])] }, FREQUENCY(e.frequency), f.money(e.monthly_amount), String(e.months), f.money(e.total)]),
      [false, false, true, true, true]));
  }
  if (o.expensesChanged) out.push(notice('The expenses for this period have changed since the rate was approved. The rate still uses the totals above, as approved, until it is recalculated and approved again.'));
  out.push(small(`Overhead = total overhead ÷ total revenue for the period. It is recovered as a share of each selling price and is not added again after pricing.${o.assumptions ? ` Assumptions: ${o.assumptions}` : ''}`));
  return out;
}

function competitorBlock(r: any, f: Formatter): Node[] {
  const c = r.competitors;
  if (!c || !(c.records?.length || c.count)) return [];
  const out: Node[] = [{ text: 'Competitor benchmarking', bold: true, margin: [0, 6, 0, 2] }];
  if (c.count > 0) out.push(small(`${c.count} comparable price${c.count === 1 ? '' : 's'} in the average: average ${f.money(c.average)}, lowest ${f.money(c.low)}, highest ${f.money(c.high)}.`));
  else out.push(small('No comparable competitor price is included in the average.'));
  if (c.records?.length) {
    out.push(table(['Competitor', 'Product', 'Portion', 'Price', 'Observed', 'In the average'],
      c.records.map((x: any) => [
        { stack: [{ text: x.competitor }, ...(x.location ? [{ text: x.location, style: 'small' }] : [])] },
        x.product, x.portion_size ?? '—', f.money(x.price), x.observed_on ? f.date(x.observed_on) : '—',
        x.include_in_average && x.comparable !== false ? 'Yes' : { text: `No${x.exclusion_reason ? `: ${x.exclusion_reason}` : x.comparable === false ? ': not comparable' : ''}`, color: MUTED },
      ]), [false, false, false, true, false, false], ['auto', '*', 'auto', 'auto', 'auto', 'auto']));
  }
  const cmp = (c.comparison ?? []).filter((x: any) => x.price !== null);
  if (cmp.length && c.average) {
    out.push(table(['Our price', 'Price', 'Against the average', 'Position'],
      cmp.map((x: any) => [OUR_PRICE[x.kind] ?? humanize(x.kind), f.money(x.price),
        x.difference === null ? '—' : `${isNeg(x.difference) ? '' : '+'}${f.money(x.difference)} (${isNeg(x.differencePct) ? '' : '+'}${f.pct(x.differencePct)})`,
        x.position === null ? '—' : x.position === 'at' ? 'At the average' : `${x.position === 'below' ? 'Below' : 'Above'} the average`]),
      [false, true, true, false], ['*', 'auto', 'auto', 'auto']));
  }
  out.push(small('Competitor prices are a reference for judgement. They never change the suggested price.'));
  return out;
}

/** "20 kg", "38 portions", "1 plate". */
const measured = (f: Formatter, qty: unknown, unit: string) =>
  `${f.plain(qty as string)} ${/^(kg|g|mg|l|ml|cl|oz|lb)$/i.test(unit) || String(qty).replace(/\.0+$/, '') === '1' || unit.endsWith('s') ? unit : `${unit}s`}`;

function recipeSection(r: any, f: Formatter, sec: CostingSections): Node[] {
  const unit = r.output_unit ?? 'unit';
  const priced = sec.pricing || sec.profitability;
  // Reports frozen before production output had a unit of its own counted both the same way.
  const made = r.production_unit ?? unit;
  const makes = `Makes ${measured(f, r.expected_output, made)}, ${made === unit ? f.plain(r.expected_saleable_output) : measured(f, r.expected_saleable_output, unit)} saleable`;
  const tags = [COSTING_TAG[r.costing_status], ...(priced ? [r.profitability_status ? RESULT[r.profitability_status] : 'Not priced',
    r.margin_status && r.profitability_status === 'profit' ? MARGIN[r.margin_status] : null] : [])].filter(Boolean).join(' · ');
  const out: Node[] = [
    { text: r.name, style: 'h3', margin: [0, 16, 0, 1] },
    small([r.category, r.portion_size && `Portion ${r.portion_size}`, makes].filter(Boolean).join('. ') + (tags ? `.  ${tags}` : '')),
  ];
  if (priced) {
    if (r.evaluated_price) {
      out.push(figures([
        [`${humanize(r.evaluated_price_type)} price per ${unit}`, f.money(r.evaluated_price)],
        ['Direct cost', f.money(r.direct_cost_per_unit)],
        ['Allocated overhead', f.money(r.overhead_amount)],
        [isNeg(r.profit) ? 'Loss' : 'Profit', { text: f.money(isNeg(r.profit) ? String(r.profit).slice(1) : r.profit), color: isNeg(r.profit) ? LOSS : INK }],
        ['Margin', f.pct(r.actual_margin_pct)],
        ['Total cost', f.money(r.total_cost)],
      ]));
    } else out.push({ text: 'No price was set for this product.', color: MUTED, margin: [0, 4, 0, 4] });
    if (r.current_price && r.current_profit && r.evaluated_price_type !== 'current') {
      out.push(notice(`At the ${f.money(r.current_price)} charged today, each ${unit} ${isNeg(r.current_profit) ? `loses ${f.money(String(r.current_profit).slice(1))}` : `earns ${f.money(r.current_profit)}`}${r.current_margin_pct ? ` (${f.pct(r.current_margin_pct)} margin)` : ''}.`,
        isNeg(r.current_profit) ? 'loss' : 'warn'));
    }
  }
  const pricing: [string, Node][] = sec.pricing ? [
    ['Target profit margin', f.rateAsPct(r.target_margin)],
    ['Suggested price', f.money(r.suggested_price)],
    ['Rounded price', f.money(r.rounded_price)],
    ['Current price', f.money(r.current_price)],
    ...(r.proposed_price ? [['Proposed price', f.money(r.proposed_price)]] as [string, Node][] : []),
  ] : [];
  const profitability: [string, Node][] = sec.profitability ? [
    ['Food cost', `${f.pct(r.food_cost_pct)} of price`],
    ...(r.total_cost_pct ? [
      ['Packaging cost', `${f.pct(r.packaging_cost_pct)} of price`], ['Direct cost', `${f.pct(r.direct_cost_pct)} of price`],
      ['Overhead', `${f.pct(r.overhead_pct)} of price`], ['Total cost', `${f.pct(r.total_cost_pct)} of price`],
    ] as [string, Node][] : []),
  ] : [];
  const costing: [string, Node][] = sec.costing ? [
    ['Ingredients per batch', f.money(r.ingredient_cost)], ['Packaging', f.money(r.packaging_cost)], ['Direct labour', f.money(r.labour_cost)],
    ['Other direct costs', f.money(r.other_cost)], ['Batch direct cost', f.money(r.batch_direct_cost)],
    ['Expected output', `${f.plain(r.expected_output)} ${made}`], ['Expected saleable output', `${f.plain(r.expected_saleable_output)} ${unit}`],
    ['Direct cost per saleable unit', f.money(r.direct_cost_per_unit)],
  ] : [];
  const left = [...pricing, ...profitability];
  if (left.length && costing.length) out.push({ columns: [keyValues(left), keyValues(costing)], columnGap: 16, margin: [0, 4, 0, 4] });
  else if (left.length || costing.length) out.push({ ...keyValues(left.length ? left : costing), margin: [0, 4, 0, 4] });
  if (sec.costing && r.lines?.length) {
    out.push(table(['Ingredient', 'Quantity', 'Cost per batch'], r.lines.map((l: any) => [l.ingredient, `${f.plain(l.qty, 3)} ${l.unit}`, f.money(l.line_cost)]), [false, true, true]));
  }
  if (sec.competitors) out.push(...competitorBlock(r, f));
  return out;
}

// ── Document ────────────────────────────────────────────────────────────
export function reportDocument(report: PdfReport, opts: { timeZone: string; audience: 'staff' | 'client' }): Node {
  const c = report.content ?? {};
  const f = formatter(c.business?.currency, opts.timeZone);
  const a = c.analysis;
  const released = report.status === 'released';
  const business = c.business?.business_name ?? '';
  const typeLabel = TYPE_LABEL[c.reportType ?? report.type] ?? humanize(report.type);

  const info: [string, Node][] = [];
  if (c.business) {
    info.push(['Business', `${c.business.business_name}${c.business.reg_number ? ` (reg. ${c.business.reg_number})` : ''}`], ['Owner', c.business.client_name ?? '—']);
  }
  info.push(['Report', typeLabel]);
  if (c.period) info.push(['Period', f.monthLabel(c.period)]);
  info.push(['Version', `${report.version_no}${released ? `, released ${f.date(report.released_at)}`
    : report.status === 'approved' ? `, approved ${f.date(report.approved_at)}, not yet released` : `, ${STATUS_PHRASE[report.status] ?? report.status}`}`]);
  info.push(['Overhead recovery rate', c.overheadRate
    ? `${f.rateAsPct(c.overheadRate)} of selling price${c.overhead ? ` (${c.overhead.method === 'projected' ? 'projected figures' : 'historical figures'})` : ''}${c.overhead?.effective_from ? ` from ${f.date(c.overhead.effective_from)}` : ''}`
    : 'Not set']);
  if (a) info.push(['Data used', BASIS[c.dataStatus?.costing ?? 'current'] ?? BASIS.current!]);
  info.push(['Figures as at', f.dateTime(c.generatedAt)], ['Calculation version', c.engineVersion ?? '—']);

  const body: Node[] = [
    { text: report.title, style: 'h1' },
    { text: `${typeLabel}${c.period ? `, ${f.monthLabel(c.period)}` : ''}`, color: MUTED, margin: [0, 0, 0, 10] },
    keyValues(info),
  ];
  if (!released) {
    body.push(notice(`This copy of version ${report.version_no} was made while the report is ${STATUS_PHRASE[report.status] ?? report.status}. It has not been released to the client${report.status === 'approved' ? '' : ' and its figures may still change'}.`));
  }
  if (c.warnings?.length) {
    body.push(notice([
      { text: a ? 'These products were still being costed and are left out of this analysis:' : 'Some figures were not up to date when this report was prepared:', margin: [0, 0, 0, 2] },
      { ul: c.warnings },
    ]));
  }
  if (c.observations) body.push(h3('Observations and recommendations'), { text: c.observations, lineHeight: 1.25 });

  if (a?.dashboard) body.push(...dashboard(a.dashboard, f));
  if (a?.salesPerformance) body.push(h3('Sales performance'), ...salesPerformance(a.salesPerformance, f));
  if (a?.contribution) body.push(h3('Product profitability'), ...contribution(a.contribution, f));
  if (a?.breakEven) body.push(h3('Break-even analysis'), ...breakEven(a.breakEven, f));
  if (a?.menuEngineering) body.push(h3('Menu engineering'), ...menuEngineering(a.menuEngineering, f));
  if (!a) {
    const recipes: any[] = c.recipes ?? [];
    const sec = costingSections(c.reportType ?? report.type, c.layout);
    if (recipes.length === 0) body.push({ text: 'This report has no products.', color: MUTED, margin: [0, 10, 0, 0] });
    else {
      body.push(h3('Summary'), costingSummary(recipes, f, sec));
      for (const r of recipes) {
        const long = (r.lines?.length ?? 0) + (sec.competitors ? r.competitors?.records?.length ?? 0 : 0);
        body.push({ stack: recipeSection(r, f, sec), unbreakable: long < 12 });
      }
    }
    // Reference sections after the products, as an appendix to the figures above.
    if (sec.overhead) body.push(h3('Overhead'), ...overheadBasis(c.overhead, c.overheadRate, f));
    if (sec.ingredients && c.ingredients) body.push(h3('Ingredient costing'), ...ingredientRegister(c.ingredients, f));
  }

  return {
    pageSize: 'A4',
    pageMargins: [40, 56, 40, 50],
    info: { title: `${report.title} (version ${report.version_no})`, author: 'Ellen Great Consulting', subject: typeLabel, creator: 'Ellen Great costing system' },
    ...(released ? {} : { watermark: { text: 'NOT RELEASED', color: '#b42318', opacity: 0.07, bold: true } }),
    header: () => ({
      columns: [
        { text: 'Ellen Great Consulting', bold: true, color: INK },
        { text: business, alignment: 'right', color: MUTED },
      ],
      margin: [40, 24, 40, 0],
      fontSize: 8.5,
    }),
    footer: (page: number, pages: number) => ({
      columns: [
        { text: `Confidential · ${report.title}, version ${report.version_no}${opts.audience === 'staff' && !released ? ' · not released' : ''}`, color: MUTED },
        { text: `Page ${page} of ${pages}`, alignment: 'right', color: MUTED },
      ],
      margin: [40, 16, 40, 0],
      fontSize: 8,
    }),
    content: body,
    defaultStyle: { font: 'Roboto', fontSize: 9.5, color: INK, lineHeight: 1.15 },
    styles: {
      h1: { fontSize: 18, bold: true, margin: [0, 0, 0, 2] },
      h3: { fontSize: 12, bold: true },
      th: { bold: true, fontSize: 8, color: MUTED },
      small: { fontSize: 8, color: MUTED },
    },
  };
}

/** The finished PDF. */
export async function renderReportPdf(report: PdfReport, opts: { timeZone: string; audience: 'staff' | 'client' }): Promise<Buffer> {
  return pdfmake.createPdf(reportDocument(report, opts)).getBuffer();
}

/** A safe download name: "Menu costing, December 2026 v2.pdf". */
export const pdfFilename = (r: { title: string; version_no: number }) => `${r.title} v${r.version_no}`.replace(/[^\w.,\- ]/g, '_').slice(0, 150) + '.pdf';
