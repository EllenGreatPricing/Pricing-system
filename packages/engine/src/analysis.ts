import { D, type Dec, type EngineError, type Num, type Result, guard, num, ok, sum } from './result';

const NON_POSITIVE: EngineError = {
  code: 'NON_POSITIVE_CONTRIBUTION',
  message: 'Contribution per unit is zero or negative; every sale adds to the loss',
};

/** §3.3.2 Per unit = price − variable direct cost; total = per unit × qty. */
export function contribution(price: Num, variableCost: Num, qty: Num): Result<{ perUnit: Dec; total: Dec }> {
  return guard(() => {
    const p = num(price, 'price', { min: 'zero' });
    const v = num(variableCost, 'variableCost', { min: 'zero' });
    const q = num(qty, 'qty', { min: 'zero' });
    const perUnit = p.minus(v);
    return ok({ perUnit, total: perUnit.times(q) }, perUnit.lte(0) ? [NON_POSITIVE] : undefined);
  });
}

/** §3.4.4, §3.4.6 Quantity = fixed ÷ contribution, rounded up; revenue = quantity × price. */
export type BreakEvenResult = { contributionPerUnit: Dec; quantity: Dec | null; revenue: Dec | null };

export function breakEven(fixedCosts: Num, price: Num, variableCost: Num): Result<BreakEvenResult> {
  return guard<BreakEvenResult>(() => {
    const f = num(fixedCosts, 'fixedCosts', { min: 'zero' });
    const p = num(price, 'price', { min: 'zero' });
    const v = num(variableCost, 'variableCost', { min: 'zero' });
    const contributionPerUnit = p.minus(v);
    if (contributionPerUnit.lte(0)) {
      return ok({ contributionPerUnit, quantity: null, revenue: null }, [NON_POSITIVE]);
    }
    const quantity = f.div(contributionPerUnit).toDecimalPlaces(0, D.ROUND_CEIL);
    return ok({ contributionPerUnit, quantity, revenue: quantity.times(p) });
  });
}

export type MenuClass = 'star' | 'plowhorse' | 'puzzle' | 'dog';
export type MenuItemResult = {
  id: string;
  popularity: 'high' | 'low';
  profitability: 'high' | 'low';
  class: MenuClass;
};

/** §3.5.4 Popularity vs average quantity; contribution vs average contribution; skip unreliable sales. */
export type MenuEngineeringResult = {
  averageQty: Dec | null;
  averageContribution: Dec | null;
  items: MenuItemResult[];
  skipped: string[];
  /** Products with reliable sales. Fewer than two cannot be compared, so nothing is classified. */
  eligible: number;
  unavailable: 'no_eligible_products' | 'not_enough_products' | null;
};

/** A single product is always at its own average, so it would always read as a Star. */
export const MENU_ENGINEERING_MIN_PRODUCTS = 2;

export function menuEngineering(
  items: { id: string; qtySold: Num; contributionPerUnit: Num; salesReliable: boolean }[],
): Result<MenuEngineeringResult> {
  return guard<MenuEngineeringResult>(() => {
    const skipped = items.filter((i) => !i.salesReliable).map((i) => i.id);
    const included = items
      .filter((i) => i.salesReliable)
      .map((i) => ({
        id: i.id,
        qty: num(i.qtySold, `items.${i.id}.qtySold`, { min: 'zero' }),
        cm: num(i.contributionPerUnit, `items.${i.id}.contributionPerUnit`),
      }));
    if (included.length < MENU_ENGINEERING_MIN_PRODUCTS) {
      return ok({
        averageQty: null, averageContribution: null, items: [], skipped, eligible: included.length,
        unavailable: included.length === 0 ? 'no_eligible_products' : 'not_enough_products',
      });
    }
    const averageQty = sum(included.map((i) => i.qty)).div(included.length);
    const averageContribution = sum(included.map((i) => i.cm)).div(included.length);
    return ok({
      averageQty,
      averageContribution,
      skipped,
      eligible: included.length,
      unavailable: null,
      items: included.map((i): MenuItemResult => {
        const popularity = i.qty.gte(averageQty) ? 'high' : 'low';
        const profitability = i.cm.gte(averageContribution) ? 'high' : 'low';
        const cls: MenuClass =
          popularity === 'high'
            ? profitability === 'high' ? 'star' : 'plowhorse'
            : profitability === 'high' ? 'puzzle' : 'dog';
        return { id: i.id, popularity, profitability, class: cls };
      }),
    });
  });
}

export type SalesPerformanceItem = { id: string; qty: Dec; revenue: Dec; averagePrice: Dec | null; revenueSharePct: Dec | null };

/** §3.2.4 Average realised price = revenue ÷ quantity; revenue share = product revenue ÷ total × 100. */
export function salesPerformance(
  items: { id: string; qtySold: Num; revenue: Num }[],
): Result<{ totalQty: Dec; totalRevenue: Dec; items: SalesPerformanceItem[] }> {
  return guard(() => {
    const parsed = items.map((i) => ({
      id: i.id,
      qty: num(i.qtySold, `items.${i.id}.qtySold`, { min: 'zero' }),
      revenue: num(i.revenue, `items.${i.id}.revenue`, { min: 'zero' }),
    }));
    const totalQty = sum(parsed.map((i) => i.qty));
    const totalRevenue = sum(parsed.map((i) => i.revenue));
    return ok({
      totalQty,
      totalRevenue,
      items: parsed.map((i) => ({
        ...i,
        // No average price without a quantity (§3.9); no share without revenue.
        averagePrice: i.qty.gt(0) ? i.revenue.div(i.qty) : null,
        revenueSharePct: totalRevenue.gt(0) ? i.revenue.div(totalRevenue).times(100) : null,
      })),
    });
  });
}
