import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  // postgres://... in staging/production; pglite:memory or pglite:./.pgdata for local work.
  DATABASE_URL: z.string().default('pglite:./.pgdata'),
  JWT_SECRET: z.string().min(32).default('dev-only-secret-change-me-dev-only-secret'),
  // Separate secret for signed file URLs.
  URL_SIGNING_SECRET: z.string().min(32).default('dev-only-url-signing-secret-change-me-0000'),
  APP_BASE_URL: z.string().default('http://localhost:3000'),
  API_BASE_URL: z.string().default('http://localhost:4000'),
  STORAGE_DIR: z.string().default('./storage'),
  TOTP_ISSUER: z.string().default('Ellen Great Food Costing'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const cfg = schema.parse(env);
  if (cfg.NODE_ENV === 'production') {
    if (cfg.JWT_SECRET.startsWith('dev-only') || cfg.URL_SIGNING_SECRET.startsWith('dev-only')) {
      throw new Error('JWT_SECRET and URL_SIGNING_SECRET must be set in production');
    }
    if (cfg.DATABASE_URL.startsWith('pglite:')) throw new Error('PGlite is not allowed in production');
  }
  return cfg;
}
