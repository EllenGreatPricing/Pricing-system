import Decimal from 'decimal.js';

/** Dedicated Decimal constructor for every engine calculation. Never use JS floats. */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Dec = Decimal;
export type Num = Decimal.Value;

export type EngineError = { code: string; message: string; field?: string };
export type Result<T> =
  | { ok: true; value: T; warnings?: EngineError[] }
  | { ok: false; errors: EngineError[] };

export function ok<T>(value: T, warnings?: EngineError[]): Result<T> {
  return warnings && warnings.length > 0 ? { ok: true, value, warnings } : { ok: true, value };
}

export function fail<T = never>(code: string, message: string, field?: string): Result<T> {
  const error: EngineError = field === undefined ? { code, message } : { code, message, field };
  return { ok: false, errors: [error] };
}

/** Thrown only internally to short-circuit; always converted back to a Result by `guard`. */
class EngineFailure extends Error {
  constructor(public readonly error: EngineError) {
    super(error.message);
  }
}

/** Parse a business input into a finite Decimal or abort the current calculation. */
export function num(
  value: unknown,
  field: string,
  opts: { min?: 'zero' | 'positive' } = {},
): Decimal {
  let d: Decimal;
  try {
    if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
      throw new Error('empty');
    }
    d = new D(value as Num);
  } catch {
    throw new EngineFailure({ code: 'INVALID_NUMBER', message: `${field} is not a valid number`, field });
  }
  if (!d.isFinite()) {
    throw new EngineFailure({ code: 'INVALID_NUMBER', message: `${field} is not a finite number`, field });
  }
  if (opts.min === 'zero' && d.isNegative() && !d.isZero()) {
    throw new EngineFailure({ code: 'NEGATIVE_NOT_ALLOWED', message: `${field} cannot be negative`, field });
  }
  if (opts.min === 'positive' && d.lte(0)) {
    throw new EngineFailure(
      d.isZero()
        ? { code: 'DIVIDE_BY_ZERO', message: `${field} must be greater than zero`, field }
        : { code: 'NEGATIVE_NOT_ALLOWED', message: `${field} must be greater than zero`, field },
    );
  }
  return d;
}

export function abort(code: string, message: string, field?: string): never {
  throw new EngineFailure(field === undefined ? { code, message } : { code, message, field });
}

/** Run a calculation body; any EngineFailure becomes `{ ok: false }`. */
export function guard<T>(body: () => Result<T>): Result<T> {
  try {
    return body();
  } catch (e) {
    if (e instanceof EngineFailure) return { ok: false, errors: [e.error] };
    return { ok: false, errors: [{ code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) }] };
  }
}

export function sum(values: Decimal[]): Decimal {
  return values.reduce((acc, v) => acc.plus(v), new D(0));
}
