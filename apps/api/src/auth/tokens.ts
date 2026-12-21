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
/** A session ends after this long without activity, and in any case after SESSION_MAX_DAYS. */
export const IDLE_MINUTES = { staff: 60, client: 12 * 60 } as const;
export const SESSION_MAX_DAYS = 30;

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

/** Opaque, rotating refresh tokens; only the hash is stored. Each one lives for the idle window. */
export async function issueRefreshToken(q: Queryable, accountType: 'staff' | 'client', accountId: string, sessionStartedAt?: Date | string) {
  const token = randomToken();
  await q.query(
    `INSERT INTO refresh_tokens (account_type, account_id, token_hash, expires_at, session_started_at)
     VALUES ($1, $2, $3, now() + make_interval(mins => $4), COALESCE($5::timestamptz, now()))`,
    [accountType, accountId, sha256(token), IDLE_MINUTES[accountType], sessionStartedAt ?? null],
  );
  return token;
}

/**
 * Spec 1.4 (8): keeps at most `max` live sessions for an account, ending the oldest ones.
 * Each live session holds exactly one unrevoked refresh token (rotation revokes the old one).
 * Returns how many sessions were ended.
 */
export async function limitSessions(q: Queryable, accountType: 'staff' | 'client', accountId: string, max: number): Promise<number> {
  if (max <= 0) return 0;
  const { rowCount } = await q.query(
    `UPDATE refresh_tokens SET revoked_at = now(), revoke_reason = 'evicted'
     WHERE id IN (
       SELECT id FROM refresh_tokens
       WHERE account_type = $1 AND account_id = $2 AND revoked_at IS NULL AND expires_at > now()
       ORDER BY session_started_at DESC, created_at DESC OFFSET $3)`,
    [accountType, accountId, max],
  );
  return rowCount ?? 0;
}

export type Consumed = { accountId: string; sessionStartedAt: Date | string } | { error: ReturnType<typeof unauthorized> };

/**
 * Returns the error instead of throwing it: revoking the token family on reuse must
 * commit, and a throw inside the caller's transaction would roll it back.
 */
export async function consumeRefreshToken(q: Queryable, accountType: 'staff' | 'client', token: string): Promise<Consumed> {
  const { rows } = await q.query<{ id: string; account_id: string; expires_at: Date; revoked_at: Date | null; revoke_reason: string | null; session_started_at: Date; too_old: boolean }>(
    `SELECT id, account_id, expires_at, revoked_at, revoke_reason, session_started_at,
            session_started_at < now() - make_interval(days => $3) AS too_old
     FROM refresh_tokens WHERE token_hash = $1 AND account_type = $2 FOR UPDATE`,
    [sha256(token), accountType, SESSION_MAX_DAYS],
  );
  const row = rows[0];
  if (!row) return { error: unauthorized('Invalid refresh token') };
  if (row.revoked_at && row.revoke_reason === 'evicted') {
    // Ended by a sign-in on another device (spec 1.4): not a stolen token.
    return { error: unauthorized('Signed out because this account signed in on another device') };
  }
  if (row.revoked_at) {
    // Reuse of a rotated token: revoke the whole family for this account.
    await q.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL`, [row.account_id]);
    return { error: unauthorized('Refresh token reuse detected; all sessions signed out') };
  }
  await q.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1`, [row.id]);
  if (new Date(row.expires_at) < new Date()) return { error: unauthorized('Signed out after a period of inactivity') };
  if (row.too_old) return { error: unauthorized('Session expired; sign in again') };
  return { accountId: row.account_id, sessionStartedAt: row.session_started_at };
}

export async function revokeRefreshToken(q: Queryable, token: string) {
  const r = await q.query<{ account_type: 'staff' | 'client'; account_id: string }>(
    `UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL RETURNING account_type, account_id`,
    [sha256(token)],
  );
  return r.rows[0] ?? null;
}
