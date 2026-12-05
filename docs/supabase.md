# Running the backend on Supabase

Supabase supplies two things to this system: the PostgreSQL database and a private file bucket. It does not run the API. The API ([apps/api](../apps/api)) is a Node server and needs a Node host (Render, Railway, Fly.io, a VPS). The web build ([apps/web](../apps/web)) is static files served from the same origin as the API, with `/v1` routed to the API.

| Part | Where it runs |
|---|---|
| Database, row level security, triggers | Supabase Postgres |
| Uploaded documents and data exports | Supabase Storage, one private bucket |
| API (`/v1`), sign-in, two-step codes, sessions | Your Node host |
| Web app | Static hosting on the same origin as the API |

Supabase Auth and the Supabase Data API are not used. Sign-in is the system's own (passwords, TOTP, rotating refresh tokens), and the browser never talks to Supabase directly, so the project's publishable (anon) key is never needed.

## What was changed to make this work

- **Migration [007_hosted_postgres.sql](../db/migrations/007_hosted_postgres.sql)** removes every grant Supabase gives its `anon`, `authenticated` and `service_role` roles on this system's tables, and stops later tables from getting them. Without it, the tables are reachable through the project's public Data API, protected only by row level security. It also lets the database owner switch to `egf_app`, which a hosted (non-superuser) owner cannot do by default.
- **TLS:** set `DATABASE_CA_CERT` and the API encrypts the connection and verifies the server against that certificate ([pg.ts](../apps/api/src/db/pg.ts)).
- **Storage driver:** `STORAGE_DRIVER=supabase` keeps files in a private bucket ([storage.ts](../apps/api/src/lib/storage.ts)). Download links are still the API's own signed links, valid for 10 minutes, so the bucket stays private and the secret key stays on the server.
- **Setup check:** `npm run supabase:setup -w @egf/api` verifies the database and creates the bucket.

The storage driver is covered by tests against a stand-in for the Storage API. It has not yet been run against a live Supabase project; the setup check below is the first real test, and it writes, reads and deletes a file to prove the driver works.

## Set it up

### 1. Create the project

Create a project in the Supabase dashboard, in the region closest to your users. Save the database password in a password manager. Then, in the dashboard:

- **Connect** (top bar): copy the **Session pooler** and **Transaction pooler** connection strings.
- **Database settings → SSL configuration:** download the CA certificate.
- **API keys:** create or copy a **secret key** (`sb_secret_...`; the legacy `service_role` key also works). Treat it like the database password.
- **API settings → Data API:** switch it off if the setting is offered. Migration 007 already locks the tables, so this is a second lock.

### 2. Run the migrations as the owner

Use the **session pooler** string (port 5432). Migrations run several statements at a time and must not go through the transaction pooler.

```bash
export DATABASE_URL='postgresql://postgres.<project-ref>:<db-password>@<pooler-host>:5432/postgres'
export DATABASE_CA_CERT_FILE=./prod-ca-2021.crt   # or DATABASE_CA_CERT with the file's contents
npm run migrate
```

A second run should print `database is up to date`.

### 3. Create the login role the API uses

In the dashboard's SQL editor, with a long random password:

```sql
CREATE ROLE egf_api LOGIN PASSWORD '<api-password>' IN ROLE egf_app;
```

The API connects as `egf_api`, which owns nothing and reaches the tables only as `egf_app`. That is what keeps row level security in force on every request. Do not run the API as `postgres`.

### 4. Create the SuperAdmin

Still connected as the owner (the application role is blocked from creating a SuperAdmin):

```bash
SUPERADMIN_EMAIL='<email>' SUPERADMIN_PASSWORD='<long password>' npm run seed:superadmin -w @egf/api
```

### 5. Set the API's environment on the Node host

Use the **transaction pooler** string (port 6543) with the `egf_api` role. Through the pooler the user name carries the project reference.

```bash
NODE_ENV=production
DATABASE_URL=postgresql://egf_api.<project-ref>:<api-password>@<pooler-host>:6543/postgres
DATABASE_CA_CERT=<contents of the CA certificate>
DATABASE_POOL_MAX=10
JWT_SECRET=<32+ random characters>
URL_SIGNING_SECRET=<32+ different random characters>
APP_BASE_URL=https://<your-domain>
API_BASE_URL=https://<your-domain>
STORAGE_DRIVER=supabase
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SECRET_KEY=<secret key>
SUPABASE_STORAGE_BUCKET=egf-private
```

If the host only accepts single-line values, write the certificate on one line with `\n` between its lines. Generate each secret with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

Every request is one transaction that sets its role and tenant with `SET LOCAL`, so the transaction pooler is safe to use.

### 6. Check it

With the same environment as step 5:

```bash
npm run supabase:setup -w @egf/api
```

It should report that requests run as `egf_app`, that the Data API roles hold no grants, that the private bucket exists, and that a file could be written, read and deleted. Then start the API (`npm run start -w @egf/api`) and open `/health`.

## Deploying a change later

Run `npm run migrate` as the owner (step 2) before starting the new API version. In production the API never migrates by itself.

## Still to decide or build

- **Email.** No provider is wired in. Until one is, onboarding links, password resets and report notices are only written to the API log and nobody receives them. Supabase's own email service is tied to Supabase Auth and cannot send these.
- **Background jobs.** Data exports are prepared in the API process. A restart during an export loses that export; the client can request it again.
- **Backups.** Supabase's automatic backups and point-in-time recovery depend on the plan. Confirm what the chosen plan includes, then follow [recovery-and-backup.md](recovery-and-backup.md) for the restore test. Bucket files are not part of a database backup.
- **Free plan.** Free projects are paused after a period without activity. Use a paid plan for client work.
