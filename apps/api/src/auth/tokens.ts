import { SignJWT, jwtVerify } from 'jose';
import type { Queryable } from '../db/types';
import { randomToken, sha256 } from '../lib/crypto';
import { unauthorized } from '../errors';

export type StaffRole = 'super_admin' | 'admin' | 'consultant';

export type AccessClaims =
  | { typ: 'staff'; sub: string; role: StaffRole }
  | { typ: 'client'; sub: string; bid: string };

type ChallengeClaims = { typ: '2fa'; sub: string };

const ACCESS_TTL = '15m';
const CHALLENGE_TTL = '5m';
const REFRESH_DAYS = 30;

export class TokenService {
  private key: Uint8Array;
  constructor(secret: string) {
    this.key = new TextEncoder().encode(secret);
  }

  async signAccess(claims: AccessClaims): Promise<string> {
    const { sub, ...rest } = claims;
    return new SignJWT(rest).setProtectedHeader({ alg: 'HS256' }).setSubject(sub).setIssuedAt()
      .setExpirationTime(ACCESS_TTL).sign(this.key);
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'] });
      if (payload.typ === 'staff' && typeof payload.role === 'string' && payload.sub) {
        return { typ: 'staff', sub: payload.sub, role: payload.role as StaffRole };
      }
      if (payload.typ === 'client' && typeof payload.bid === 'string' && payload.sub) {
        return { typ: 'client', sub: payload.sub, bid: payload.bid };
      }
    } catch {
      /* fall through */
    }
    throw unauthorized('Invalid or expired token');
  }

  async signChallenge(staffId: string): Promise<string> {
    return new SignJWT({ typ: '2fa' }).setProtectedHeader({ alg: 'HS256' }).setSubject(staffId)
      .setIssuedAt().setExpirationTime(CHALLENGE_TTL).sign(this.key);
  }

  async verifyChallenge(token: string): Promise<ChallengeClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'] });
      if (payload.typ === '2fa' && payload.sub) return { typ: '2fa', sub: payload.sub };
    } catch {
      /* fall through */
    }
    throw unauthorized('Two-factor challenge expired; log in again');
  }
}

/** Opaque, rotating refresh tokens; only the hash is stored. */
export async function issueRefreshToken(q: Queryable, accountType: 'staff' | 'client', accountId: string) {
  const token = randomToken();
  await q.query(
    `INSERT INTO refresh_tokens (account_type, account_id, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(days => $4))`,
    [accountType, accountId, sha256(token), REFRESH_DAYS],
  );
  return token;
}

export async function consumeRefreshToken(q: Queryable, accountType: 'staff' | 'client', token: string) {
  const { rows } = await q.query<{ id: string; account_id: string; expires_at: Date; revoked_at: Date | null }>(
    `SELECT id, account_id, expires_at, revoked_at FROM refresh_tokens
     WHERE token_hash = $1 AND account_type = $2 FOR UPDATE`,
    [sha256(token), accountType],
  );
  const row = rows[0];
  if (!row) throw unauthorized('Invalid refresh token');
  if (row.revoked_at) {
    // Reuse of a rotated token: revoke the whole family for this account.
    await q.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL`, [
      row.account_id,
    ]);
    throw unauthorized('Refresh token reuse detected; all sessions signed out');
  }
  if (new Date(row.expires_at) < new Date()) throw unauthorized('Refresh token expired');
  await q.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1`, [row.id]);
  return row.account_id;
}

export async function revokeRefreshToken(q: Queryable, token: string) {
  await q.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`, [
    sha256(token),
  ]);
}
