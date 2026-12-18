/**
 * Display formatting for documents the server produces (PDF reports), done on decimal strings
 * and never through floats, so a figure prints exactly as calculated. It mirrors
 * apps/web/src/lib/format.ts so a report reads the same on screen and on paper.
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
export function roundStr(v: unknown, dp = 2): string | null {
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

const group = (int: string) => int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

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

/**
 * The symbol a business's currency is written with. A symbol the PDF font cannot draw
 * (the cedi, "F CFA" with its narrow space) falls back to the ISO code, so no amount ever
 * prints with a missing glyph.
 */
export function currencySymbol(code: string | null | undefined): string {
  const c = (code || 'NGN').toUpperCase();
  let s: string;
  try {
    s = new Intl.NumberFormat('en-NG', { style: 'currency', currency: c, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0).find((p) => p.type === 'currency')?.value ?? c;
  } catch {
    s = c;
  }
  return /^[\x20-\x7E£€¥₦₹]+$/.test(s) ? (/^[A-Z]{2,}$/.test(s) ? `${s} ` : s) : `${c} `;
}

export type Formatter = ReturnType<typeof formatter>;

/** Formatting bound to one business's currency and the system time zone. */
export function formatter(currencyCode: string | null | undefined, timeZone: string) {
  const symbol = currencySymbol(currencyCode);
  const money = (v: unknown, dp = 2): string => {
    const r = roundStr(v, dp);
    if (r === null) return '—';
    const neg = r.startsWith('-');
    const [i, f] = r.replace('-', '').split('.');
    return `${neg ? '−' : ''}${symbol}${group(i!)}${f ? '.' + f : ''}`;
  };
  const plain = (v: unknown, dp = 2): string => {
    const r = roundStr(v, dp);
    if (r === null) return '—';
    const neg = r.startsWith('-');
    const [i, f] = r.replace('-', '').split('.');
    const trimmed = f ? f.replace(/0+$/, '') : '';
    return `${neg ? '−' : ''}${group(i!)}${trimmed ? '.' + trimmed : ''}`;
  };
  /** A value that is already a percentage (actual_margin_pct). */
  const pct = (v: unknown, dp = 1) => (v === null || v === undefined || v === '' ? '—' : `${plain(v, dp)}%`);
  /** A stored fraction (0.2) as a percentage (20%). */
  const rateAsPct = (v: unknown, dp = 1) => (v === null || v === undefined || v === '' ? '—' : `${plain(shift(String(v), 2), dp)}%`);
  const monthLabel = (period: string | null | undefined) => {
    if (!period) return '—';
    const m = /^(\d{4})-(\d{2})$/.exec(period);
    if (!m) return period;
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  };
  /** A calendar date. A plain YYYY-MM-DD (licence dates) is shown as written, never shifted by a zone. */
  const date = (v: unknown) => {
    if (!v) return '—';
    const plainDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
    if (plainDate) {
      return new Date(Date.UTC(Number(plainDate[1]), Number(plainDate[2]) - 1, Number(plainDate[3])))
        .toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    }
    const d = new Date(String(v));
    return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone });
  };
  const dateTime = (v: unknown) => {
    if (!v) return '—';
    const d = new Date(String(v));
    if (Number.isNaN(d.getTime())) return String(v);
    const when = d.toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone });
    const zone = zoneAbbreviation(timeZone, d);
    return zone ? `${when} ${zone}` : when;
  };
  return { symbol, money, plain, pct, rateAsPct, monthLabel, date, dateTime };
}

/** Abbreviations people use; Intl gives only "GMT+1" for many African zones. */
const ZONE_ABBR: Record<string, string> = {
  'Africa/Lagos': 'WAT', 'Africa/Accra': 'GMT', 'Africa/Nairobi': 'EAT', 'Africa/Johannesburg': 'SAST', 'Europe/London': '', UTC: 'UTC',
};
function zoneAbbreviation(timeZone: string, d: Date) {
  if (ZONE_ABBR[timeZone]) return ZONE_ABBR[timeZone];
  return new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'short' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? '';
}

/** "breakeven_quantity" → "Breakeven quantity". */
export const humanize = (s: string | null | undefined) => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : '—');
