/**
 * Worked examples copied from the Master Software Development Specification v1.0.
 * Each test names the section its numbers come from.
 */
import { describe, expect, it } from 'vitest';
import {
  breakEven,
  contribution,
  convertUnitCost,
  costPerSaleableUnit,
  costPerStandardUnit,
  costPercent,
  ingredientCost,
  marginStatus,
  monthlyEquivalent,
  overheadRecoveryRate,
  priceBreakdown,
  priceComparison,
  roundMoney,
  salesPerformance,
  scaleRecipe,
  suggestedPrice,
  usableUnitCost,
  yieldMetrics,
} from '../src';
import { errCode, v } from './helpers';

describe('spec 2.1.5 pack size conversion', () => {
  it('a carton of 4 × 5 L at 52,000 costs 2,600 per litre and 2.60 per ml; 250 ml costs 650', () => {
    const perLitre = v(costPerStandardUnit(52000, 4, 5));
    expect(perLitre.toString()).toBe('2600');
    const perMl = v(convertUnitCost(perLitre, 'L', 'ml'));
    expect(perMl.toString()).toBe('2.6');
    expect(v(ingredientCost(250, perMl)).toString()).toBe('650');
  });
});

describe('spec 2.1.6 yield and usable cost', () => {
  it('800 g usable of 1,000 g is 80% yield and 20% loss', () => {
    const y = v(yieldMetrics(1000, 800));
    expect(y.yieldPct.toString()).toBe('80');
    expect(y.lossPct.toString()).toBe('20');
  });
  it('3,000 ÷ 800 g = 3.75 per usable gram; 300 g costs 1,125', () => {
    const unit = v(usableUnitCost(3000, 800));
    expect(unit.toString()).toBe('3.75');
    expect(v(ingredientCost(300, unit)).toString()).toBe('1125');
  });
});

describe('spec 2.2.4 recipe unit conversion', () => {
  it('50 kg of flour at 75,000 is 1.50 per gram; 500 g costs 750', () => {
    const perKg = v(costPerStandardUnit(75000, 1, 50));
    const perGram = v(convertUnitCost(perKg, 'kg', 'g'));
    expect(perGram.toString()).toBe('1.5');
    expect(v(ingredientCost(500, perGram)).toString()).toBe('750');
  });
});

describe('spec 2.2.6 batch scaling', () => {
  it('50 pieces to 100 pieces is a factor of 2', () => {
    const r = v(scaleRecipe([{ id: 'a', qty: 300 }], 50, 100));
    expect(r.factor.toString()).toBe('2');
    expect(r.lines[0]!.qty.toString()).toBe('600');
  });
});

describe('spec 2.2.8 cost per saleable unit', () => {
  it('30,000 ÷ 50 portions = 600 per portion', () => {
    expect(v(costPerSaleableUnit(30000, 50)).toString()).toBe('600');
  });
});

describe('spec 2.3.3 packaging cost', () => {
  it('100 containers at 15,000 is 150 each; 50 used costs 7,500', () => {
    const each = v(costPerStandardUnit(15000, 1, 100));
    expect(each.toString()).toBe('150');
    expect(v(ingredientCost(50, each)).toString()).toBe('7500');
  });
});

describe('spec 2.4.2 monthly equivalents', () => {
  it('annual ÷ 12, quarterly ÷ 3, weekly × 52 ÷ 12', () => {
    expect(v(monthlyEquivalent(1200000, 'annual')).toString()).toBe('100000');
    expect(v(monthlyEquivalent(300000, 'quarterly')).toString()).toBe('100000');
    expect(v(monthlyEquivalent(250000, 'every_month')).toString()).toBe('250000');
    // Fix list L17: daily, fortnightly and one-off.
    expect(v(monthlyEquivalent(1200, 'daily')).toString()).toBe('36500');
    expect(v(monthlyEquivalent(6000, 'fortnightly')).toString()).toBe('13000');
    expect(v(monthlyEquivalent(90000, 'one_off')).toString()).toBe('90000');
    expect(v(monthlyEquivalent(12000, 'weekly')).toString()).toBe('52000');
    expect(v(monthlyEquivalent(45000, 'monthly')).toString()).toBe('45000');
  });
  it('refuses a negative amount', () => {
    expect(errCode(monthlyEquivalent(-1, 'monthly'))).toBe('NEGATIVE_NOT_ALLOWED');
  });
});

describe('spec 2.4.4 historical overhead recovery rate', () => {
  it('1,800,000 ÷ 9,000,000 over three months = 20%', () => {
    const r = v(
      overheadRecoveryRate([
        { overhead: 550000, revenue: 2500000 },
        { overhead: 600000, revenue: 3000000 },
        { overhead: 650000, revenue: 3500000 },
      ]),
    );
    expect(r.totalOverhead.toString()).toBe('1800000');
    expect(r.totalRevenue.toString()).toBe('9000000');
    expect(r.rate.toString()).toBe('0.2');
  });
});

describe('spec 2.4.5 projected overhead recovery rate', () => {
  it('800,000 ÷ 4,000,000 = 20%', () => {
    expect(v(overheadRecoveryRate([{ overhead: 800000, revenue: 4000000 }])).rate.toString()).toBe('0.2');
  });
});

describe('spec 2.4.7 and 2.6.3 suggested price and breakdown', () => {
  it('5,000 ÷ (1 − 0.20 − 0.20) = 8,333.33 with 1,666.67 overhead and about 1,666.66 profit', () => {
    const price = v(suggestedPrice(5000, 0.2, 0.2));
    expect(roundMoney(price).toString()).toBe('8333.33');
    const b = v(priceBreakdown(roundMoney(price), 5000, 0.2));
    expect(roundMoney(b.overhead).toString()).toBe('1666.67');
    expect(roundMoney(b.profit).toFixed(2)).toBe('1666.66');
    // The parts add back to the price: overhead is inside it, never on top.
    expect(b.direct.plus(b.overhead).plus(b.profit).toString()).toBe('8333.33');
  });
  it('refuses overhead + margin of 100% or more', () => {
    expect(errCode(suggestedPrice(5000, 0.6, 0.4))).toBe('RATE_TOO_HIGH');
  });
});

describe('spec 2.8.6 cost percentages and 2.8.7 margin status', () => {
  it('direct cost of 5,000 on a price of 8,000 is 62.5%', () => {
    expect(v(costPercent(5000, 8000)).toString()).toBe('62.5');
  });
  it('compares actual margin with target', () => {
    expect(v(marginStatus('20.00', 0.2))).toBe('target_achieved');
    expect(v(marginStatus('22.5', 0.2))).toBe('above_target');
    expect(v(marginStatus('17.5', 0.2))).toBe('below_target');
    expect(v(marginStatus('-4', 0.2))).toBe('below_target');
  });
});

describe('spec 2.7.4 client price comparison', () => {
  it('difference and percentage against the competitor reference', () => {
    const r = v(priceComparison(4500, 5000));
    expect(r.difference.toString()).toBe('-500');
    expect(r.differencePct.toString()).toBe('-10');
    expect(r.position).toBe('below');
    expect(v(priceComparison(5000, 5000)).position).toBe('at');
    expect(v(priceComparison(5500, 5000)).position).toBe('above');
  });
});

describe('spec 3.2 product sales performance', () => {
  it('October 2026 example: average price 5,000 / 5,000 / 6,000 and revenue shares', () => {
    const r = v(
      salesPerformance([
        { id: 'chicken-shawarma', qtySold: 120, revenue: 600000 },
        { id: 'beef-shawarma', qtySold: 85, revenue: 425000 },
        { id: 'chicken-burger', qtySold: 60, revenue: 360000 },
      ]),
    );
    expect(r.totalQty.toString()).toBe('265');
    expect(r.totalRevenue.toString()).toBe('1385000');
    expect(r.items.map((i) => i.averagePrice!.toString())).toEqual(['5000', '5000', '6000']);
    expect(r.items[0]!.revenueSharePct!.toFixed(2)).toBe('43.32');
  });
  it('gives no average price when nothing was sold', () => {
    expect(v(salesPerformance([{ id: 'x', qtySold: 0, revenue: 0 }])).items[0]!.averagePrice).toBeNull();
  });
});

describe('spec 3.3.2 and 3.4.4 contribution and break-even', () => {
  it('contribution per unit = price − variable cost; total = per unit × quantity', () => {
    const r = v(contribution(5000, 3200, 120));
    expect(r.perUnit.toString()).toBe('1800');
    expect(r.total.toString()).toBe('216000');
  });
  it('break-even quantity rounds up to a whole unit; revenue = quantity × price', () => {
    const r = v(breakEven(500000, 5000, 3200));
    expect(r.quantity!.toString()).toBe('278');
    expect(r.revenue!.toString()).toBe('1390000');
  });
  it('warns instead of calculating when contribution is zero or negative (3.4.6)', () => {
    const r = breakEven(500000, 3000, 3200);
    expect(r.ok && r.value.quantity).toBeNull();
    expect(r.ok && r.warnings?.[0]?.code).toBe('NON_POSITIVE_CONTRIBUTION');
  });
});
