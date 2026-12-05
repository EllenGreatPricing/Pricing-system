import { D, type Dec, type Num, type Result, abort, guard, num, ok, sum } from './result';

/** §2.4.4 Sum of overhead ÷ sum of revenue. Never the average of monthly percentages. */
export function overheadRecoveryRate(
  months: { overhead: Num; revenue: Num }[],
): Result<{ totalOverhead: Dec; totalRevenue: Dec; rate: Dec }> {
  return guard(() => {
    if (months.length === 0) abort('NO_REVENUE', 'At least one period is required', 'months');
    const totalOverhead = sum(months.map((m, i) => num(m.overhead, `months.${i}.overhead`, { min: 'zero' })));
    const totalRevenue = sum(months.map((m, i) => num(m.revenue, `months.${i}.revenue`, { min: 'zero' })));
    if (totalRevenue.isZero()) abort('NO_REVENUE', 'Total revenue for the period is zero', 'months');
    return ok({ totalOverhead, totalRevenue, rate: totalOverhead.div(totalRevenue) });
  });
}

/** §2.6.3 Direct cost ÷ (1 − overhead rate − margin). Rates are fractions (0.2 = 20%). */
export function suggestedPrice(directCost: Num, overheadRate: Num, margin: Num): Result<Dec> {
  return guard(() => {
    const d = num(directCost, 'directCost', { min: 'zero' });
    const r = num(overheadRate, 'overheadRate', { min: 'zero' });
    const m = num(margin, 'margin', { min: 'zero' });
    const divisor = new D(1).minus(r).minus(m);
    if (divisor.lte(0)) abort('RATE_TOO_HIGH', 'Overhead rate plus target margin must be below 100%', 'margin');
    return ok(d.div(divisor));
  });
}

/** §2.4.7, §2.6.4 Breakdown of a price. Overhead is part of the price, never added again. */
export function priceBreakdown(
  price: Num,
  directCost: Num,
  overheadRate: Num,
): Result<{ direct: Dec; overhead: Dec; profit: Dec; profitPct: Dec }> {
  return guard(() => {
    const p = num(price, 'price', { min: 'positive' });
    const direct = num(directCost, 'directCost', { min: 'zero' });
    const r = num(overheadRate, 'overheadRate', { min: 'zero' });
    const overhead = p.times(r);
    const profit = p.minus(direct).minus(overhead);
    return ok({ direct, overhead, profit, profitPct: profit.div(p).times(100) });
  });
}

/** §2.8.4 (Price − cost) ÷ price × 100. */
export function actualMargin(price: Num, totalCost: Num): Result<Dec> {
  return guard(() => {
    const p = num(price, 'price', { min: 'positive' });
    const c = num(totalCost, 'totalCost', { min: 'zero' });
    return ok(p.minus(c).div(p).times(100));
  });
}

/** §2.8.5 Ingredient cost ÷ price × 100. Diagnostic only. */
export function foodCostPercent(ingredientCostValue: Num, price: Num): Result<Dec> {
  return guard(() => {
    const c = num(ingredientCostValue, 'ingredientCost', { min: 'zero' });
    const p = num(price, 'price', { min: 'positive' });
    return ok(c.div(p).times(100));
  });
}

export type ProfitStatus = 'profit' | 'break_even' | 'loss';

/** §2.8.7 Flags price ≤ total cost; loss when below. */
export function profitability(
  price: Num,
  totalCost: Num,
): Result<{ status: ProfitStatus; atOrBelowCost: boolean; difference: Dec }> {
  return guard(() => {
    const p = num(price, 'price', { min: 'zero' });
    const c = num(totalCost, 'totalCost', { min: 'zero' });
    const difference = p.minus(c);
    const status: ProfitStatus = difference.gt(0) ? 'profit' : difference.isZero() ? 'break_even' : 'loss';
    return ok({ status, atOrBelowCost: difference.lte(0), difference });
  });
}

/** §2.7.3 Average, low, high over included comparable records. No average when none qualify. */
export type CompetitorStats = { count: number; average: Dec | null; low: Dec | null; high: Dec | null };

export function competitorStats(
  records: { price: Num; includeInAverage: boolean; comparable?: boolean }[],
): Result<CompetitorStats> {
  return guard<CompetitorStats>(() => {
    const prices = records
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => r.includeInAverage && r.comparable !== false)
      .map(({ r, i }) => num(r.price, `records.${i}.price`))
      .filter((p) => p.gt(0));
    if (prices.length === 0) return ok({ count: 0, average: null, low: null, high: null });
    return ok({
      count: prices.length,
      average: sum(prices).div(prices.length),
      low: D.min(...prices),
      high: D.max(...prices),
    });
  });
}

export type RoundMode = 'up' | 'nearest' | 'down';

/** Round a price to a step (e.g. up to the next ₦50). */
export function roundPrice(price: Num, step: Num, mode: RoundMode): Result<Dec> {
  return guard(() => {
    const p = num(price, 'price', { min: 'zero' });
    const s = num(step, 'step', { min: 'positive' });
    const rounding = mode === 'up' ? D.ROUND_CEIL : mode === 'down' ? D.ROUND_FLOOR : D.ROUND_HALF_UP;
    return ok(p.div(s).toDecimalPlaces(0, rounding).times(s));
  });
}

/** Round money for display or storage (half-up). Throws only on programmer error (non-numeric). */
export function roundMoney(value: Num, dp = 2): Dec {
  return new D(value).toDecimalPlaces(dp, D.ROUND_HALF_UP);
}

/** §2.8.6 A cost component as a percentage of the evaluated selling price. */
export function costPercent(component: Num, price: Num): Result<Dec> {
  return guard(() => {
    const c = num(component, 'component', { min: 'zero' });
    const p = num(price, 'price', { min: 'positive' });
    return ok(c.div(p).times(100));
  });
}

export type MarginStatus = 'target_achieved' | 'above_target' | 'below_target';

/**
 * §2.8.7 Actual margin (a percentage) against the target margin (a fraction).
 * Compared at two decimal places of a percent, the precision shown to users.
 */
export function marginStatus(actualMarginPct: Num, targetMargin: Num): Result<MarginStatus> {
  return guard(() => {
    const actual = num(actualMarginPct, 'actualMarginPct').toDecimalPlaces(2, D.ROUND_HALF_UP);
    const target = num(targetMargin, 'targetMargin', { min: 'zero' }).times(100).toDecimalPlaces(2, D.ROUND_HALF_UP);
    return ok<MarginStatus>(actual.eq(target) ? 'target_achieved' : actual.gt(target) ? 'above_target' : 'below_target');
  });
}

export type PricePosition = 'below' | 'at' | 'above';

/** §2.7.4 Difference = client price − reference; % = difference ÷ reference × 100. */
export function priceComparison(
  clientPrice: Num,
  referencePrice: Num,
): Result<{ difference: Dec; differencePct: Dec; position: PricePosition }> {
  return guard(() => {
    const p = num(clientPrice, 'clientPrice', { min: 'zero' });
    const r = num(referencePrice, 'referencePrice', { min: 'positive' });
    const difference = p.minus(r);
    const position: PricePosition = difference.isZero() ? 'at' : difference.gt(0) ? 'above' : 'below';
    return ok({ difference, differencePct: difference.div(r).times(100), position });
  });
}
