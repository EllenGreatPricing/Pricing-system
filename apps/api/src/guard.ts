import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod } from 'fastify';
import type { Database, Queryable } from './db/types';
import { withContext, type ContextRole } from './db/context';
import type { StaffRole, TokenService } from './auth/tokens';
import type { Config } from './config';
import { audit } from './lib/audit';
import { sha256 } from './lib/crypto';
import { areaResolver, type Area } from './lib/area';
import { ALL_RIGHTS, roleRights, type ClientRight, type RightKey, type StaffRight } from './lib/rights';
import { roleLabel } from './lib/roles';
import { AppError, forbidden, notFound, unauthorized } from './errors';

export type StaffPerm = 'can_approve_reports' | 'can_assign_consultants' | 'can_manage_workspaces' | 'can_manage_operators';

/**
 * Every route declares this. A route without it is refused (fail closed).
 * - auth: who may call it at all.
 * - roles: staff roles allowed (default: all staff roles).
 * - right: a right the Super Admin switches on or off for a whole role (lib/rights.ts); the Super Admin always passes.
 * - clientRight: the same for the client role, on a route a client can call.
 * - perm: extra flag an Admin needs; the Super Admin always passes; Operators (role 'consultant') hold only report approval.
 * - business: route param that identifies the tenant, directly (no entity) or via an entity table.
 * - clientGate: what workspace/licence state a client needs ('none' | 'read' | 'write').
 */
export type Access = {
  auth: 'public' | 'staff' | 'client' | 'staff_or_client' | 'onboarding';
  roles?: readonly StaffRole[];
  perm?: StaffPerm;
  right?: StaffRight;
  clientRight?: ClientRight;
  business?: { param: string; entity?: string; from?: 'params' | 'body' };
  clientGate?: 'none' | 'read' | 'write';
};

export type Actor =
  | { kind: 'anonymous' }
  | {
      kind: 'staff';
      id: string;
      role: StaffRole;
      email: string;
      perms: Record<StaffPerm, boolean>;
      rights: ReadonlySet<RightKey>;
    }
  | {
      kind: 'client';
      id: string;
      businessId: string;
      workspaceStatus: string;
      licenceActive: boolean;
      rights: ReadonlySet<RightKey>;
    }
  | { kind: 'onboarding'; linkId: string; businessId: string };

declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor;
    businessId: string | null;
    /** Which side of the system the address this request came to serves (lib/area.ts). */
    readonly area: Area;
    /** Runs fn in one transaction with this request's RLS context. */
    tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
    /** Audit helper bound to this request's actor. */
    auditActor(): { actorType: 'staff' | 'client' | 'onboarding' | 'anonymous'; actorId: string | null; ip: string };
  }
  interface FastifyContextConfig {
    access?: Access;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function contextRole(actor: Actor): ContextRole {
  switch (actor.kind) {
    case 'staff':
      return actor.role;
    case 'client':
      return 'client';
    case 'onboarding':
      return 'onboarding';
    default:
      return 'anonymous';
  }
}

export function actorId(actor: Actor): string | null {
  if (actor.kind === 'staff' || actor.kind === 'client') return actor.id;
  if (actor.kind === 'onboarding') return actor.linkId;
  return null;
}

export function registerGuard(app: FastifyInstance, db: Database, tokens: TokenService, config: Config) {
  limits = { auth: config.RATE_LIMIT_AUTH_PER_MINUTE, onboarding: config.RATE_LIMIT_ONBOARDING_PER_MINUTE };
  const areaOf = areaResolver(config);
  app.decorateRequest('area', { getter(this: FastifyRequest) { return areaOf(this.host); } });
  app.decorateRequest('actor', null as any);
  app.decorateRequest('businessId', null);
  app.decorateRequest('tx', function (this: FastifyRequest, fn: (q: Queryable) => Promise<unknown>) {
    return withContext(db, { role: contextRole(this.actor), actorId: actorId(this.actor), businessId: this.businessId }, fn);
  } as FastifyRequest['tx']);
  app.decorateRequest('auditActor', function (this: FastifyRequest) {
    const a = this.actor;
    const actorType = a.kind === 'staff' ? 'staff' : a.kind === 'client' ? 'client' : a.kind === 'onboarding' ? 'onboarding' : 'anonymous';
    return { actorType, actorId: actorId(a), ip: this.ip } as const;
  });

  const anon = <T>(fn: (q: Queryable) => Promise<T>) =>
    withContext(db, { role: 'anonymous', actorId: null, businessId: null }, fn);

  async function deny(req: FastifyRequest, businessId: string | null, reason: string) {
    // Separate transaction so the record survives the request's failure.
    const a = req.auditActor();
    await withContext(db, { role: 'system', actorId: a.actorId, businessId: null }, (q) =>
      audit(q, {
        ...a,
        businessId: businessId && UUID_RE.test(businessId) ? businessId : null,
        action: 'access.denied',
        entity: 'route',
        after: { method: req.method, url: req.routeOptions.url, reason },
        outcome: 'denied',
      }),
    ).catch((err) => req.log.error({ err }, 'failed to audit denial'));
  }

  async function loadActor(req: FastifyRequest, access: Access): Promise<Actor> {
    if (access.auth === 'onboarding') {
      const token = req.headers['x-onboarding-token'];
      if (typeof token !== 'string' || token.length < 20) throw unauthorized('Onboarding link required');
      const link = (
        await anon((q) =>
          q.query<{ link_id: string; business_id: string; expires_at: Date; used_at: Date | null; revoked_at: Date | null }>(
            'SELECT * FROM app.onboarding_resolve($1)',
            [sha256(token)],
          ),
        )
      ).rows[0];
      if (!link || link.revoked_at || link.used_at || new Date(link.expires_at) < new Date()) {
        throw unauthorized('This onboarding link is invalid or has expired');
      }
      const ws = (
        await withContext(db, { role: 'onboarding', actorId: link.link_id, businessId: link.business_id }, (q) =>
          q.query<{ workspace_status: string }>('SELECT workspace_status FROM businesses WHERE id = $1', [link.business_id]),
        )
      ).rows[0];
      if (!ws || ws.workspace_status !== 'pending') {
        throw forbidden('Onboarding is closed: this workspace has already been activated');
      }
      return { kind: 'onboarding', linkId: link.link_id, businessId: link.business_id };
    }

    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      if (access.auth === 'public') return { kind: 'anonymous' };
      throw unauthorized();
    }
    const claims = await tokens.verifyAccess(header.slice(7));

    if (claims.typ === 'staff') {
      const s = (
        await anon((q) =>
          q.query(
            `SELECT id, email, role, status, can_approve_reports, can_assign_consultants, can_manage_workspaces, can_manage_operators
             FROM staff_accounts WHERE id = $1`,
            [claims.sub],
          ),
        )
      ).rows[0];
      if (!s || s.status !== 'active') throw unauthorized('Account is not active');
      const rights = s.role === 'super_admin' ? ALL_RIGHTS : await anon((q) => roleRights(q, s.role));
      return {
        kind: 'staff',
        id: s.id,
        role: s.role,
        email: s.email,
        perms: {
          can_approve_reports: s.can_approve_reports,
          can_assign_consultants: s.can_assign_consultants,
          can_manage_workspaces: s.can_manage_workspaces,
          can_manage_operators: s.can_manage_operators,
        },
        rights,
      };
    }

    const c = (await anon((q) => q.query('SELECT * FROM app.auth_client_by_id($1)', [claims.sub]))).rows[0];
    if (!c || c.status !== 'active' || c.business_id !== claims.bid) throw unauthorized('Account is not active');
    const b = (
      await withContext(db, { role: 'client', actorId: c.id, businessId: c.business_id }, (q) =>
        q.query(
          `SELECT b.workspace_status,
                  (l.status = 'active' AND l.expires_on >= (now() AT TIME ZONE $2)::date AND l.starts_on <= (now() AT TIME ZONE $2)::date) AS licence_active
           FROM businesses b LEFT JOIN licences l ON l.business_id = b.id WHERE b.id = $1`,
          [c.business_id, config.APP_TIMEZONE],
        ),
      )
    ).rows[0];
    return {
      kind: 'client',
      id: c.id,
      businessId: c.business_id,
      workspaceStatus: b?.workspace_status ?? 'pending',
      licenceActive: !!b?.licence_active,
      rights: await anon((q) => roleRights(q, 'client')),
    };
  }

  app.addHook('preHandler', async (req) => {
    // No route matched: the not-found handler answers (a JSON 404, or a page of the web app).
    if (req.is404) return;
    const access = req.routeOptions.config?.access;
    if (!access) throw new AppError(500, 'ROUTE_ACCESS_UNDECLARED', 'Route has no access declaration');

    // 0. Staff and clients use different addresses when STAFF_BASE_URL is set: a route for the
    //    other side answers "not found" here, as if it did not exist.
    const area = req.area;
    if (area !== 'both') {
      const url = req.routeOptions.url ?? '';
      const staffOnly = access.auth === 'staff' || url.startsWith('/v1/auth/staff/');
      const clientOnly = access.auth === 'client' || access.auth === 'onboarding' || url.startsWith('/v1/auth/client/') || url.startsWith('/v1/onboarding/');
      if ((area === 'client' && staffOnly) || (area === 'staff' && clientOnly)) {
        req.actor = { kind: 'anonymous' };
        await deny(req, null, `${area} address`);
        throw notFound('Page');
      }
    }

    req.actor = await loadActor(req, access);
    const actor = req.actor;
    if ((area === 'client' && actor.kind === 'staff') || (area === 'staff' && (actor.kind === 'client' || actor.kind === 'onboarding'))) {
      await deny(req, null, `${area} address`);
      throw notFound('Page');
    }

    // 1. Who may call this route at all.
    const allowed =
      access.auth === 'public' ||
      (access.auth === 'onboarding' && actor.kind === 'onboarding') ||
      (access.auth === 'staff' && actor.kind === 'staff') ||
      (access.auth === 'client' && actor.kind === 'client') ||
      (access.auth === 'staff_or_client' && (actor.kind === 'staff' || actor.kind === 'client'));
    if (!allowed) {
      await deny(req, null, 'wrong account type');
      throw actor.kind === 'anonymous' ? unauthorized() : forbidden();
    }

    // 2. Staff role and permission flags.
    if (actor.kind === 'staff') {
      if (access.roles && !access.roles.includes(actor.role)) {
        await deny(req, null, `role ${actor.role} not allowed`);
        throw forbidden();
      }
      // Admins need the flag; consultants only ever hold the report-approval flag (matrix "No*").
      const flagHolder = actor.role === 'admin' || (actor.role === 'consultant' && access.perm === 'can_approve_reports');
      if (access.perm && actor.role !== 'super_admin' && !(flagHolder && actor.perms[access.perm])) {
        await deny(req, null, `missing permission ${access.perm}`);
        throw forbidden(`This needs the ${access.perm.replace(/_/g, ' ')} permission`);
      }
      // What the Super Admin allows this role as a whole.
      if (access.right && !actor.rights.has(access.right)) {
        await deny(req, null, `right ${access.right} is off for ${actor.role}`);
        throw new AppError(403, 'RIGHT_OFF', `The Super Admin has turned this off for the ${roleLabel(actor.role)} role`);
      }
    }

    // 3. Client workspace and licence state.
    if (actor.kind === 'client') {
      const gate = access.clientGate ?? (req.method === 'GET' ? 'read' : 'write');
      if (gate !== 'none' && actor.workspaceStatus === 'archived') throw forbidden('This workspace is archived');
      if (gate === 'read' && !['active', 'suspended'].includes(actor.workspaceStatus)) {
        throw forbidden('This workspace is not active yet');
      }
      if (gate === 'write' && (actor.workspaceStatus !== 'active' || !actor.licenceActive)) {
        throw forbidden('Your workspace or licence is not active, so changes are disabled');
      }
      if (access.clientRight && !actor.rights.has(access.clientRight)) {
        await deny(req, actor.businessId, `right ${access.clientRight} is off for clients`);
        throw new AppError(403, 'RIGHT_OFF', 'This is handled by the Ellen Great team. Ask your consultant if you need it changed.');
      }
      req.businessId = actor.businessId; // always from the token, never from the URL
    }
    if (actor.kind === 'onboarding') req.businessId = actor.businessId;

    // 4. Tenant scope for staff: resolve the business, then check assignment.
    if (access.business && actor.kind === 'staff') {
      const source = (access.business.from === 'body' ? req.body : req.params) as Record<string, unknown> | undefined;
      const raw = source?.[access.business.param];
      if (typeof raw !== 'string' || !UUID_RE.test(raw)) throw notFound();
      let bid: string | null = raw;
      const entity = access.business.entity;
      const { canAccess, resolved } = await anon(async (q) => {
        if (entity) bid = (await q.query<{ b: string | null }>('SELECT app.business_of($1, $2) AS b', [entity, raw])).rows[0]?.b ?? null;
        if (!bid) return { canAccess: false, resolved: null };
        const r = await q.query<{ ok: boolean }>('SELECT app.staff_can_access($1, $2) AS ok', [bid, actor.id]);
        return { canAccess: !!r.rows[0]?.ok, resolved: bid };
      });
      if (!canAccess) {
        await deny(req, resolved, 'business not assigned');
        throw notFound(); // never confirm that another tenant's record exists
      }
      req.businessId = resolved;
    }
  });

  /**
   * Spec 1.11: a change that fails with a server error is logged as failed. A separate
   * transaction, since the request's own rolled back. Called by the app's error handler.
   */
  async function auditFailure(req: FastifyRequest, err: Error) {
    const a = req.actor ? req.auditActor() : { actorType: 'anonymous' as const, actorId: null, ip: req.ip };
    await withContext(db, { role: 'system', actorId: a.actorId, businessId: null }, (q) =>
      audit(q, {
        ...a,
        businessId: req.businessId && UUID_RE.test(req.businessId) ? req.businessId : null,
        action: 'request.failed',
        entity: 'route',
        after: { method: req.method, url: req.routeOptions.url, error: err.message.slice(0, 200) },
        outcome: 'failed',
      }),
    ).catch((e) => req.log.error({ err: e }, 'failed to audit a failed request'));
  }
  return { auditFailure };
}

let limits = { auth: 20, onboarding: 120 };

/** Routes reached with no session at all: the website's hand-off, Paystack's notifications, the client's payment page. */
const OUTSIDE = ['/v1/intake/', '/v1/hooks/', '/v1/pay/'];

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Route helper: access is a required argument, so no route can forget it. */
export function route(app: FastifyInstance, method: Method, url: string, access: Access, handler: RouteHandlerMethod) {
  // Brute-force protection where no session exists yet. Ignored when the rate-limit plugin is not registered.
  const max = url.startsWith('/v1/auth/') ? limits.auth : url.startsWith('/v1/onboarding/') || url === '/v1/files' || OUTSIDE.some((p) => url.startsWith(p)) ? limits.onboarding : null;
  const config = max === null ? { access } : { access, rateLimit: { max, timeWindow: '1 minute' } };
  app.route({ method, url, config, handler });
}

export function requireStaff(req: FastifyRequest) {
  if (req.actor.kind !== 'staff') throw forbidden();
  return req.actor;
}

export type Reply = FastifyReply;
