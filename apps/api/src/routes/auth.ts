import { z } from 'zod';
import { staffBaseUrl } from '../lib/area';
import type { AppDeps } from '../app';
import type { FastifyInstance } from 'fastify';
import { requireStaff, route } from '../guard';
import { withContext } from '../db/context';
import type { Queryable } from '../db/types';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ACCOUNT_MAX_FAILED_LOGINS, hashPassword, LOCK_MINUTES, MAX_FAILED_LOGINS, passwordSchema, verifyPassword } from '../auth/passwords';
import { consumeRefreshToken, issueRefreshToken, limitSessions, revokeRefreshToken, SESSION_MAX_DAYS } from '../auth/tokens';
import { isSealed, openSecret, sealSecret } from '../lib/secretbox';
import { newTotpSecret, otpauthUrl, verifyTotp } from '../auth/totp';
import { audit } from '../lib/audit';
import { randomToken, sha256 } from '../lib/crypto';
import { parse } from '../lib/validate';
import { notifyStaff, sendEmail } from '../lib/notify';
import { AppError, notFound, unauthorized } from '../errors';

const credentials = z.object({ email: z.string().email().max(320), password: z.string().min(1).max(200) });
const PUBLIC = { auth: 'public' } as const;

/** Failure writes (lockout counter, audit) must commit, so the tx returns the error and we throw after. */
function unwrap<T extends object>(r: T | { error: AppError }): T {
  if ('error' in r && r.error instanceof AppError) throw r.error;
  return r as T;
}

export const RECOVERY_CODE_COUNT = 10;
/** Ten characters shown as XXXXX-XXXXX; matched without case or separators. */
const newRecoveryCode = () => {
  const raw = randomToken(12).replace(/[^a-zA-Z0-9]/g, '').toUpperCase().padEnd(10, 'X').slice(0, 10);
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
};
const normaliseRecoveryCode = (c: string) => c.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

/** One-time password-set/reset token, emailed as a link. Only the hash is stored. */
export async function createPasswordToken(q: Queryable, accountType: 'staff' | 'client', accountId: string, hours: number) {
  const token = randomToken();
  await q.query(
    `INSERT INTO password_reset_tokens (account_type, account_id, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(hours => $4))`,
    [accountType, accountId, sha256(token), hours],
  );
  return token;
}

export function authRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db, tokens, mailer, config } = deps;
  const anon = <T>(fn: (q: Queryable) => Promise<T>) => withContext(db, { role: 'anonymous', actorId: null, businessId: null }, fn);
  const waitText = (seconds: number) => {
    const minutes = Math.ceil(seconds / 60);
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
    const hours = Math.ceil(minutes / 60);
    return `about ${hours} hour${hours === 1 ? '' : 's'}`;
  };
  const secondsUntil = (until: Date | string) => Math.max(1, Math.ceil((new Date(until).getTime() - Date.now()) / 1000));
  /** The sign-in screen counts down from retryAfterSeconds. */
  const locked = (until: Date | string) =>
    new AppError(423, 'ACCOUNT_LOCKED', `Too many failed attempts. Try again in ${waitText(secondsUntil(until))}.`, undefined, { retryAfterSeconds: secondsUntil(until) });

  // ── Lockout (fix list L4; growing lock, migration 022) ──────────────
  // Failures are counted for the account and the caller's address together, so a stranger
  // who knows an email address locks only themselves out. Five failures lock that pair for
  // 15 minutes, and each further lock lasts twice as long as the last, up to 24 hours. The
  // account as a whole locks at a much higher count, against guessing spread over many addresses.
  //
  // An email with no account is counted in exactly the same way, under an id made from the
  // email, so the answers (attempts left, the lock) never show whether an account exists.
  type Kind = 'staff' | 'client';
  type Acct = { id: string; email?: string; locked_until?: string | Date | null };
  type Failure = { lockedUntil: Date | null; attemptsLeft: number };
  const TABLE = { staff: 'staff_accounts', client: 'client_accounts' } as const;
  const throttleId = (kind: Kind, acct: Acct | undefined, email: string) => {
    if (acct) return acct.id;
    const h = sha256(`no-account:${kind}:${email.trim().toLowerCase()}`);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  };
  /** When this caller may try again, or null when they are not locked out. */
  const lockedUntil = async (q: Queryable, kind: Kind, acct: Acct | undefined, email: string, ip: string): Promise<Date | null> => {
    const times: Date[] = [];
    if (acct?.locked_until && new Date(acct.locked_until) > new Date()) times.push(new Date(acct.locked_until));
    const t = (await q.query<{ t: string | Date | null }>('SELECT app.login_locked_until($1, $2, $3) AS t', [kind, throttleId(kind, acct, email), ip])).rows[0]?.t;
    if (t) times.push(new Date(t));
    return times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null;
  };
  const failedLogin = async (q: Queryable, kind: Kind, acct: Acct | undefined, email: string, ip: string): Promise<Failure> => {
    if (acct) {
      const r = await q.query<{ failed_logins: number }>(
        `UPDATE ${TABLE[kind]} SET failed_logins = failed_logins + 1,
           locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) END WHERE id = $1 RETURNING failed_logins`,
        [acct.id, ACCOUNT_MAX_FAILED_LOGINS, LOCK_MINUTES],
      );
      // The whole account has just been locked: someone may be guessing from many addresses (spec 1.16).
      if (r.rows[0]?.failed_logins === ACCOUNT_MAX_FAILED_LOGINS) {
        await notifyStaff(q, { event: 'account_locked', businessId: null, audience: ['super_admin'], payload: { accountType: kind, accountId: acct.id, email } });
      }
    }
    const f = (
      await q.query<{ locked_until: string | Date | null; attempts_left: number; locks: number }>(
        'SELECT * FROM app.login_failed($1, $2, $3, $4, $5)', [kind, throttleId(kind, acct, email), ip, MAX_FAILED_LOGINS, LOCK_MINUTES])
    ).rows[0]!;
    // Locked out a second time in a row from the same place: worth a Super Admin's attention.
    if (acct && f.locked_until && f.locks === 2) {
      await notifyStaff(q, { event: 'account_locked', businessId: null, audience: ['super_admin'], payload: { accountType: kind, accountId: acct.id, email, repeated: true } });
    }
    return { lockedUntil: f.locked_until ? new Date(f.locked_until) : null, attemptsLeft: f.attempts_left };
  };
  /** A refused sign-in says how many tries are left, or how long the lock that it caused lasts. */
  const refused = (code: string, message: string, f: Failure) =>
    new AppError(401, code, message, undefined, f.lockedUntil ? { attemptsLeft: 0, retryAfterSeconds: secondsUntil(f.lockedUntil) } : { attemptsLeft: f.attemptsLeft });
  const clearedLogin = (q: Queryable, kind: Kind, id: string, ip: string | null) => q.query('SELECT app.login_cleared($1, $2, $3)', [kind, id, ip]);

  // ── Refresh token cookie (fix list M11) ─────────────────────────────
  // The refresh token never reaches page scripts: it travels only in an httpOnly cookie,
  // sent only to the auth routes and only from this site's own pages.
  const cookieName = (kind: Kind) => `egf_rt_${kind}`;
  const cookieFlags = `Path=/v1/auth; HttpOnly; SameSite=Strict${config.APP_BASE_URL.startsWith('https:') ? '; Secure' : ''}`;
  const setRefresh = (reply: FastifyReply, kind: Kind, token: string) =>
    reply.header('set-cookie', `${cookieName(kind)}=${token}; Max-Age=${SESSION_MAX_DAYS * 86400}; ${cookieFlags}`);
  const clearRefresh = (reply: FastifyReply, kind: Kind) => reply.header('set-cookie', `${cookieName(kind)}=; Max-Age=0; ${cookieFlags}`);
  const readRefresh = (req: FastifyRequest, kind: Kind): string | null => {
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const [name, ...value] = part.trim().split('=');
      if (name === cookieName(kind) && value.length) return value.join('=');
    }
    return null;
  };

  // ── Authenticator secrets (fix list L5): encrypted with a key held outside the database.
  const totpKey = config.TOTP_ENC_KEY ?? `totp:${config.JWT_SECRET}`;

  // ── Staff ───────────────────────────────────────────────────────────
  route(app, 'POST', '/v1/auth/staff/login', PUBLIC, async (req) => {
    const body = parse(credentials, req.body);
    return unwrap(await anon(async (q) => {
      const s = (await q.query('SELECT * FROM staff_accounts WHERE lower(email) = lower($1)', [body.email])).rows[0];
      const until = await lockedUntil(q, 'staff', s, body.email, req.ip);
      if (until) throw locked(until);
      const good = await verifyPassword(body.password, s?.password_hash);
      if (!s || !good || s.status !== 'active') {
        const f = await failedLogin(q, 'staff', s, body.email, req.ip);
        await audit(q, { actorType: 'anonymous', actorId: s?.id ?? null, action: 'staff.login', outcome: 'denied', ip: req.ip });
        return { error: refused('INVALID_CREDENTIALS', 'Email or password is incorrect', f) };
      }
      // The failure counter is cleared only once the second factor passes, so wrong codes
      // cannot be retried without limit by repeating the password step.
      const challengeToken = await tokens.signChallenge(s.id);
      if (!s.totp_enabled) {
        // Two-factor is mandatory for staff: first login enrols.
        const secret = s.totp_secret ? openSecret(totpKey, s.totp_secret) : newTotpSecret();
        if (!s.totp_secret || !isSealed(s.totp_secret)) await q.query('UPDATE staff_accounts SET totp_secret = $2 WHERE id = $1', [s.id, sealSecret(totpKey, secret)]);
        return { twoFactor: 'enrol', challengeToken, secret, otpauthUrl: otpauthUrl(secret, s.email, config.TOTP_ISSUER) };
      }
      return { twoFactor: 'verify', challengeToken };
    }));
  });

  route(app, 'POST', '/v1/auth/staff/2fa', PUBLIC, async (req, reply) => {
    const body = parse(
      z.object({ challengeToken: z.string(), code: z.string().optional(), recoveryCode: z.string().max(64).optional() })
        .refine((b) => !!b.code || !!b.recoveryCode, { message: 'Enter a code', path: ['code'] }),
      req.body,
    );
    const { sub } = await tokens.verifyChallenge(body.challengeToken);
    const { refreshToken, ...session } = unwrap<Record<string, unknown> & { refreshToken: string }>(await anon(async (q) => {
      const s = (await q.query('SELECT * FROM staff_accounts WHERE id = $1', [sub])).rows[0];
      if (!s || s.status !== 'active') throw unauthorized();
      const until = await lockedUntil(q, 'staff', s, s.email, req.ip);
      if (until) throw locked(until);
      let passed = false;
      let usedRecoveryCode = false;
      if (body.recoveryCode && s.totp_enabled) {
        const used = await q.query(
          `UPDATE staff_recovery_codes SET used_at = now() WHERE staff_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id`,
          [s.id, sha256(normaliseRecoveryCode(body.recoveryCode))],
        );
        passed = usedRecoveryCode = used.rows.length === 1;
      } else if (body.code) {
        passed = !!s.totp_secret && verifyTotp(openSecret(totpKey, s.totp_secret), body.code);
      }
      if (!passed) {
        const f = await failedLogin(q, 'staff', s, s.email, req.ip);
        await audit(q, { actorType: 'staff', actorId: s.id, action: 'staff.2fa', outcome: 'denied', ip: req.ip });
        return { error: refused('INVALID_CODE', 'The code is incorrect', f) };
      }
      await q.query(
        'UPDATE staff_accounts SET totp_enabled = true, failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1',
        [s.id],
      );
      await clearedLogin(q, 'staff', s.id, req.ip);
      // A secret stored before encryption was introduced is sealed the first time it is used.
      if (s.totp_secret && !isSealed(s.totp_secret)) await q.query('UPDATE staff_accounts SET totp_secret = $2 WHERE id = $1', [s.id, sealSecret(totpKey, s.totp_secret)]);
      await audit(q, { actorType: 'staff', actorId: s.id, action: 'staff.login', after: usedRecoveryCode ? { recoveryCode: true } : undefined, ip: req.ip });
      const codesLeft = (await q.query<{ n: number }>('SELECT count(*)::int AS n FROM staff_recovery_codes WHERE staff_id = $1 AND used_at IS NULL', [s.id])).rows[0]!.n;
      return {
        usedRecoveryCode,
        recoveryCodesLeft: codesLeft,
        accessToken: await tokens.signAccess({ typ: 'staff', sub: s.id, role: s.role }),
        refreshToken: await issueRefreshToken(q, 'staff', s.id),
        staff: { id: s.id, email: s.email, fullName: s.full_name, role: s.role },
      };
    }));
    setRefresh(reply, 'staff', refreshToken);
    return session;
  });

  /** Rotates the refresh token in the cookie and returns a new access token. */
  const refreshed = async (req: FastifyRequest, reply: FastifyReply, kind: Kind, fn: (q: Queryable, token: string) => Promise<{ accessToken: string; refreshToken: string } | { error: AppError }>) => {
    const current = readRefresh(req, kind);
    if (!current) throw unauthorized('Not signed in');
    const r = await anon((q) => fn(q, current));
    if ('error' in r) {
      clearRefresh(reply, kind);
      throw r.error;
    }
    setRefresh(reply, kind, r.refreshToken);
    return { accessToken: r.accessToken };
  };

  route(app, 'POST', '/v1/auth/staff/refresh', PUBLIC, async (req, reply) =>
    refreshed(req, reply, 'staff', async (q, token) => {
      const c = await consumeRefreshToken(q, 'staff', token);
      if ('error' in c) return c;
      const s = (await q.query('SELECT id, role, status FROM staff_accounts WHERE id = $1', [c.accountId])).rows[0];
      if (!s || s.status !== 'active') return { error: unauthorized() };
      return {
        accessToken: await tokens.signAccess({ typ: 'staff', sub: s.id, role: s.role }),
        refreshToken: await issueRefreshToken(q, 'staff', s.id, c.sessionStartedAt),
      };
    }));

  // ── Client ──────────────────────────────────────────────────────────
  route(app, 'POST', '/v1/auth/client/login', PUBLIC, async (req, reply) => {
    const body = parse(credentials, req.body);
    const c = (await anon((q) => q.query('SELECT * FROM app.auth_find_client($1)', [body.email]))).rows[0];
    const until = await anon((q) => lockedUntil(q, 'client', c, body.email, req.ip));
    if (until) throw locked(until);
    const good = await verifyPassword(body.password, c?.password_hash);
    if (!c) {
      const f = await anon(async (q) => {
        await audit(q, { actorType: 'anonymous', actorId: null, action: 'client.login', outcome: 'denied', ip: req.ip });
        return failedLogin(q, 'client', undefined, body.email, req.ip);
      });
      throw refused('INVALID_CREDENTIALS', 'Email or password is incorrect', f);
    }
    const { refreshToken, ...session } = unwrap<Record<string, unknown> & { refreshToken: string }>(await withContext(db, { role: 'client', actorId: c.id, businessId: c.business_id }, async (q) => {
      if (!good || c.status !== 'active') {
        const f = await failedLogin(q, 'client', c, body.email, req.ip);
        await audit(q, { actorType: 'client', actorId: c.id, businessId: c.business_id, action: 'client.login', outcome: 'denied', ip: req.ip });
        return { error: refused('INVALID_CREDENTIALS', 'Email or password is incorrect', f) };
      }
      await q.query('UPDATE client_accounts SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [c.id]);
      await clearedLogin(q, 'client', c.id, req.ip);
      const refreshToken = await issueRefreshToken(q, 'client', c.id);
      // Spec 1.4 (8): one account for one business, on a limited number of devices at once.
      const ended = await limitSessions(q, 'client', c.id, config.CLIENT_MAX_SESSIONS);
      await audit(q, { actorType: 'client', actorId: c.id, businessId: c.business_id, action: 'client.login', ip: req.ip, ...(ended ? { after: { sessionsEnded: ended } } : {}) });
      return {
        accessToken: await tokens.signAccess({ typ: 'client', sub: c.id, bid: c.business_id }),
        refreshToken,
      };
    }));
    setRefresh(reply, 'client', refreshToken);
    return session;
  });

  route(app, 'POST', '/v1/auth/client/refresh', PUBLIC, async (req, reply) =>
    refreshed(req, reply, 'client', async (q, token) => {
      const t = await consumeRefreshToken(q, 'client', token);
      if ('error' in t) return t;
      const c = (await q.query('SELECT * FROM app.auth_client_by_id($1)', [t.accountId])).rows[0];
      if (!c || c.status !== 'active') return { error: unauthorized() };
      return {
        accessToken: await tokens.signAccess({ typ: 'client', sub: c.id, bid: c.business_id }),
        refreshToken: await issueRefreshToken(q, 'client', c.id, t.sessionStartedAt),
      };
    }));

  for (const kind of ['staff', 'client'] as const) {
    route(app, 'POST', `/v1/auth/${kind}/logout`, PUBLIC, async (req, reply) => {
      const token = readRefresh(req, kind);
      if (token) {
        await anon(async (q) => {
          const r = await revokeRefreshToken(q, token);
          // Spec 1.11: logout is part of the audit trail.
          if (r) await audit(q, { actorType: r.account_type, actorId: r.account_id, action: `${r.account_type}.logout`, ip: req.ip });
        });
      }
      clearRefresh(reply, kind);
      return reply.code(204).send();
    });
  }

  // ── Recovery codes and second-factor reset (staff, signed in) ───────
  route(app, 'POST', '/v1/auth/staff/recovery-codes', { auth: 'staff' }, async (req) => {
    const staff = requireStaff(req);
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    await req.tx(async (q) => {
      // A new set replaces the old one, so a lost sheet can be invalidated.
      await q.query('DELETE FROM staff_recovery_codes WHERE staff_id = $1', [staff.id]);
      for (const c of codes) {
        await q.query('INSERT INTO staff_recovery_codes (staff_id, code_hash) VALUES ($1, $2)', [staff.id, sha256(normaliseRecoveryCode(c))]);
      }
      await audit(q, { ...req.auditActor(), action: 'staff.recovery_codes', entity: 'staff_accounts', entityId: staff.id, after: { count: codes.length } });
    });
    // Shown once; only hashes are stored.
    return { codes };
  });

  // After signing in with a recovery code: discard the old authenticator and enrol a new one at next sign-in.
  route(app, 'POST', '/v1/auth/staff/2fa/reset', { auth: 'staff' }, async (req, reply) => {
    const staff = requireStaff(req);
    await req.tx(async (q) => {
      await q.query('UPDATE staff_accounts SET totp_secret = NULL, totp_enabled = false WHERE id = $1', [staff.id]);
      await q.query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [staff.id]);
      await audit(q, { ...req.auditActor(), action: 'staff.2fa_reset', entity: 'staff_accounts', entityId: staff.id, after: { self: true } });
    });
    return reply.code(204).send();
  });

  // ── Password reset (both account types) ─────────────────────────────
  route(app, 'POST', '/v1/auth/password/forgot', PUBLIC, async (req, reply) => {
    const body = parse(z.object({ email: z.string().email(), accountType: z.enum(['staff', 'client']) }), req.body);
    // Each side resets its own passwords, at its own address.
    if (req.area !== 'both' && req.area !== body.accountType) throw notFound('Page');
    await anon(async (q) => {
      const acct =
        body.accountType === 'staff'
          ? (await q.query(`SELECT id, email FROM staff_accounts WHERE lower(email) = lower($1) AND status = 'active'`, [body.email])).rows[0]
          : (await q.query(`SELECT id FROM app.auth_find_client($1) WHERE status <> 'disabled'`, [body.email])).rows[0];
      await audit(q, { actorType: 'anonymous', actorId: acct?.id ?? null, action: 'password.forgot', after: { accountType: body.accountType }, outcome: acct ? 'success' : 'denied', ip: req.ip });
      if (!acct) return;
      const token = await createPasswordToken(q, body.accountType, acct.id, 1);
      await sendEmail(q, mailer, {
        to: body.email,
        template: 'password_reset',
        subject: 'Reset your password',
        text: `Reset your password: ${body.accountType === 'staff' ? staffBaseUrl(config) : config.APP_BASE_URL}/reset-password?token=${token}${body.accountType === 'staff' ? '&for=staff' : ''} (valid for 1 hour)`,
      });
    });
    // Same answer whether or not the account exists. Whether this system sends email at all is not a secret.
    return reply.code(202).send({
      emailEnabled: mailer.enabled,
      message: mailer.enabled
        ? 'If that account exists, a reset link has been sent.'
        : 'This system does not send email. Ask your administrator for a new sign-in link.',
    });
  });

  route(app, 'POST', '/v1/auth/password/reset', PUBLIC, async (req, reply) => {
    const body = parse(z.object({ token: z.string().min(20), password: passwordSchema }), req.body);
    const hash = await hashPassword(body.password);
    const t = (
      await anon((q) =>
        q.query(
          `UPDATE password_reset_tokens SET used_at = now()
           WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() AND account_type = ANY($2::text[])
           RETURNING account_type, account_id`,
          // A link opened at the other side's address is not used up: it still works where it belongs.
          [sha256(body.token), req.area === 'both' ? ['staff', 'client'] : [req.area]],
        ),
      )
    ).rows[0];
    if (!t) throw new AppError(400, 'INVALID_TOKEN', 'This link is invalid or has expired');
    if (t.account_type === 'staff') {
      await anon(async (q) => {
        await q.query('UPDATE staff_accounts SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [t.account_id, hash]);
        await clearedLogin(q, 'staff', t.account_id, null);
        await q.query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [t.account_id]);
        await audit(q, { actorType: 'staff', actorId: t.account_id, action: 'password.reset', ip: req.ip });
      });
    } else {
      const c = (await anon((q) => q.query('SELECT * FROM app.auth_client_by_id($1)', [t.account_id]))).rows[0];
      if (!c) throw new AppError(400, 'INVALID_TOKEN', 'This link is invalid or has expired');
      await withContext(db, { role: 'client', actorId: c.id, businessId: c.business_id }, async (q) => {
        await q.query(
          `UPDATE client_accounts SET password_hash = $2, failed_logins = 0, locked_until = NULL,
             status = CASE WHEN status = 'invited' THEN 'active' ELSE status END WHERE id = $1`,
          [c.id, hash],
        );
        await q.query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [c.id]);
        await clearedLogin(q, 'client', c.id, null);
        await audit(q, { actorType: 'client', actorId: c.id, businessId: c.business_id, action: 'password.reset', ip: req.ip });
      });
    }
    return reply.code(204).send();
  });
}
