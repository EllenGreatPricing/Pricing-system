import { describe, expect, it } from 'vitest';
import { convertUnit, convertUnitCost, costPerStandardUnit, unitDimension, validateCustomUnit } from '../src';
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

describe('pack and custom units (spec 2.1.3)', () => {
  const carton = { name: 'carton', qty: 20, unit: 'l' }; // 1 carton of 4 x 5 L
  const tin = { name: 'Tin', qty: 1, unit: 'pc' };
  it('converts a named pack to its content and back', () => {
    expect(v(convertUnit(1, 'carton', 'ml', undefined, carton)).toString()).toBe('20000');
    expect(v(convertUnit(10, 'l', 'carton', undefined, carton)).toString()).toBe('0.5');
    expect(v(convertUnit('0.5', 'tin', 'pc', undefined, tin)).toString()).toBe('0.5');
  });
  it('converts a price per pack into a price per standard unit', () => {
    // 52,000 per carton of 20 L is 2.60 per ml
    expect(v(convertUnitCost(52000, 'carton', 'ml', undefined, carton)).toString()).toBe('2.6');
  });
  it('still refuses a pack name the ingredient does not define', () => {
    expect(errCode(convertUnit(1, 'sachet', 'g', undefined, carton))).toBe('UNKNOWN_UNIT');
    expect(errCode(convertUnit(1, 'carton', 'g'))).toBe('UNKNOWN_UNIT');
  });
  it('keeps dimensions apart: a carton of litres is not a weight without a density', () => {
    expect(errCode(convertUnit(1, 'carton', 'kg', undefined, carton))).toBe('INCOMPATIBLE_UNITS');
    expect(v(convertUnit(1, 'carton', 'kg', '0.92', carton)).toString()).toBe('18.4');
  });
  it('validates the definition', () => {
    expect(validateCustomUnit(carton).ok).toBe(true);
    expect(errCode(validateCustomUnit({ name: 'kg', qty: 1, unit: 'g' }))).toBe('INVALID_CUSTOM_UNIT');
    expect(errCode(validateCustomUnit({ name: 'tin', qty: 1, unit: 'tin' }))).toBe('UNKNOWN_UNIT');
    expect(validateCustomUnit({ name: 'tin', qty: 0, unit: 'g' }).ok).toBe(false);
  });
});

describe('packaging levels and pieces (ingredient costing, phase 2)', () => {
  // 1 carton holds 4 containers of 5 litres.
  const levels = [{ name: 'carton', qty: 20, unit: 'l' }, { name: 'container', qty: 5, unit: 'l' }];
  it('converts from any level of the packaging', () => {
    expect(v(convertUnit(1, 'carton', 'ml', undefined, levels)).toString()).toBe('20000');
    expect(v(convertUnit(2, 'Container', 'l', undefined, levels)).toString()).toBe('10');
    expect(v(convertUnit(1, 'carton', 'container', undefined, levels)).toString()).toBe('4');
    expect(v(convertUnitCost(52000, 'carton', 'l', undefined, levels)).toString()).toBe('2600');
  });
  it('turns a count into a weight only when the ingredient says what a piece weighs', () => {
    const egg = [{ name: 'pc', qty: 50, unit: 'g' }, { name: 'crate', qty: 30, unit: 'pc' }];
    expect(v(convertUnit(3, 'pc', 'g', undefined, egg)).toString()).toBe('150');
    expect(v(convertUnit(1, 'crate', 'kg', undefined, egg)).toString()).toBe('1.5');
    expect(v(convertUnit(1, 'dozen', 'g', undefined, egg)).toString()).toBe('600');
    expect(v(convertUnit(1, 'kg', 'pc', undefined, egg)).toString()).toBe('20');
    // Still nothing between a piece and a volume without a density as well.
    expect(errCode(convertUnit(1, 'pc', 'ml', undefined, egg))).toBe('INCOMPATIBLE_UNITS');
    expect(v(convertUnit(1, 'pc', 'ml', '0.5', egg)).toString()).toBe('100');
    expect(errCode(convertUnit(1, 'pc', 'g', undefined, levels))).toBe('INCOMPATIBLE_UNITS');
  });
});
