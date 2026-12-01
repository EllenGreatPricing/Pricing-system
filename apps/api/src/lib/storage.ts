import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { hmac, safeEqual } from './crypto';

/**
 * Private object storage. Files are never public: downloads go through a
 * short-lived signed URL. LocalStorage serves those URLs from the API itself;
 * an S3-compatible implementation would return a presigned URL instead.
 */
export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  signedUrl(key: string, ttlSeconds: number, filename?: string): string;
  verify(key: string, exp: number, sig: string): boolean;
}

export const SIGNED_URL_TTL_SECONDS = 600; // 10 minutes

export class LocalStorage implements Storage {
  constructor(
    private root: string,
    private secret: string,
    private apiBaseUrl: string,
  ) {}

  private resolve(key: string) {
    if (!/^[\w\-/.]+$/.test(key) || key.includes('..')) throw new Error('Invalid storage key');
    return path.join(this.root, key);
  }

  async put(key: string, data: Buffer) {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }

  get(key: string) {
    return readFile(this.resolve(key));
  }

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
