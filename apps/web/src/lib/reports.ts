/** Report types (spec 2.10.2 and 3.7). Phase 3 types cover one month of sales. */
export const REPORT_TYPES = [
  { value: 'costing', label: 'Costing', needsPeriod: false },
  { value: 'pricing', label: 'Pricing', needsPeriod: false },
  { value: 'profitability', label: 'Profitability', needsPeriod: false },
  { value: 'summary', label: 'Costing and pricing summary', needsPeriod: false },
  { value: 'sales_performance', label: 'Product sales performance', needsPeriod: true },
  { value: 'product_profitability', label: 'Product profitability', needsPeriod: true },
  { value: 'break_even', label: 'Break-even analysis', needsPeriod: true },
  { value: 'menu_engineering', label: 'Menu engineering', needsPeriod: true },
  { value: 'dashboard', label: 'Business performance dashboard', needsPeriod: true },
] as const;

export const reportTypeLabel = (t: string) => REPORT_TYPES.find((x) => x.value === t)?.label ?? t.replace(/_/g, ' ');
export const reportNeedsPeriod = (t: string) => !!REPORT_TYPES.find((x) => x.value === t)?.needsPeriod;

/**
 * Which parts of a costing report its type shows (spec 2.10.2). A summary shows everything;
 * a report frozen before layout 2 also shows everything, so it reads as it did when released.
 * Mirrors costingSections in the API's report-pdf.ts, so screen and PDF agree.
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

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const rows = (table: unknown[][]) => table.map((r) => r.map(cell).join(',')).join('\r\n');

/**
 * A report's frozen figures as a spreadsheet (CSV, opens in Excel). Values are copied from
 * the snapshot exactly as calculated; nothing is recomputed.
 */
export function reportToCsv(title: string, content: any): string {
  const c = content ?? {};
  const out: unknown[][] = [
    [title],
    ['Business', c.business?.business_name ?? ''],
    ['Period', c.period ?? ''],
    ['Figures as at', c.generatedAt ?? ''],
    ['Calculation version', c.engineVersion ?? ''],
    ['Overhead recovery rate (fraction of price)', c.overheadRate ?? ''],
    ['Overhead basis', c.overhead?.method ?? ''],
    [],
  ];
  const a = c.analysis ?? {};
  if (a.salesPerformance?.items?.length) {
    out.push(['Sales performance (actual sales)'], ['Product', 'Units sold', 'Revenue', 'Share of revenue %', 'Average price charged']);
    for (const i of a.salesPerformance.items) out.push([i.name, i.qtySold, i.revenue, i.revenueSharePct, i.averagePrice]);
    out.push([]);
  }
  if (a.contribution?.items?.length) {
    out.push(['Product profitability (contribution, before overhead)'], [a.contribution.costBasisNote ?? ''],
      ['Product', 'Units sold', 'Revenue', 'Price charged', 'Direct cost per unit', 'Cost source', 'Approved version', 'Contribution per unit', 'Total contribution', 'Contribution margin %']);
    for (const i of a.contribution.items) out.push([i.name, i.qtySold, i.revenue, i.averagePrice, i.variableCost, i.costSource ?? '', i.costVersion ?? '', i.contributionPerUnit, i.totalContribution, i.contributionMarginPct]);
    out.push([]);
  }
  const be = a.breakEven ?? a.dashboard?.breakEven;
  if (be) {
    out.push(['Break-even'], ['Fixed costs', be.fixedCosts], ['Selling price per unit', be.price], ['Variable cost per unit', be.variableCost],
      ['Contribution per unit', be.contributionPerUnit], ['Break-even quantity', be.breakEvenQuantity], ['Break-even revenue', be.breakEvenRevenue], []);
  }
  if (a.menuEngineering?.items?.length) {
    out.push(['Menu engineering'], ['Product', 'Units sold', 'Revenue', 'Contribution per unit', 'Total contribution', 'Class', 'Observation']);
    for (const i of a.menuEngineering.items) out.push([i.name, i.qtySold, i.revenue, i.contributionPerUnit, i.totalContribution, i.class, i.observation]);
    out.push([]);
  }
  if (!c.analysis && c.recipes?.length) {
    out.push(['Costing and pricing'], [
      'Product', 'Category', 'Ingredient cost per batch', 'Packaging', 'Labour', 'Other direct', 'Batch direct cost', 'Saleable output', 'Direct cost per unit',
      'Target margin (fraction)', 'Suggested price', 'Rounded price', 'Current price', 'Proposed price', 'Assessed at', 'Assessed price', 'Overhead per unit', 'Total cost per unit',
      'Profit per unit', 'Actual margin %', 'Food cost %', 'Packaging cost %', 'Direct cost %', 'Overhead %', 'Total cost %', 'Result', 'Margin against target',
      'Profit at current price', 'Competitor average', 'Competitor low', 'Competitor high',
    ]);
    for (const r of c.recipes) {
      out.push([
        r.name, r.category, r.ingredient_cost, r.packaging_cost, r.labour_cost, r.other_cost, r.batch_direct_cost, r.expected_saleable_output, r.direct_cost_per_unit,
        r.target_margin, r.suggested_price, r.rounded_price, r.current_price, r.proposed_price, r.evaluated_price_type, r.evaluated_price, r.overhead_amount, r.total_cost,
        r.profit, r.actual_margin_pct, r.food_cost_pct, r.packaging_cost_pct, r.direct_cost_pct, r.overhead_pct, r.total_cost_pct, r.profitability_status, r.margin_status,
        r.current_profit, r.competitors?.average, r.competitors?.low, r.competitors?.high,
      ]);
    }
    out.push([]);
    const sec = costingSections(c.reportType, c.layout);
    if (sec.ingredients && c.ingredients?.length) {
      out.push(['Ingredients'], ['Ingredient', 'Supplier', 'Category', 'Packs', 'Quantity per pack', 'Pack unit', 'Price', 'Price date', 'Quantity bought (recipe unit)', 'Recipe unit', 'Cost per unit', 'Usable quantity', 'Yield %', 'Loss %', 'Yield basis', 'Usable cost per unit', 'Costing method']);
      for (const i of c.ingredients) out.push([i.name, i.supplier, i.category, i.pack_count, i.qty_per_pack, i.purchase_unit, i.price, i.price_date, i.purchased_std_qty, i.standard_unit, i.cost_per_standard_unit, i.usable_qty, i.yield_pct, i.loss_pct, i.yield_method, i.usable_unit_cost, i.costing_method]);
      out.push([]);
    }
    const o = c.overhead;
    if (sec.overhead && o) {
      out.push(['Overhead'], ['Basis', o.method], ['Assessment period', o.assessment_period], ['Total overhead', o.total_overhead], ['Total revenue', o.total_revenue],
        ['Overhead recovery rate (fraction of price)', o.rate ?? c.overheadRate], ['Approved', o.approved_at ?? ''], ['Assumptions', o.assumptions ?? '']);
      if (o.months?.length) {
        out.push(['Month', 'Overhead', 'Revenue']);
        for (const m of o.months) out.push([m.period, m.overhead, m.revenue]);
      }
      if (o.expenses?.length) {
        out.push(['Operating expense', 'Category', 'Frequency', 'Per month', 'Months', 'In the period']);
        for (const e of o.expenses) out.push([e.description, e.category, e.frequency, e.monthly_amount, e.months, e.total]);
      }
      if (o.expensesChanged) out.push(['Note', 'The expenses for this period have changed since the rate was approved; the rate uses the totals as approved.']);
      out.push([]);
    }
    if (sec.competitors && c.recipes.some((r: any) => r.competitors?.records?.length)) {
      out.push(['Competitor prices'], ['Our product', 'Competitor', 'Location', 'Their product', 'Portion', 'Price', 'Observed', 'Source', 'In the average', 'Reason left out']);
      for (const r of c.recipes) {
        for (const x of r.competitors?.records ?? []) {
          out.push([r.name, x.competitor, x.location, x.product, x.portion_size, x.price, x.observed_on, x.source, x.include_in_average && x.comparable !== false ? 'yes' : 'no', x.exclusion_reason ?? (x.comparable === false ? 'not comparable' : '')]);
        }
      }
      out.push([]);
    }
  }
  if (c.observations) out.push(['Consultant observations and recommendations'], [c.observations]);
  return rows(out);
}

export function downloadCsv(filename: string, csv: string) {
  // The byte-order mark makes Excel read ₦ and accented names correctly.
  downloadBlob(filename, new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
}

/** Saves a file the browser already holds (a CSV built here, or a PDF from the API). */
export function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.replace(/[^\w.\- ]/g, '_');
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
