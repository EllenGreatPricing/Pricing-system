import type { Result } from '../src';

/** Unwrap an ok Result or fail the test. */
export function v<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.errors)}`);
  return r.value;
}

/** First error code of a failed Result. */
export function errCode<T>(r: Result<T>): string {
  if (r.ok) throw new Error('expected failure, got ok');
  return r.errors[0]!.code;
}
