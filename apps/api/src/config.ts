import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  // postgres://... in staging/production; pglite:memory or pglite:./.pgdata for local work.
  DATABASE_URL: z.string().default('pglite:./.pgdata'),
  JWT_SECRET: z.string().min(32).default('dev-only-secret-change-me-dev-only-secret'),
  // Separate secret for signed file URLs.
  URL_SIGNING_SECRET: z.string().min(32).default('dev-only-url-signing-secret-change-me-0000'),
  // The client portal's address: onboarding links and client set-password links point here.
  APP_BASE_URL: z.string().url().default('http://localhost:3000'),
  // The staff console's address. Unset: the same as APP_BASE_URL, with staff signing in at /staff/login.
  // Set to another host (for example https://staff.example.com) to serve staff only there and clients
  // only on APP_BASE_URL. Point both hosts at this one service.
  STAFF_BASE_URL: z.string().url().optional(),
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
  TOTP_ISSUER: z.string().default('Ellen Great'),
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
  // The sender, for example: Ellen Great <no-reply@example.com>
  MAIL_FROM: z.string().optional(),
  // How many proxies sit in front of the API (1 on Render), or their addresses separated by commas.
  // Unset or "false": none, so the caller's address is the connection's own and X-Forwarded-For is ignored.
  // A wrong value lets a caller choose the address the sign-in limit and the audit log see.
  TRUST_PROXY: z.string().optional(),
  // Key that encrypts authenticator secrets before they are stored. Falls back to one derived from JWT_SECRET.
  // Changing either without re-encrypting makes every member of staff enrol their authenticator again.
  TOTP_ENC_KEY: z.string().min(32).optional(),
  // Spec 1.4 (8): devices a client account may be signed in on at once. A sign-in past the limit
  // ends the oldest session. 0 turns the limit off.
  CLIENT_MAX_SESSIONS: z.coerce.number().int().min(0).max(50).default(3),
  // Development task B. The secret key of the Paystack account the website already uses (sk_test_... or
  // sk_live_...). Unset: payment links cannot be issued and payment notifications are refused.
  PAYSTACK_SECRET_KEY: z.string().regex(/^sk_(test|live)_\w+$/, 'Use the Paystack secret key: it starts with sk_test_ or sk_live_').optional(),
  // Shared with the website (its FC_INTAKE_SECRET): signs every food costing request it sends here.
  // Unset: requests from the website are refused.
  INTAKE_SECRET: z.string().min(32).optional(),
  // Shown on error screens and in emails: who a user should contact for help.
  SUPPORT_CONTACT: z.string().max(200).optional(),
});

export type Config = Omit<z.infer<typeof schema>, 'MAIL_DRIVER' | 'TRUST_PROXY'> & {
  MAIL_DRIVER: 'log' | 'smtp' | 'off';
  TRUST_PROXY: false | number | string[];
};

function trustProxy(v: string | undefined): false | number | string[] {
  if (v === undefined || v === 'false' || v === '0') return false;
  if (/^\d+$/.test(v)) return Number(v);
  const list = v.split(',').map((s) => s.trim()).filter(Boolean);
  if (v === 'true' || list.some((a) => !/^[0-9a-fA-F.:]+(\/\d{1,3})?$/.test(a))) {
    throw new Error('TRUST_PROXY must be a number of proxy hops or a comma-separated list of proxy addresses');
  }
  return list;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // Hosting dashboards save an unset variable as an empty string.
  const parsed = schema.parse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '')));
  if (parsed.NODE_ENV === 'production' && (!parsed.MAIL_DRIVER || parsed.MAIL_DRIVER === 'log')) {
    throw new Error('MAIL_DRIVER must be set in production: "smtp" to send email, or "off" to copy links from the screen');
  }
  const cfg: Config = { ...parsed, MAIL_DRIVER: parsed.MAIL_DRIVER ?? 'log', TRUST_PROXY: trustProxy(parsed.TRUST_PROXY) };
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
    // Separate addresses carry sign-in cookies on two hosts; both must be secure.
    if (cfg.STAFF_BASE_URL && !(cfg.STAFF_BASE_URL.startsWith('https://') && cfg.APP_BASE_URL.startsWith('https://'))) {
      throw new Error('STAFF_BASE_URL and APP_BASE_URL must both be https:// addresses in production');
    }
  }
  return cfg;
}
