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
  // The built web app (apps/web/dist) to serve from this origin. Unset in development, where Vite serves it.
  WEB_DIST: z.string().optional(),
  API_BASE_URL: z.string().default('http://localhost:4000'),
  // TLS for a hosted database: the provider's CA certificate as PEM text, on one line with \n between the lines if the host needs that.
  DATABASE_CA_CERT: z.string().optional(),
  // Or the path to that certificate file, such as the one downloaded from the Supabase dashboard.
  DATABASE_CA_CERT_FILE: z.string().optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).default(10),
  // Where uploaded documents and exports are kept: the local disk, or a private Supabase Storage bucket.
  STORAGE_DRIVER: z.enum(['local', 'supabase']).default('local'),
  STORAGE_DIR: z.string().default('./storage'),
  SUPABASE_URL: z.string().url().optional(),
  // Server-side secret key (sb_secret_... or the legacy service_role key). Never sent to the browser.
  SUPABASE_SECRET_KEY: z.string().min(20).optional(),
  SUPABASE_STORAGE_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/).default('egf-private'),
  TOTP_ISSUER: z.string().default('Ellen Great Food Costing'),
  // Dates such as licence start and expiry are judged in this zone (spec 1.17).
  APP_TIMEZONE: z.string().default('Africa/Lagos'),
  // Requests per minute per IP on sign-in, password and onboarding-link routes.
  RATE_LIMIT_AUTH_PER_MINUTE: z.coerce.number().int().min(1).default(20),
  RATE_LIMIT_ONBOARDING_PER_MINUTE: z.coerce.number().int().min(1).default(120),
  // Email. "smtp" sends through any provider; "off" sends nothing and staff copy each link from the screen;
  // "log" (development only) writes the subject line to the log. Production must choose smtp or off.
  MAIL_DRIVER: z.enum(['log', 'smtp', 'off']).optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  // The sender, for example: Ellen Great Consulting <no-reply@example.com>
  MAIL_FROM: z.string().optional(),
  // Shown on error screens and in emails: who a user should contact for help.
  SUPPORT_CONTACT: z.string().max(200).optional(),
});

export type Config = Omit<z.infer<typeof schema>, 'MAIL_DRIVER'> & { MAIL_DRIVER: 'log' | 'smtp' | 'off' };

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // Hosting dashboards save an unset variable as an empty string.
  const parsed = schema.parse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  if (parsed.NODE_ENV === 'production' && (!parsed.MAIL_DRIVER || parsed.MAIL_DRIVER === 'log')) {
    throw new Error('MAIL_DRIVER must be set in production: "smtp" to send email, or "off" to copy links from the screen');
  }
  const cfg: Config = { ...parsed, MAIL_DRIVER: parsed.MAIL_DRIVER ?? 'log' };
  if (cfg.MAIL_DRIVER === 'smtp' && !(cfg.SMTP_HOST && cfg.MAIL_FROM)) {
    throw new Error('MAIL_DRIVER=smtp needs SMTP_HOST and MAIL_FROM');
  }
  if (cfg.STORAGE_DRIVER === 'supabase' && !(cfg.SUPABASE_URL && cfg.SUPABASE_SECRET_KEY)) {
    throw new Error('STORAGE_DRIVER=supabase needs SUPABASE_URL and SUPABASE_SECRET_KEY');
  }
  if (cfg.NODE_ENV === 'production') {
    if (cfg.JWT_SECRET.startsWith('dev-only') || cfg.URL_SIGNING_SECRET.startsWith('dev-only')) {
      throw new Error('JWT_SECRET and URL_SIGNING_SECRET must be set in production');
    }
    if (cfg.DATABASE_URL.startsWith('pglite:')) throw new Error('PGlite is not allowed in production');
  }
  return cfg;
}
