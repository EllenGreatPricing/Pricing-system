import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config';
import { hmac, safeEqual } from './crypto';

/**
 * Private object storage. Files are never public: downloads go through a
 * short-lived signed URL which the API itself serves (GET /v1/files), so the
 * signature is checked here whichever store holds the bytes.
 */
export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Removes every object under a prefix (permanent deletion of a tenant's files). */
  deletePrefix(prefix: string): Promise<void>;
  signedUrl(key: string, ttlSeconds: number, filename?: string): string;
  verify(key: string, exp: number, sig: string): boolean;
}

export const SIGNED_URL_TTL_SECONDS = 600; // 10 minutes

const checkKey = (key: string) => {
  if (!/^[\w\-/.]+$/.test(key) || key.includes('..') || key.startsWith('/')) throw new Error('Invalid storage key');
  return key;
};

abstract class SignedStorage implements Storage {
  constructor(
    private secret: string,
    private apiBaseUrl: string,
  ) {}

  abstract put(key: string, data: Buffer): Promise<void>;
  abstract get(key: string): Promise<Buffer>;
  abstract deletePrefix(prefix: string): Promise<void>;

  signedUrl(key: string, ttlSeconds: number, filename?: string) {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = hmac(this.secret, `${key}:${exp}`);
    const params = new URLSearchParams({ key, exp: String(exp), sig });
    if (filename) params.set('name', filename);
    return `${this.apiBaseUrl}/v1/files?${params}`;
  }

  verify(key: string, exp: number, sig: string) {
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    return safeEqual(sig, hmac(this.secret, `${key}:${exp}`));
  }
}

/** Files on the server's own disk. Development, tests, and hosts with a persistent volume. */
export class LocalStorage extends SignedStorage {
  constructor(
    private root: string,
    secret: string,
    apiBaseUrl: string,
  ) {
    super(secret, apiBaseUrl);
  }

  private resolve(key: string) {
    return path.join(this.root, checkKey(key));
  }

  async put(key: string, data: Buffer) {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }

  get(key: string) {
    return readFile(this.resolve(key));
  }

  async deletePrefix(prefix: string) {
    await rm(this.resolve(prefix), { recursive: true, force: true });
  }
}

type Fetch = typeof fetch;

/**
 * A private Supabase Storage bucket, reached over its REST API with the
 * project's secret key. The key and the bucket never leave the server:
 * browsers still download through the API's own signed links.
 */
export class SupabaseStorage extends SignedStorage {
  private base: string;

  constructor(
    opts: { url: string; secretKey: string; bucket: string },
    secret: string,
    apiBaseUrl: string,
    private fetcher: Fetch = fetch,
  ) {
    super(secret, apiBaseUrl);
    this.base = `${opts.url.replace(/\/+$/, '')}/storage/v1`;
    this.bucket = opts.bucket;
    // Sent both ways, as supabase-js does: the project gateway accepts a secret key (sb_secret_...)
    // as the bearer token and swaps it for a short-lived service JWT before Storage sees it.
    this.headers = { apikey: opts.secretKey, authorization: `Bearer ${opts.secretKey}` };
  }
  private bucket: string;
  private headers: Record<string, string>;

  private async call(method: string, route: string, init: { body?: BodyInit; json?: unknown; headers?: Record<string, string> } = {}) {
    const res = await this.fetcher(`${this.base}${route}`, {
      method,
      headers: { ...this.headers, ...(init.json !== undefined && { 'content-type': 'application/json' }), ...init.headers },
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new Error(`Supabase Storage ${method} ${route.split('/').slice(0, 3).join('/')} failed with ${res.status}: ${detail}`);
    }
    return res;
  }

  private object(key: string) {
    return `/object/${this.bucket}/${checkKey(key).split('/').map(encodeURIComponent).join('/')}`;
  }

  async put(key: string, data: Buffer) {
    await this.call('POST', this.object(key), {
      body: new Uint8Array(data),
      headers: { 'content-type': 'application/octet-stream', 'x-upsert': 'true' },
    });
  }

  async get(key: string) {
    return Buffer.from(await (await this.call('GET', this.object(key))).arrayBuffer());
  }

  /** Folders are only name prefixes in a bucket, so every object beneath is found and removed. */
  async deletePrefix(prefix: string) {
    const PAGE = 100;
    const walk = async (folder: string): Promise<string[]> => {
      const found: string[] = [];
      for (let offset = 0; ; offset += PAGE) {
        const res = await this.call('POST', `/object/list/${this.bucket}`, { json: { prefix: folder, limit: PAGE, offset } });
        const page = (await res.json()) as { name: string; id: string | null }[];
        for (const entry of page) {
          const full = `${folder}/${entry.name}`;
          if (entry.id === null) found.push(...(await walk(full)));
          else found.push(full);
        }
        if (page.length < PAGE) return found;
      }
    };
    const keys = await walk(checkKey(prefix).replace(/\/+$/, ''));
    for (let i = 0; i < keys.length; i += PAGE) {
      await this.call('DELETE', `/object/${this.bucket}`, { json: { prefixes: keys.slice(i, i + PAGE) } });
    }
  }

  /** Creates the private bucket if it is not there yet. Used by the setup script. */
  async ensureBucket(): Promise<'created' | 'exists'> {
    const res = await this.fetcher(`${this.base}/bucket/${this.bucket}`, { headers: this.headers });
    if (res.ok) {
      const bucket = (await res.json()) as { public?: boolean };
      if (bucket.public) throw new Error(`Bucket "${this.bucket}" is public. Make it private before using it.`);
      return 'exists';
    }
    await this.call('POST', '/bucket', { json: { id: this.bucket, name: this.bucket, public: false } });
    return 'created';
  }
}

export function createStorage(cfg: Config): Storage {
  if (cfg.STORAGE_DRIVER === 'supabase') {
    return new SupabaseStorage(
      { url: cfg.SUPABASE_URL!, secretKey: cfg.SUPABASE_SECRET_KEY!, bucket: cfg.SUPABASE_STORAGE_BUCKET },
      cfg.URL_SIGNING_SECRET,
      cfg.API_BASE_URL,
    );
  }
  return new LocalStorage(cfg.STORAGE_DIR, cfg.URL_SIGNING_SECRET, cfg.API_BASE_URL);
}
