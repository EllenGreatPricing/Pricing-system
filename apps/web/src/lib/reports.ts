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
    if (c.ingredients?.length) {
      out.push(['Ingredients'], ['Ingredient', 'Packs', 'Quantity per pack', 'Pack unit', 'Price', 'Price date', 'Quantity bought (recipe unit)', 'Recipe unit', 'Cost per unit', 'Usable quantity', 'Yield %', 'Loss %', 'Yield basis', 'Usable cost per unit', 'Costing method']);
      for (const i of c.ingredients) out.push([i.name, i.pack_count, i.qty_per_pack, i.purchase_unit, i.price, i.price_date, i.purchased_std_qty, i.standard_unit, i.cost_per_standard_unit, i.usable_qty, i.yield_pct, i.loss_pct, i.yield_method, i.usable_unit_cost, i.costing_method]);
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
