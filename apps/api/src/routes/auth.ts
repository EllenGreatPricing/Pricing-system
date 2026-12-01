import { z } from 'zod';
import type { AppDeps } from '../app';
import type { FastifyInstance } from 'fastify';
import { route } from '../guard';
import { withContext } from '../db/context';
import type { Queryable } from '../db/types';
import { hashPassword, LOCK_MINUTES, MAX_FAILED_LOGINS, passwordSchema, verifyPassword } from '../auth/passwords';
import { consumeRefreshToken, issueRefreshToken, revokeRefreshToken } from '../auth/tokens';
import { newTotpSecret, otpauthUrl, verifyTotp } from '../auth/totp';
import { audit } from '../lib/audit';
import { randomToken, sha256 } from '../lib/crypto';
import { parse } from '../lib/validate';
import { AppError, unauthorized } from '../errors';

const credentials = z.object({ email: z.string().email().max(320), password: z.string().min(1).max(200) });
const PUBLIC = { auth: 'public' } as const;

/** Failure writes (lockout counter, audit) must commit, so the tx returns the error and we throw after. */
function unwrap<T extends object>(r: T | { error: AppError }): T {
  if ('error' in r && r.error instanceof AppError) throw r.error;
  return r as T;
}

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
  const locked = () => new AppError(423, 'ACCOUNT_LOCKED', `Too many failed attempts. Try again in ${LOCK_MINUTES} minutes.`);

  // ── Staff ───────────────────────────────────────────────────────────
  route(app, 'POST', '/v1/auth/staff/login', PUBLIC, async (req) => {
    const body = parse(credentials, req.body);
    return unwrap(await anon(async (q) => {
      const s = (await q.query('SELECT * FROM staff_accounts WHERE lower(email) = lower($1)', [body.email])).rows[0];
      if (s?.locked_until && new Date(s.locked_until) > new Date()) throw locked();
      const good = await verifyPassword(body.password, s?.password_hash);
      if (!s || !good || s.status !== 'active') {
        if (s) {
          await q.query(
            `UPDATE staff_accounts SET failed_logins = failed_logins + 1,
               locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) END
             WHERE id = $1`,
            [s.id, MAX_FAILED_LOGINS, LOCK_MINUTES],
          );
        }
        await audit(q, { actorType: 'anonymous', actorId: s?.id ?? null, action: 'staff.login', outcome: 'denied', ip: req.ip });
        return { error: new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect') };
      }
      await q.query('UPDATE staff_accounts SET failed_logins = 0, locked_until = NULL WHERE id = $1', [s.id]);
      const challengeToken = await tokens.signChallenge(s.id);
      if (!s.totp_enabled) {
        // Two-factor is mandatory for staff: first login enrols.
        const secret = s.totp_secret ?? newTotpSecret();
        if (!s.totp_secret) await q.query('UPDATE staff_accounts SET totp_secret = $2 WHERE id = $1', [s.id, secret]);
        return { twoFactor: 'enrol', challengeToken, secret, otpauthUrl: otpauthUrl(secret, s.email, config.TOTP_ISSUER) };
      }
      return { twoFactor: 'verify', challengeToken };
    }));
  });

  route(app, 'POST', '/v1/auth/staff/2fa', PUBLIC, async (req) => {
    const body = parse(z.object({ challengeToken: z.string(), code: z.string() }), req.body);
    const { sub } = await tokens.verifyChallenge(body.challengeToken);
    return unwrap(await anon(async (q) => {
      const s = (await q.query('SELECT * FROM staff_accounts WHERE id = $1', [sub])).rows[0];
      if (!s || s.status !== 'active') throw unauthorized();
      if (s.locked_until && new Date(s.locked_until) > new Date()) throw locked();
      if (!s.totp_secret || !verifyTotp(s.totp_secret, body.code)) {
        await q.query(
          `UPDATE staff_accounts SET failed_logins = failed_logins + 1,
             locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) END WHERE id = $1`,
          [s.id, MAX_FAILED_LOGINS, LOCK_MINUTES],
        );
        await audit(q, { actorType: 'staff', actorId: s.id, action: 'staff.2fa', outcome: 'denied', ip: req.ip });
        return { error: new AppError(401, 'INVALID_CODE', 'The code is incorrect') };
      }
      await q.query(
        'UPDATE staff_accounts SET totp_enabled = true, failed_logins = 0, last_login_at = now() WHERE id = $1',
        [s.id],
      );
      await audit(q, { actorType: 'staff', actorId: s.id, action: 'staff.login', ip: req.ip });
      return {
        accessToken: await tokens.signAccess({ typ: 'staff', sub: s.id, role: s.role }),
        refreshToken: await issueRefreshToken(q, 'staff', s.id),
        staff: { id: s.id, email: s.email, fullName: s.full_name, role: s.role },
      };
    }));
  });

  route(app, 'POST', '/v1/auth/staff/refresh', PUBLIC, async (req) => {
    const { refreshToken } = parse(z.object({ refreshToken: z.string() }), req.body);
    return anon(async (q) => {
      const id = await consumeRefreshToken(q, 'staff', refreshToken);
      const s = (await q.query('SELECT id, role, status FROM staff_accounts WHERE id = $1', [id])).rows[0];
      if (!s || s.status !== 'active') throw unauthorized();
      return {
        accessToken: await tokens.signAccess({ typ: 'staff', sub: s.id, role: s.role }),
        refreshToken: await issueRefreshToken(q, 'staff', s.id),
      };
    });
  });

  // ── Client ──────────────────────────────────────────────────────────
  route(app, 'POST', '/v1/auth/client/login', PUBLIC, async (req) => {
    const body = parse(credentials, req.body);
    const c = (await anon((q) => q.query('SELECT * FROM app.auth_find_client($1)', [body.email]))).rows[0];
    if (c?.locked_until && new Date(c.locked_until) > new Date()) throw locked();
    const good = await verifyPassword(body.password, c?.password_hash);
    if (!c) {
      await anon((q) => audit(q, { actorType: 'anonymous', actorId: null, action: 'client.login', outcome: 'denied', ip: req.ip }));
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    return unwrap(await withContext(db, { role: 'client', actorId: c.id, businessId: c.business_id }, async (q) => {
      if (!good || c.status !== 'active') {
        await q.query(
          `UPDATE client_accounts SET failed_logins = failed_logins + 1,
             locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) END WHERE id = $1`,
          [c.id, MAX_FAILED_LOGINS, LOCK_MINUTES],
        );
        await audit(q, { actorType: 'client', actorId: c.id, businessId: c.business_id, action: 'client.login', outcome: 'denied', ip: req.ip });
        return { error: new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect') };
      }
      await q.query('UPDATE client_accounts SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [c.id]);
      await audit(q, { actorType: 'client', actorId: c.id, businessId: c.business_id, action: 'client.login', ip: req.ip });
      return {
        accessToken: await tokens.signAccess({ typ: 'client', sub: c.id, bid: c.business_id }),
        refreshToken: await issueRefreshToken(q, 'client', c.id),
      };
    }));
  });

  route(app, 'POST', '/v1/auth/client/refresh', PUBLIC, async (req) => {
    const { refreshToken } = parse(z.object({ refreshToken: z.string() }), req.body);
    return anon(async (q) => {
      const id = await consumeRefreshToken(q, 'client', refreshToken);
      const c = (await q.query('SELECT * FROM app.auth_client_by_id($1)', [id])).rows[0];
      if (!c || c.status !== 'active') throw unauthorized();
      return {
        accessToken: await tokens.signAccess({ typ: 'client', sub: c.id, bid: c.business_id }),
        refreshToken: await issueRefreshToken(q, 'client', c.id),
      };
    });
  });

  for (const kind of ['staff', 'client'] as const) {
    route(app, 'POST', `/v1/auth/${kind}/logout`, PUBLIC, async (req, reply) => {
      const { refreshToken } = parse(z.object({ refreshToken: z.string() }), req.body);
      await anon((q) => revokeRefreshToken(q, refreshToken));
      return reply.code(204).send();
    });
  }

  // ── Password reset (both account types) ─────────────────────────────
  route(app, 'POST', '/v1/auth/password/forgot', PUBLIC, async (req, reply) => {
    const body = parse(z.object({ email: z.string().email(), accountType: z.enum(['staff', 'client']) }), req.body);
    await anon(async (q) => {
      const acct =
        body.accountType === 'staff'
          ? (await q.query(`SELECT id, email FROM staff_accounts WHERE lower(email) = lower($1) AND status = 'active'`, [body.email])).rows[0]
          : (await q.query(`SELECT id FROM app.auth_find_client($1) WHERE status <> 'disabled'`, [body.email])).rows[0];
      if (!acct) return;
      const token = await createPasswordToken(q, body.accountType, acct.id, 1);
      await mailer.send({
        to: body.email,
        template: 'password_reset',
        subject: 'Reset your password',
        text: `Reset your password: ${config.APP_BASE_URL}/reset-password?token=${token} (valid for 1 hour)`,
      });
    });
    // Same answer whether or not the account exists.
    return reply.code(202).send({ message: 'If that account exists, a reset link has been sent.' });
  });

  route(app, 'POST', '/v1/auth/password/reset', PUBLIC, async (req, reply) => {
    const body = parse(z.object({ token: z.string().min(20), password: passwordSchema }), req.body);
    const hash = await hashPassword(body.password);
    const t = (
      await anon((q) =>
        q.query(
          `UPDATE password_reset_tokens SET used_at = now()
           WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
           RETURNING account_type, account_id`,
          [sha256(body.token)],
        ),
      )
    ).rows[0];
    if (!t) throw new AppError(400, 'INVALID_TOKEN', 'This link is invalid or has expired');
    if (t.account_type === 'staff') {
      await anon(async (q) => {
        await q.query('UPDATE staff_accounts SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [t.account_id, hash]);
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
        await audit(q, { actorType: 'client', actorId: c.id, businessId: c.business_id, action: 'password.reset', ip: req.ip });
      });
    }
    return reply.code(204).send();
  });
}
