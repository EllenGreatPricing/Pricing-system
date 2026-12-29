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

// ── Currency (fix list L10) ───────────────────────────────────────────
// Each business has its own currency. The screen showing a business sets it once; every
// amount on that screen is then written with its symbol. NGN until told otherwise.
let currencyCode = 'NGN';
let currencySymbol = '₦';
export function setCurrency(code: string | null | undefined) {
  const c = (code || 'NGN').toUpperCase();
  if (c === currencyCode) return;
  currencyCode = c;
  try {
    currencySymbol = new Intl.NumberFormat('en-NG', { style: 'currency', currency: c, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0).find((p) => p.type === 'currency')?.value ?? `${c} `;
  } catch {
    currencySymbol = `${c} `;
  }
}
export const currency = () => ({ code: currencyCode, symbol: currencySymbol });

/**
 * A fee for the service, held in the smallest unit of its own currency (kobo for NGN):
 * 25000050, "NGN" reads "NGN 250,000.50". Written with the currency code, because a fee can be
 * in a different currency from the business's costing figures on the same screen.
 */
export function minorMoney(minor: number | null | undefined, code: string | null | undefined): string {
  if (minor === null || minor === undefined || !code) return '—';
  const v = BigInt(Math.round(minor));
  return `${code} ${group((v / 100n).toString())}.${(v % 100n).toString().padStart(2, '0')}`;
}
/** The bare symbol for form labels: "Price (₦)". */
export const sym = () => currencySymbol.trim();

/** An amount in the current business's currency. (Named for the default, the naira.) */
export function naira(v: string | number | null | undefined, dp = 2): string {
  const r = roundStr(v, dp);
  if (r === null) return '—';
  const neg = r.startsWith('-');
  const [i, f] = r.replace('-', '').split('.');
  return `${neg ? '−' : ''}${currencySymbol}${group(i!)}${f ? '.' + f : ''}`;
}

/** A cost per unit: two decimals, and more only where they say something (₦2,600.00, ₦0.875, ₦0.0026). */
export function unitCost(v: string | number | null | undefined): string {
  const small = /^-?0\.00/.test(roundStr(v, 6) ?? '');
  return naira(v, small ? 6 : 4).replace(/(\.\d\d\d*?)0+$/, '$1');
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

// ── Time zone (fix list L12) ──────────────────────────────────────────
// Times are shown in the system's zone (from /v1/config), not the viewer's, with its
// abbreviation, so "14:05 WAT" means the same moment to everyone reading it.
let timeZone = 'Africa/Lagos';
/** Abbreviations people use; Intl gives only "GMT+1" for many African zones. */
const ZONE_ABBR: Record<string, string> = {
  'Africa/Lagos': 'WAT', 'Africa/Accra': 'GMT', 'Africa/Nairobi': 'EAT', 'Africa/Johannesburg': 'SAST', 'Europe/London': '', UTC: 'UTC',
};
export function setTimeZone(tz: string | null | undefined) {
  if (!tz) return;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    timeZone = tz;
  } catch {
    /* unknown zone: keep the default */
  }
}
function zoneLabel(d: Date) {
  const known = ZONE_ABBR[timeZone];
  if (known) return known;
  return new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'short' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? '';
}

/** A calendar date. A plain YYYY-MM-DD (licence dates) is shown as written, never shifted by a zone. */
export function date(v: string | null | undefined): string {
  if (!v) return '—';
  const plainDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (plainDate) {
    const d = new Date(Date.UTC(Number(plainDate[1]), Number(plainDate[2]) - 1, Number(plainDate[3])));
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone });
}

/** A moment, in the system's zone with its abbreviation: "12 Dec 2026, 14:05 WAT". */
export function dateTime(v: string | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  const s = d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone });
  const z = zoneLabel(d);
  return z ? `${s} ${z}` : s;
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

/** The names people see for the internal roles. The Operator role is stored as 'consultant'. */
const ROLE_LABELS: Record<string, string> = { super_admin: 'Super Admin', admin: 'Admin', consultant: 'Operator' };
export const roleLabel = (role: string | null | undefined) => (role ? ROLE_LABELS[role] ?? humanize(role) : '—');

const MEASURE_UNIT = /^(kg|g|mg|l|ml|cl|oz|lb|tsp|tbsp)$/i;
/** A quantity with its unit, in the plural where it is a count: "20 kg", "38 portions", "1 plate". */
export function counted(qty: string | null | undefined, unit: string | null | undefined, dp = 3): string {
  if (qty === null || qty === undefined) return '—';
  if (!unit) return plain(qty, dp);
  const same = MEASURE_UNIT.test(unit) || Number(qty) === 1 || unit.endsWith('s');
  return `${plain(qty, dp)} ${same ? unitLabel(unit) : unit.endsWith('ch') || unit.endsWith('x') ? `${unit}es` : `${unit}s`}`;
}
