import Fastify, { type FastifyError, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { closePdfWorker } from './services/pdf-pool';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import type { Config } from './config';
import type { Database } from './db/types';
import { TokenService } from './auth/tokens';
import { registerGuard, route } from './guard';
import { AppError } from './errors';
import { createStorage, type Storage } from './lib/storage';
import { createMailer, type Mailer } from './lib/mailer';
import { JobQueue } from './services/jobs';
import { authRoutes } from './routes/auth';
import { staffRoutes } from './routes/staff';
import { rightsRoutes } from './routes/rights';
import { businessRoutes } from './routes/businesses';
import { onboardingRoutes, MAX_UPLOAD_BYTES } from './routes/onboarding';
import { reportRoutes } from './routes/reports';
import { auditRoutes } from './routes/audit';
import { meRoutes } from './routes/me';
import { costingRoutes } from './routes/costing';
import { webAppServer } from './web';
import { brandedAddressRedirect } from './lib/area';
import { analysisRoutes } from './routes/analysis';
import { notificationRoutes } from './routes/notifications';
import { requestRoutes } from './routes/requests';
import { PaystackClient, type Paystack } from './lib/paystack';
import { schemaChecker } from './db/schema-check';

export type AppDeps = {
  config: Config;
  db: Database;
  tokens: TokenService;
  mailer: Mailer;
  storage: Storage;
  queue: JobQueue;
  paystack: Paystack;
};

export async function buildApp(opts: {
  config: Config;
  db: Database;
  mailer?: Mailer;
  storage?: Storage;
  /** Tests stand in for Paystack; otherwise the account behind PAYSTACK_SECRET_KEY is used. */
  paystack?: Paystack;
  logger?: boolean;
  /** Off in the test suite unless a test asks for it. */
  rateLimit?: boolean;
}): Promise<{ app: FastifyInstance; deps: AppDeps }> {
  // Fix list M2: the caller's address comes from the connection unless the configuration names
  // the proxies in front of the API. X-Forwarded-For from anyone else is ignored.
  const serverOptions: FastifyServerOptions = {
    logger: opts.logger ?? false,
    bodyLimit: 5 * 1024 * 1024,
    // Fastify accepts a hop count at run time; its types leave the number out.
    trustProxy: opts.config.TRUST_PROXY as FastifyServerOptions['trustProxy'] & boolean,
  };
  const app = Fastify(serverOptions);
  const storage = opts.storage ?? createStorage(opts.config);
  const deps: AppDeps = {
    config: opts.config,
    db: opts.db,
    tokens: new TokenService(opts.config.JWT_SECRET),
    mailer: opts.mailer ?? createMailer(opts.config, { info: (m) => app.log.info(m), error: (o, m) => app.log.error(o, m) }),
    storage,
    queue: new JobQueue(opts.db, storage, (err) => app.log.error({ err }, 'background job failed')),
    paystack: opts.paystack ?? new PaystackClient(opts.config.PAYSTACK_SECRET_KEY),
  };
  // Finish the job in hand before the database closes; queued jobs wait for the next start.
  app.addHook('onClose', async () => { await deps.queue.stop(); await closePdfWorker(); });

  await app.register(helmet);
  if (opts.rateLimit ?? opts.config.NODE_ENV !== 'test') {
    // Per-route limits only (see `route` in guard.ts): sign-in, password and onboarding-link routes.
    await app.register(rateLimit, {
      global: false,
      errorResponseBuilder: (_req, ctx) =>
        new AppError(429, 'RATE_LIMITED', `Too many attempts. Try again in ${Math.ceil(ctx.ttl / 1000)} seconds.`),
    });
  }
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 } });
  app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_req, body, done) => done(null, body));

  // Set below, where the guard has always been registered; the error handler only runs once requests arrive.
  let guard!: ReturnType<typeof registerGuard>;
  app.setErrorHandler(async (err: FastifyError & { code?: string }, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({ code: err.code, message: err.message, ...(err.fields && { fields: err.fields }), ...(err.details && { details: err.details }) });
    }
    // Postgres errors surfaced from constraints, triggers and RLS.
    switch (err.code) {
      case '42501': // insufficient_privilege: RLS WITH CHECK, protection triggers, revoked grants
        return reply.code(403).send({ code: 'FORBIDDEN', message: 'This change is not allowed' });
      case '23505':
        return reply.code(409).send({ code: 'DUPLICATE', message: 'A record with these details already exists' });
      case '23514':
      case '23502':
      case '22P02':
        return reply.code(400).send({ code: 'VALIDATION_FAILED', message: 'Some values are not valid' });
      case '23503':
        return reply.code(409).send({ code: 'REFERENCED', message: 'A related record is missing or still in use' });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ code: err.code ?? 'BAD_REQUEST', message: err.message });
    }
    req.log.error({ err }, 'unhandled error');
    // Spec 1.11: failed actions are logged too. A separate transaction, since the request's own
    // rolled back. Only reads that fail are left out: nothing was attempted that needs a record.
    if (req.method !== 'GET' && req.method !== 'HEAD') await guard.auditFailure(req, err);
    return reply.code(500).send({ code: 'INTERNAL', message: 'Something went wrong' });
  });

  const web = opts.config.WEB_DIST ? webAppServer(opts.config.WEB_DIST) : null;
  // In production, a page opened at the hosting platform's own address moves to the branded one.
  const branded = opts.config.NODE_ENV === 'production' ? brandedAddressRedirect(opts.config) : null;
  app.setNotFoundHandler(async (req, reply) => {
    if (web && branded && (req.method === 'GET' || req.method === 'HEAD')) {
      const to = branded(req.host, req.url);
      if (to) return reply.code(302).header('cache-control', 'no-store').header('location', to).send();
    }
    if (web && (await web(req, reply))) return reply;
    return reply.code(404).send({ code: 'NOT_FOUND', message: 'Not found' });
  });

  guard = registerGuard(app, deps.db, deps.tokens, opts.config);
  // Fails while the database is missing migrations this build needs, so Render keeps the previous
  // deploy live instead of switching to one whose screens would fail. File names go to the log only.
  const schemaMissing = schemaChecker(deps.db);
  route(app, 'GET', '/health', { auth: 'public' }, async (req, reply) => {
    const missing = await schemaMissing();
    if (missing.length) {
      req.log.error({ missing }, 'database is missing migrations: apply them as owner (npm run migrate)');
      return reply.code(503).send({ ok: false, reason: 'database migrations pending', missing: missing.length });
    }
    return { ok: true };
  });
  // What the screens need to know before anyone signs in. Nothing here is secret.
  route(app, 'GET', '/v1/config', { auth: 'public' }, async (req) => ({
    // 'staff' or 'client' when the two sides have their own addresses; 'both' when they share one.
    area: req.area,
    emailEnabled: deps.mailer.enabled,
    timezone: opts.config.APP_TIMEZONE,
    supportContact: opts.config.SUPPORT_CONTACT ?? null,
  }));
  authRoutes(app, deps);
  staffRoutes(app, deps);
  rightsRoutes(app);
  businessRoutes(app, deps);
  onboardingRoutes(app, deps);
  reportRoutes(app, deps);
  auditRoutes(app);
  meRoutes(app, deps);
  costingRoutes(app, deps);
  analysisRoutes(app, deps);
  notificationRoutes(app);
  await requestRoutes(app, deps);

  return { app, deps };
}
