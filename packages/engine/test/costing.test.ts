import { describe, expect, it } from 'vitest';
import {
  batchScaleFactor,
  costPerSaleableUnit,
  ingredientCost,
  mostSaleable,
  scaleRecipe,
  theoreticalPortions,
  totalDirectCost,
  usableUnitCost,
  yieldMetrics,
} from '../src';
import { errCode, v } from './helpers';


describe('yield (spec 2.1.6)', () => {
  it('800 g usable of 1,000 g purchased = 80% yield, 20% loss', () => {
    const r = v(yieldMetrics(1000, 800));
    expect(r.yieldPct.toString()).toBe('80');
    expect(r.lossPct.toString()).toBe('20');
  });
  it('refuses usable above purchased and zero purchased', () => {
    expect(errCode(yieldMetrics(1000, 1200))).toBe('USABLE_EXCEEDS_PURCHASED');
    expect(errCode(yieldMetrics(0, 0))).toBe('DIVIDE_BY_ZERO');
  });
});

describe('usableUnitCost (spec 2.1.6)', () => {
  it('₦3,000 ÷ 800 g = ₦3.75 per usable gram', () => {
    expect(v(usableUnitCost(3000, 800)).toString()).toBe('3.75');
  });
  it('refuses zero usable quantity', () => {
    expect(errCode(usableUnitCost(3000, 0))).toBe('DIVIDE_BY_ZERO');
  });
});

describe('ingredientCost (spec 2.2.5)', () => {
  it('300 g × ₦3.75 = ₦1,125 (loss is not charged again)', () => {
    const unit = v(usableUnitCost(3000, 800));
    expect(v(ingredientCost(300, unit)).toString()).toBe('1125');
  });
  it('rejects non-numeric quantities', () => {
    expect(errCode(ingredientCost('3OO', 3.75))).toBe('INVALID_NUMBER');
  });
});

describe('scaleRecipe (spec 2.2.6)', () => {
  it('scales 50 to 100 pieces proportionally', () => {
    const r = v(scaleRecipe([{ id: 'flour', qty: 500 }, { id: 'sugar', qty: '125.5' }], 50, 100));
    expect(r.factor.toString()).toBe('2');
    expect(r.lines.map((l) => [l.id, l.qty.toString()])).toEqual([
      ['flour', '1000'],
      ['sugar', '251'],
    ]);
  });
  it('refuses a zero original output', () => {
    expect(errCode(scaleRecipe([], 0, 100))).toBe('DIVIDE_BY_ZERO');
  });
});

describe('costPerSaleableUnit (spec 2.2.8)', () => {
  // Illustrative figures; the specification's own worked examples are in spec-examples.test.ts
  it('divides by saleable output, not produced output', () => {
    // batch ₦12,000 produces 50 pieces, 48 saleable
    expect(v(costPerSaleableUnit(12000, 48)).toString()).toBe('250');
  });
  it('refuses zero saleable output', () => {
    expect(errCode(costPerSaleableUnit(12000, 0))).toBe('DIVIDE_BY_ZERO');
  });
});

describe('totalDirectCost (spec 2.3)', () => {
  // Illustrative figures; the specification's own worked examples are in spec-examples.test.ts
  it('sums ingredients, packaging, labour and other', () => {
    const r = v(
      totalDirectCost({
        ingredients: [1125, '875.50'],
        packaging: [150],
        labour: [{ key: 'prep', amount: 400 }],
        other: [49.5],
      }),
    );
    expect(r.ingredients.toString()).toBe('2000.5');
    expect(r.total.toString()).toBe('2600');
  });
  it('counts labour once only', () => {
    const r = totalDirectCost({
      ingredients: [],
      packaging: [],
      labour: [
        { key: 'prep', amount: 400 },
        { key: 'prep', amount: 400 },
      ],
      other: [],
    });
    expect(errCode(r)).toBe('DUPLICATE_LABOUR');
  });
});

describe('batch size, output and portions (recipe costing, phase 2)', () => {
  const rice = { qty: 20, unit: 'kg' };
  it('scales up and down from the original batch size', () => {
    expect(v(batchScaleFactor(10, 25)).toString()).toBe('2.5');
    expect(v(batchScaleFactor(10, 4)).toString()).toBe('0.4');
    expect(errCode(batchScaleFactor(0, 4))).toBe('DIVIDE_BY_ZERO');
    expect(batchScaleFactor(10, 0).ok).toBe(false);
  });
  it('20 kg at 500 g a portion is 40 portions in theory', () => {
    expect(v(theoreticalPortions(rice, { qty: 500, unit: 'g' })).toString()).toBe('40');
    expect(errCode(theoreticalPortions(rice, { qty: 250, unit: 'ml' }))).toBe('INCOMPATIBLE_UNITS');
    expect(theoreticalPortions(rice, { qty: 0, unit: 'g' }).ok).toBe(false);
  });
  it('knows the most a batch could sell, in the unit it is sold in', () => {
    const most = (...a: Parameters<typeof mostSaleable>) => mostSaleable(...a)?.toString() ?? null;
    expect(most(rice, 'portion', { qty: 500, unit: 'g' })).toBe('40');
    expect(most(rice, 'g')).toBe('20000');
    expect(most({ qty: 30, unit: 'piece' }, 'piece', { qty: 2, unit: 'pc' })).toBe('30');
    expect(most({ qty: 5, unit: 'Trays' }, 'trays')).toBe('5');
    // Nothing links trays to slices, or kilograms to plates without a portion size.
    expect(most({ qty: 2, unit: 'tray' }, 'slice')).toBeNull();
    expect(most(rice, 'plate')).toBeNull();
  });
});
