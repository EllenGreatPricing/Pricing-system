/**
 * Fees for the service are held in the smallest unit of their currency (kobo for NGN), which
 * is how Paystack counts them. Every currency Paystack settles in uses two decimal places.
 */
export const PAYMENT_CURRENCIES = ['NGN', 'GHS', 'USD', 'ZAR', 'KES'] as const;
export type PaymentCurrency = (typeof PAYMENT_CURRENCIES)[number];

/** "25000" or "25000.50" to 2500000 / 2500050. Text arithmetic: no float touches the amount. */
export function toMinor(amount: string): number | null {
  const m = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!m) return null;
  const n = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(n) ? n : null;
}

/** 2500050, "NGN" to "NGN 25,000.50". */
export function formatMinor(minor: number | string | bigint, currency: string): string {
  const v = BigInt(minor);
  const whole = (v / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${currency} ${whole}.${(v % 100n).toString().padStart(2, '0')}`;
}
