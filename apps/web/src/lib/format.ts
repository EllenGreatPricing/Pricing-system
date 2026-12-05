/**
 * Display formatting done on the API's decimal strings, never through float
 * arithmetic, so what is shown is exactly what was calculated.
 */

type Parts = { neg: boolean; int: string; frac: string };

function parts(v: string): Parts | null {
  const m = /^(-)?(\d*)(?:\.(\d*))?$/.exec(v.trim());
  if (!m) return null;
  return { neg: !!m[1], int: (m[2] || '0').replace(/^0+(?=\d)/, ''), frac: m[3] ?? '' };
}

function incrementDigits(d: string): string {
  const arr = d.split('');
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i] === '9') arr[i] = '0';
    else {
      arr[i] = String(Number(arr[i]) + 1);
      return arr.join('');
    }
  }
  return '1' + arr.join('');
}

/** Round half-up to `dp` places, as a string. */
export function roundStr(v: string | number | null | undefined, dp = 2): string | null {
  if (v === null || v === undefined || v === '') return null;
  const p = parts(String(v));
  if (!p) return null;
  const frac = p.frac.padEnd(dp + 1, '0');
  let digits = p.int + frac.slice(0, dp);
  if (Number(frac[dp]) >= 5) digits = incrementDigits(digits);
  const int = digits.slice(0, digits.length - dp) || '0';
  const f = dp ? digits.slice(digits.length - dp) : '';
  const isZero = /^0*$/.test(int + f);
  return `${p.neg && !isZero ? '-' : ''}${int}${dp ? '.' + f : ''}`;
}

function group(int: string) {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function naira(v: string | number | null | undefined, dp = 2): string {
  const r = roundStr(v, dp);
  if (r === null) return '—';
  const neg = r.startsWith('-');
  const [i, f] = r.replace('-', '').split('.');
  return `${neg ? '−' : ''}₦${group(i!)}${f ? '.' + f : ''}`;
}

export function plain(v: string | number | null | undefined, dp = 2): string {
  const r = roundStr(v, dp);
  if (r === null) return '—';
  const neg = r.startsWith('-');
  const [i, f] = r.replace('-', '').split('.');
  const trimmed = f ? f.replace(/0+$/, '') : '';
  return `${neg ? '−' : ''}${group(i!)}${trimmed ? '.' + trimmed : ''}`;
}

/** Shift a decimal string by `places` (×10^places) without floats. */
export function shift(v: string, places: number): string {
  const p = parts(v);
  if (!p) return v;
  let digits = p.int + p.frac;
  let point = p.int.length + places;
  if (point < 0) {
    digits = '0'.repeat(-point) + digits;
    point = 0;
  }
  if (point > digits.length) digits = digits.padEnd(point, '0');
  const int = digits.slice(0, point).replace(/^0+(?=\d)/, '') || '0';
  const frac = digits.slice(point);
  return `${p.neg ? '-' : ''}${int}${frac ? '.' + frac : ''}`;
}

/** A stored fraction (0.200000) as a percentage (20%). */
export function rateAsPct(v: string | null | undefined, dp = 1): string {
  if (v === null || v === undefined) return '—';
  return `${plain(shift(String(v), 2), dp)}%`;
}

/** A value that is already a percentage (e.g. actual_margin_pct). */
export function pct(v: string | null | undefined, dp = 1): string {
  if (v === null || v === undefined) return '—';
  return `${plain(v, dp)}%`;
}

/** Percentage input (20) → stored fraction (0.2). */
export function pctToRate(v: string): string {
  return shift(v.trim() || '0', -2);
}

export function date(v: string | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function dateTime(v: string | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v);
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function monthLabel(period: string | null | undefined): string {
  if (!isPeriod(period)) return '—';
  const [y, m] = period.split('-');
  const d = new Date(Number(y), Number(m) - 1, 1);
  return d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
}

/** The month `back` months before this one, as YYYY-MM. Counted on year and month only, so the 29th to 31st cannot skip a month. */
export function periodAgo(back = 0): string {
  const d = new Date();
  const total = d.getFullYear() * 12 + d.getMonth() - back;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

export function currentPeriod(): string {
  return periodAgo(0);
}

export const isPeriod = (v: string | null | undefined): v is string => !!v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

export const humanize = (s: string | null | undefined) => (s ? s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '—');

/** Ratio of two decimal strings for bar widths only (display, not money). */
export function ratio(part: string | null | undefined, whole: string | null | undefined): number {
  const a = Number(part);
  const b = Number(whole);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) return 0;
  return Math.max(0, a / b);
}

/** a − b on decimal strings, exact to 4 places (BigInt, no floats). */
export function minus(a: string | null | undefined, b: string | null | undefined): string | null {
  const toUnits = (v: string) => {
    const r = roundStr(v, 4);
    if (r === null) return null;
    const neg = r.startsWith('-');
    const [i, fr = ''] = r.replace('-', '').split('.');
    const n = BigInt(i! + fr.padEnd(4, '0'));
    return neg ? -n : n;
  };
  if (a == null || b == null) return null;
  const x = toUnits(String(a));
  const y = toUnits(String(b));
  if (x === null || y === null) return null;
  const d = x - y;
  const neg = d < 0n;
  const s = (neg ? -d : d).toString().padStart(5, '0');
  return `${neg ? '-' : ''}${s.slice(0, -4)}.${s.slice(-4)}`;
}

/** Unit as displayed: litres as "L" so it is never misread as the digit 1. */
export const unitLabel = (u: string | null | undefined) => (!u ? '' : /^(l|litre|liter|litres|liters)$/i.test(u) ? 'L' : u);
