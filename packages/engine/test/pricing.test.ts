import { describe, expect, it } from 'vitest';
import {
  actualMargin,
  competitorStats,
  foodCostPercent,
  overheadRecoveryRate,
  priceBreakdown,
  profitability,
  roundMoney,
  roundPrice,
  suggestedPrice,
} from '../src';
import { errCode, v } from './helpers';


describe('overheadRecoveryRate (spec 2.4.4)', () => {
  // Illustrative figures; the specification's own worked examples are in spec-examples.test.ts
  it('is sum of overhead ÷ sum of revenue = 20%, not the mean of monthly %', () => {
    const months = [
      { overhead: 100, revenue: 1000 }, // 10%
      { overhead: 300, revenue: 1000 }, // 30%
      { overhead: 200, revenue: 500 }, // 40%
    ];
    const r = v(overheadRecoveryRate(months));
    expect(r.totalOverhead.toString()).toBe('600');
    expect(r.totalRevenue.toString()).toBe('2500');
    expect(r.rate.toString()).toBe('0.24');
    // mean of monthly percentages would be (10+30+40)/3 = 26.67% — must not equal
    expect(r.rate.times(100).toFixed(2)).not.toBe('26.67');
  });
  it('three months giving exactly 20%', () => {
    const r = v(
      overheadRecoveryRate([
        { overhead: 100, revenue: 1000 },
        { overhead: 300, revenue: 1000 },
        { overhead: 200, revenue: 1000 },
      ]),
    );
    expect(r.rate.toString()).toBe('0.2');
  });
  it('refuses zero revenue and empty periods', () => {
    expect(errCode(overheadRecoveryRate([{ overhead: 100, revenue: 0 }]))).toBe('NO_REVENUE');
    expect(errCode(overheadRecoveryRate([]))).toBe('NO_REVENUE');
  });
});

describe('suggestedPrice (spec 2.6.3)', () => {
  it('₦5,000 ÷ 0.60 = ₦8,333.33', () => {
    expect(v(suggestedPrice(5000, '0.2', '0.2')).toFixed(2)).toBe('8333.33');
  });
  it('refuses when rate + margin ≥ 1', () => {
    expect(errCode(suggestedPrice(5000, '0.5', '0.5'))).toBe('RATE_TOO_HIGH');
    expect(errCode(suggestedPrice(5000, '0.7', '0.4'))).toBe('RATE_TOO_HIGH');
  });
});

describe('priceBreakdown (spec 2.4.7, 2.6.4)', () => {
  it('₦1,666.67 overhead on ₦8,333.33, never added again', () => {
    const r = v(priceBreakdown('8333.33', 5000, '0.2'));
    expect(r.overhead.toFixed(2)).toBe('1666.67');
    expect(r.profit.toFixed(2)).toBe('1666.66');
    expect(r.direct.plus(r.overhead).plus(r.profit).toString()).toBe('8333.33');
  });
  it('refuses a zero price', () => {
    expect(errCode(priceBreakdown(0, 5000, '0.2'))).toBe('DIVIDE_BY_ZERO');
  });
});

describe('actualMargin (spec 2.8.4)', () => {
  // Illustrative figures; the specification's own worked examples are in spec-examples.test.ts
  it('(price − cost) ÷ price × 100', () => {
    expect(v(actualMargin(8000, 6000)).toString()).toBe('25');
  });
  it('refuses zero price', () => {
    expect(errCode(actualMargin(0, 10))).toBe('DIVIDE_BY_ZERO');
  });
});

describe('foodCostPercent (spec 2.8.5)', () => {
  // Illustrative figures; the specification's own worked examples are in spec-examples.test.ts
  it('ingredient cost ÷ price × 100', () => {
    expect(v(foodCostPercent(2500, 8000)).toString()).toBe('31.25');
  });
});

describe('profitability (spec 2.8.7)', () => {
  // Illustrative figures; the specification's own worked examples are in spec-examples.test.ts
  it('flags profit, break-even and loss', () => {
    expect(v(profitability(8000, 6000))).toMatchObject({ status: 'profit', atOrBelowCost: false });
    expect(v(profitability(6000, 6000))).toMatchObject({ status: 'break_even', atOrBelowCost: true });
    const loss = v(profitability(5000, 6000));
    expect(loss.status).toBe('loss');
    expect(loss.difference.toString()).toBe('-1000');
  });
});

describe('competitorStats (spec 2.7.3)', () => {
  // Illustrative figures; the specification's own worked examples are in spec-examples.test.ts
  it('averages only included comparable records', () => {
    const r = v(
      competitorStats([
        { price: 8000, includeInAverage: true },
        { price: 9000, includeInAverage: true },
        { price: 10000, includeInAverage: true },
        { price: 30000, includeInAverage: false },
        { price: 7000, includeInAverage: true, comparable: false },
      ]),
    );
    expect(r.count).toBe(3);
    expect(r.average!.toString()).toBe('9000');
    expect(r.low!.toString()).toBe('8000');
    expect(r.high!.toString()).toBe('10000');
  });
  it('gives no average when none qualify', () => {
    const r = v(competitorStats([{ price: 8000, includeInAverage: false }]));
    expect(r).toEqual({ count: 0, average: null, low: null, high: null });
  });
});

describe('rounding', () => {
  it('rounds ₦8,333.33 up to the next ₦50', () => {
    expect(v(roundPrice('8333.33', 50, 'up')).toString()).toBe('8350');
    expect(v(roundPrice('8333.33', 50, 'down')).toString()).toBe('8300');
    expect(v(roundPrice('8333.33', 50, 'nearest')).toString()).toBe('8350');
    expect(v(roundPrice('8320', 50, 'nearest')).toString()).toBe('8300');
  });
  it('rounds money half-up', () => {
    expect(roundMoney('2.345').toString()).toBe('2.35');
    expect(roundMoney('1666.666', 2).toFixed(2)).toBe('1666.67');
  });
  it('avoids float error (0.1 + 0.2)', () => {
    const r = v(suggestedPrice('0.3', 0, 0));
    expect(r.toString()).toBe('0.3');
  });
});
