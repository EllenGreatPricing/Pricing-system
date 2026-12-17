import { describe, expect, it } from 'vitest';
import { breakEven, contribution, menuEngineering } from '../src';
import { v } from './helpers';


describe('contribution (spec 3.3.2)', () => {
  // Illustrative figures; the specification's own worked examples are in spec-examples.test.ts
  it('per unit = price − variable cost; total = per unit × qty', () => {
    const r = v(contribution(8000, 5000, 120));
    expect(r.perUnit.toString()).toBe('3000');
    expect(r.total.toString()).toBe('360000');
  });
  it('warns on zero or negative contribution', () => {
    const r = contribution(5000, 5000, 10);
    expect(r.ok).toBe(true);
    expect(r.ok && r.warnings?.[0]?.code).toBe('NON_POSITIVE_CONTRIBUTION');
  });
});

describe('breakEven (spec 3.4.4, 3.4.6)', () => {
  // Illustrative figures; the specification's own worked examples are in spec-examples.test.ts
  it('quantity = fixed ÷ contribution, rounded up', () => {
    const r = v(breakEven(1_000_000, 8000, 5000));
    expect(r.contributionPerUnit.toString()).toBe('3000');
    expect(r.quantity!.toString()).toBe('334'); // 333.33 → 334
    expect(r.revenue!.toString()).toBe('2672000');
  });
  it('gives no quantity and warns when contribution ≤ 0', () => {
    const r = breakEven(1_000_000, 4000, 5000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.quantity).toBeNull();
    expect(r.value.revenue).toBeNull();
    expect(r.warnings?.[0]?.code).toBe('NON_POSITIVE_CONTRIBUTION');
  });
  it('rejects bad input without throwing', () => {
    const r = breakEven('lots', 8000, 5000);
    expect(r.ok).toBe(false);
  });
});

describe('menuEngineering (spec 3.5.4)', () => {
  // Illustrative figures; the specification's own worked examples are in spec-examples.test.ts
  it('classifies into the four classes and skips unreliable sales', () => {
    const r = v(
      menuEngineering([
        { id: 'jollof', qtySold: 200, contributionPerUnit: 3000, salesReliable: true }, // high, high
        { id: 'rice', qtySold: 180, contributionPerUnit: 1000, salesReliable: true }, // high, low
        { id: 'suya', qtySold: 40, contributionPerUnit: 4000, salesReliable: true }, // low, high
        { id: 'salad', qtySold: 20, contributionPerUnit: 500, salesReliable: true }, // low, low
        { id: 'new', qtySold: 5, contributionPerUnit: 9000, salesReliable: false },
      ]),
    );
    expect(r.averageQty!.toString()).toBe('110');
    expect(r.averageContribution!.toString()).toBe('2125');
    expect(Object.fromEntries(r.items.map((i) => [i.id, i.class]))).toEqual({
      jollof: 'star',
      rice: 'plowhorse',
      suya: 'puzzle',
      salad: 'dog',
    });
    expect(r.skipped).toEqual(['new']);
  });
  it('handles no reliable items', () => {
    const r = v(menuEngineering([{ id: 'x', qtySold: 1, contributionPerUnit: 1, salesReliable: false }]));
    expect(r.items).toEqual([]);
    expect(r.averageQty).toBeNull();
    expect(r.unavailable).toBe('no_eligible_products');
  });
  it('F6: one eligible product is not classified, because there is nothing to compare it with', () => {
    const r = v(menuEngineering([
      { id: 'only', qtySold: 50, contributionPerUnit: 2000, salesReliable: true },
      { id: 'new', qtySold: 5, contributionPerUnit: 9000, salesReliable: false },
    ]));
    expect(r.items).toEqual([]);
    expect(r.eligible).toBe(1);
    expect(r.unavailable).toBe('not_enough_products');
    expect(r.skipped).toEqual(['new']);
  });
});
