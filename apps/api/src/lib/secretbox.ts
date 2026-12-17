import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Encrypts small secrets (authenticator seeds) before they are stored, with a key that is
 * held in the server's configuration and never in the database (fix list L5). A copy of
 * the database alone is then not enough to generate anyone's sign-in codes.
 * Format: enc1:<iv>:<tag>:<ciphertext>, each part base64url. AES-256-GCM.
 */
const PREFIX = 'enc1:';
const keyOf = (secret: string) => createHash('sha256').update(secret).digest();

export function sealSecret(key: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(key), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${PREFIX}${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${data.toString('base64url')}`;
}

export const isSealed = (stored: string) => stored.startsWith(PREFIX);

/** Values stored before encryption was introduced are returned as they are; the caller seals them on next use. */
export function openSecret(key: string, stored: string): string {
  if (!isSealed(stored)) return stored;
  const [iv, tag, data] = stored.slice(PREFIX.length).split(':');
  if (!iv || !tag || !data) throw new Error('Stored secret is malformed');
  const decipher = createDecipheriv('aes-256-gcm', keyOf(key), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}
