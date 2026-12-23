import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The connection to Paystack (development task B). It is the same merchant account the
 * website uses: this system holds its own copy of the secret key, starts its own transactions
 * and asks Paystack itself whether each one was paid. Nothing here trusts a redirect or a
 * message shown to the client.
 */
export type PaystackVerification = {
  /** Paystack's word for the transaction: success, failed, abandoned, ongoing, pending... */
  status: string;
  /** In the smallest unit of the currency (kobo for NGN), as Paystack reports it. */
  amount: number;
  currency: string;
  reference: string;
  channel: string | null;
  paidAt: string | null;
  raw: unknown;
};

export interface Paystack {
  /** False when no secret key is set: payment links cannot be issued and notifications are refused. */
  readonly configured: boolean;
  initialize(input: { email: string; amount: number; currency: string; reference: string; callbackUrl: string; metadata?: Record<string, unknown> }): Promise<{ authorizationUrl: string }>;
  /** What Paystack holds for a reference; null when it has never heard of it. Throws when it cannot be reached or answers with something unusable. */
  verify(reference: string): Promise<PaystackVerification | null>;
  /** Whether `signature` is Paystack's HMAC of exactly these bytes. */
  validSignature(rawBody: string, signature: string | undefined): boolean;
}

/** Paystack could not be reached, or its answer was incomplete. The payment stays as it was and is checked again later. */
export class PaystackUnavailable extends Error {}

const BASE = 'https://api.paystack.co';
const TIMEOUT_MS = 15_000;

export class PaystackClient implements Paystack {
  constructor(private secretKey: string | undefined, private fetcher: typeof fetch = fetch) {}

  get configured() {
    return !!this.secretKey;
  }

  private async call(path: string, body?: unknown): Promise<{ ok: boolean; status: number; json: any }> {
    if (!this.secretKey) throw new PaystackUnavailable('Paystack is not configured');
    let res: Response;
    try {
      res = await this.fetcher(BASE + path, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${this.secretKey}`, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new PaystackUnavailable(`Paystack could not be reached: ${(err as Error).message}`);
    }
    let json: any = null;
    try { json = await res.json(); } catch { /* handled by the callers: no body is an unusable answer */ }
    return { ok: res.ok, status: res.status, json };
  }

  async initialize(input: { email: string; amount: number; currency: string; reference: string; callbackUrl: string; metadata?: Record<string, unknown> }) {
    const r = await this.call('/transaction/initialize', {
      email: input.email, amount: input.amount, currency: input.currency, reference: input.reference,
      callback_url: input.callbackUrl, metadata: input.metadata ?? {},
    });
    const url = r.json?.data?.authorization_url;
    if (!r.ok || r.json?.status !== true || typeof url !== 'string' || !url.startsWith('https://')) {
      throw new PaystackUnavailable(`Paystack did not start the payment: ${String(r.json?.message ?? r.status).slice(0, 200)}`);
    }
    return { authorizationUrl: url };
  }

  async verify(reference: string) {
    const r = await this.call(`/transaction/verify/${encodeURIComponent(reference)}`);
    if (r.status >= 500 || r.status === 429 || r.status === 401 || r.json === null) {
      throw new PaystackUnavailable(`Paystack answered ${r.status} when asked about ${reference}`);
    }
    // A reference nobody ever opened the checkout for.
    if (!r.ok || r.json.status !== true) {
      if (r.status === 400 || r.status === 404) return null;
      throw new PaystackUnavailable(`Paystack answered ${r.status} when asked about ${reference}`);
    }
    return parseVerification(r.json.data);
  }

  validSignature(rawBody: string, signature: string | undefined) {
    if (!this.secretKey || !signature) return false;
    const expected = Buffer.from(createHmac('sha512', this.secretKey).update(rawBody, 'utf8').digest('hex'));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }
}

/** An answer missing any of the facts the checks rely on is refused, never guessed at. */
export function parseVerification(d: any): PaystackVerification {
  if (!d || typeof d.status !== 'string' || !Number.isSafeInteger(d.amount) || typeof d.currency !== 'string' || typeof d.reference !== 'string') {
    throw new PaystackUnavailable('Paystack gave an incomplete answer about the payment');
  }
  return {
    status: d.status, amount: d.amount, currency: d.currency.toUpperCase(), reference: d.reference,
    channel: typeof d.channel === 'string' ? d.channel : null,
    paidAt: typeof d.paid_at === 'string' ? d.paid_at : null,
    raw: d,
  };
}
