import { describe, expect, it } from 'vitest';
import { convertUnit, convertUnitCost, costPerStandardUnit, unitDimension } from '../src';
import { errCode, v } from './helpers';


describe('convertUnit (spec 2.1.4)', () => {
  it('1 kg = 1,000 g', () => {
    expect(v(convertUnit(1, 'kg', 'g')).toString()).toBe('1000');
  });
  it('1 L = 1,000 ml', () => {
    expect(v(convertUnit(1, 'L', 'ml')).toString()).toBe('1000');
    expect(v(convertUnit('1', 'litre', 'ml')).toString()).toBe('1000');
  });
  it('converts down and across aliases', () => {
    expect(v(convertUnit(250, 'g', 'kg')).toString()).toBe('0.25');
    expect(v(convertUnit(2, 'dozen', 'pc')).toString()).toBe('24');
    expect(v(convertUnit(1, 'lb', 'g')).toString()).toBe('453.59237');
    expect(v(convertUnit(3, 'tbsp', 'tsp')).toString()).toBe('9');
  });
  it('refuses weight to volume without density', () => {
    const r = convertUnit(1, 'kg', 'l');
    expect(r.ok).toBe(false);
    expect(errCode(r)).toBe('INCOMPATIBLE_UNITS');
  });
  it('converts weight to volume with a supplied density', () => {
    // oil at 0.92 g/ml: 920 g = 1000 ml
    expect(v(convertUnit(920, 'g', 'ml', '0.92')).toString()).toBe('1000');
    expect(v(convertUnit(1, 'l', 'g', '0.92')).toString()).toBe('920');
  });
  it('never mixes count with weight or volume, even with density', () => {
    expect(errCode(convertUnit(1, 'pc', 'g', 1))).toBe('INCOMPATIBLE_UNITS');
    expect(errCode(convertUnit(1, 'ml', 'each'))).toBe('INCOMPATIBLE_UNITS');
  });
  it('rejects unknown units, bad numbers and bad densities', () => {
    expect(errCode(convertUnit(1, 'furlong', 'g'))).toBe('UNKNOWN_UNIT');
    expect(errCode(convertUnit('abc', 'g', 'kg'))).toBe('INVALID_NUMBER');
    expect(errCode(convertUnit(1, 'g', 'ml', 0))).toBe('DIVIDE_BY_ZERO');
  });
  it('reports dimensions', () => {
    expect(unitDimension('KG')).toBe('weight');
    expect(unitDimension('Liter')).toBe('volume');
    expect(unitDimension('dozen')).toBe('count');
    expect(unitDimension('bag')).toBeNull();
  });
});

describe('costPerStandardUnit (spec 2.1.5)', () => {
  it('₦52,000 ÷ 20 L = ₦2,600 per L = ₦2.60 per ml', () => {
    const perL = v(costPerStandardUnit(52000, 1, 20));
    expect(perL.toString()).toBe('2600');
    expect(v(convertUnitCost(perL, 'l', 'ml')).toFixed(2)).toBe('2.60');
  });
  it('uses packs × qty per pack', () => {
    expect(v(costPerStandardUnit(52000, 4, 5)).toString()).toBe('2600');
  });
  it('refuses zero packs or zero quantity', () => {
    expect(errCode(costPerStandardUnit(52000, 0, 20))).toBe('DIVIDE_BY_ZERO');
    expect(errCode(costPerStandardUnit(52000, 1, 0))).toBe('DIVIDE_BY_ZERO');
    expect(errCode(costPerStandardUnit(-1, 1, 20))).toBe('NEGATIVE_NOT_ALLOWED');
  });
});
