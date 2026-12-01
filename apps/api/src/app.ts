import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import type { Config } from './config';
import type { Database } from './db/types';
import { TokenService } from './auth/tokens';
import { registerGuard, route } from './guard';
import { AppError } from './errors';
import { LocalStorage, type Storage } from './lib/storage';
import { OutboxMailer, type Mailer } from './lib/mailer';
import { JobQueue } from './services/export';
import { authRoutes } from './routes/auth';
import { staffRoutes } from './routes/staff';
import { businessRoutes } from './routes/businesses';
import { onboardingRoutes, MAX_UPLOAD_BYTES } from './routes/onboarding';
import { reportRoutes } from './routes/reports';
import { auditRoutes } from './routes/audit';
import { meRoutes } from './routes/me';
import { costingRoutes } from './routes/costing';
import { analysisRoutes } from './routes/analysis';

export type AppDeps = {
  config: Config;
  db: Database;
  tokens: TokenService;
  mailer: Mailer;
  storage: Storage;
  queue: JobQueue;
};

export async function buildApp(opts: {
  config: Config;
  db: Database;
  mailer?: Mailer;
  storage?: Storage;
  logger?: boolean;
}): Promise<{ app: FastifyInstance; deps: AppDeps }> {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 5 * 1024 * 1024, trustProxy: true });
  const deps: AppDeps = {
    config: opts.config,
    db: opts.db,
    tokens: new TokenService(opts.config.JWT_SECRET),
    mailer: opts.mailer ?? new OutboxMailer((m) => app.log.info(m)),
    storage: opts.storage ?? new LocalStorage(opts.config.STORAGE_DIR, opts.config.URL_SIGNING_SECRET, opts.config.API_BASE_URL),
    queue: new JobQueue((err) => app.log.error({ err }, 'background job failed')),
  };

  await app.register(helmet);
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 } });
  app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_req, body, done) => done(null, body));

  app.setErrorHandler((err: FastifyError & { code?: string }, req, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({ code: err.code, message: err.message, ...(err.fields && { fields: err.fields }) });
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
    return reply.code(500).send({ code: 'INTERNAL', message: 'Something went wrong' });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ code: 'NOT_FOUND', message: 'Not found' }));

  registerGuard(app, deps.db, deps.tokens);
  route(app, 'GET', '/health', { auth: 'public' }, async () => ({ ok: true }));
  authRoutes(app, deps);
  staffRoutes(app, deps);
  businessRoutes(app, deps);
  onboardingRoutes(app, deps);
  reportRoutes(app, deps);
  auditRoutes(app);
  meRoutes(app, deps);
  costingRoutes(app, deps);
  analysisRoutes(app, deps);

  return { app, deps };
}
