# Ellen Great Food Costing & Menu Pricing System

Backend implementation of the PrimeHive developer blueprint (30 Nov 2026).

```
packages/engine   Pure calculation engine (decimal.js, no I/O, never throws). ENGINE_VERSION is stored on every snapshot.
apps/api          Fastify REST API under /v1, plain SQL over pg, request-scoped RLS context.
apps/web          React SPA: staff console (/staff), client portal (/portal), onboarding (/onboarding).
db/migrations     PostgreSQL 16 schema, RLS policies, protection triggers, grants.
```

## Run it

Requires Node 22+. No Postgres install is needed locally: `DATABASE_URL=pglite:./.pgdata` uses embedded Postgres (same SQL, RLS and triggers).

```bash
npm install
cp .env.example .env
SUPERADMIN_EMAIL=you@example.com SUPERADMIN_PASSWORD='a-long-password-1' npm run seed:superadmin -w @egf/api
npm run dev            # http://localhost:4000/health
npm test               # engine + API suites
npm run typecheck
```

Staff log in with email and password, then a TOTP code. The first login returns an enrolment secret.

### Click through it with demo data

```bash
cd apps/api
DATABASE_URL=pglite:./.pgdata-demo STORAGE_DIR=./storage-demo npm run seed:demo   # prints logins and the 2FA key
DATABASE_URL=pglite:./.pgdata-demo STORAGE_DIR=./storage-demo API_BASE_URL=http://localhost:3000 npm run dev
# second terminal
npm run dev -w @egf/web    # http://localhost:3000 (proxies /v1 to the API)
```

The demo business, Mama Put Kitchen, has been through onboarding. It has 9 ingredients, 3 priced recipes (two of them sold below cost), three months of overhead, November sales, competitor prices and one released report. Add the printed 2FA key to an authenticator app to sign in as staff.

> **Windows:** npm's `.cmd` shims break when the path contains `&` (as in `Media & Events`). Call the tools through node instead, for example `node ../../node_modules/vitest/vitest.mjs run` inside a package.

## Decisions taken on the blueprint's four risks

1. **RLS with Prisma:** Prisma isn't used. The API uses plain SQL through `pg`. Every request runs in `withContext()` ([apps/api/src/db/context.ts](apps/api/src/db/context.ts)), which does three things in one transaction:
   - `SET LOCAL ROLE egf_app`
   - sets `app.role`, `app.actor_id` and `app.business_id` locally to the transaction
   - runs the handler

   This works behind a pooler in transaction mode. A test fails the build if anything outside `src/db` touches the driver or opens raw transactions ([rls-coverage.test.ts](apps/api/test/rls-coverage.test.ts)).
2. **Schedule:** the Phase 1 scope matches the blueprint. SMS, notification preferences and extra export formats were left out.
3. **Recalculation:** runs synchronously in the request's transaction for the affected chain ([recalculate.ts](apps/api/src/services/recalculate.ts)). The queue handles only exports (and later bulk work).
4. **Running cost:** not addressed in code. Confirm the estimate against the chosen host's price list.

### Corrections to the blueprint

- **RLS policy:** the blueprint's `current_setting('app.business_id', true)::uuid` fails on a pooled connection. Once a transaction ends, the setting reads `''`, not NULL, and `''::uuid` raises an error. Policies use `NULLIF(..., '')` through the `app.current_business_id()` helper.
- **Archive and restore:** the endpoint table allows "Admin if permitted", but the permission matrix says SuperAdmin only. The stricter matrix applies.
- **Consultant approval:** "No*" in the matrix is read as: a consultant can approve and release reports only if the SuperAdmin grants the report-approval flag.
- **Client export:** `POST /v1/me/export` queues the job, rather than the blueprint's `GET`, so no GET request has side effects. Status and link come from `GET /v1/me/exports/:id`.
- **Entity routes:** `PATCH /:id` routes are mounted as entity routes (`/v1/ingredients/:id`, `/v1/recipes/:id`, ...). The guard resolves the business from the entity, so these still never take a business ID from a client.

## Security model (what the tests prove)

- **Tenant isolation in the database:** every table with `business_id`, plus `businesses`, has `ENABLE` and `FORCE ROW LEVEL SECURITY` and a policy. A CI test checks every such table and fails if any is missing.
- **Client report visibility:** a restrictive policy means a client only ever sees `released` reports.
- **Assignment check in the guard:** each route declares its access rule, and a route without one is refused.
  - For staff routes, the guard resolves the business and checks assignment.
  - A business outside the caller's scope returns **404**, so another tenant's IDs are never confirmed.
  - Every denial is written to the audit log.
  - For clients, the business always comes from the token.
- **Triggers that block the application role:**
  - creating a second SuperAdmin
  - changing the SuperAdmin's role, status or email, or deleting the account
  - updating or deleting `versions` and `audit_log`
- **No DELETE grant:** the application role has no DELETE except on recipe lines and cost items, so records are soft-deleted. Permanent delete goes through the SuperAdmin-only `app.purge_business()`.
- **Files are private:** downloads use HMAC-signed links valid for 10 minutes ([storage.ts](apps/api/src/lib/storage.ts)).
- **Lockout:** after 5 failed logins an account is locked for 15 minutes.
- **Refresh tokens:** rotating and opaque. Reusing a rotated token revokes all of that account's sessions.

Test suites:
- [security.test.ts](apps/api/test/security.test.ts): the M3 cross-client demonstration through URLs, API calls and file links.
- [db-protections.test.ts](apps/api/test/db-protections.test.ts): the same rules checked directly in SQL.
- [workflow.test.ts](apps/api/test/workflow.test.ts): the M4 and M5 worked examples through the API.

## Status against the build plan

| Area | State |
|---|---|
| Engine: all 17 functions, blueprint examples as fixtures | Done. 54 tests |
| Schema for all three phases, RLS, triggers, grants | Done |
| Phase 1 API: auth with 2FA, staff, businesses, assignment, onboarding, uploads, review, workspace and licence lifecycle, reports workflow, audit, exports | Done |
| Phase 2 API: ingredients (CSV import, duplicates, price history), recipes (scale, approve, versions), overhead rate, pricing, competitors, recalculation | Done |
| Phase 3 API: sales (CSV import, matching, review), contribution, break-even, menu engineering, dashboard | Done |
| Web front end: staff console, client portal, onboarding forms | Done. Not yet reviewed against the M1 wireframes. No automated UI tests yet |
| PDF report export, Excel import | Not started. CSV import works |
| Production mailer, S3-compatible storage, durable job queue | Interfaces are in place. Only the dev implementations exist (`OutboxMailer`, `LocalStorage`, in-process `JobQueue`) |
| Backup schedule, restore runbook, hosting | Not started |

### Needs the specification document

Search for `TODO(spec)`:
- the twelve engagement statuses (spec 1.8), in [002_phase1.sql](db/migrations/002_phase1.sql) and [businesses.ts](apps/api/src/routes/businesses.ts)
- the onboarding sections and fields, in [onboarding.ts](apps/api/src/routes/onboarding.ts)
- the engine fixtures the blueprint calls only "spec example", which currently use placeholder numbers, in `packages/engine/test`

## Front end notes

- **Stack:** Vite, React 19, React Router 7 and TanStack Query, with one token-driven stylesheet ([styles.css](apps/web/src/styles.css)).
- **Fonts:** Schibsted Grotesk for headings and IBM Plex Sans for body text and figures.
- **Palette:** scent-leaf green for actions, egusi amber for overhead, slate for direct cost, red for loss.
- **Price build-up bar** ([PriceBar.tsx](apps/web/src/components/PriceBar.tsx)): shows every price split into direct cost, overhead and profit. A loss is drawn as a hatched segment beyond the price.
- **Money** is formatted from the API's decimal strings, never through floats ([format.ts](apps/web/src/lib/format.ts)).
- **Shared costing screens:** the same screens serve staff and clients through a `Scope` ([scope.ts](apps/web/src/lib/scope.ts)). Clients only see the fields they may edit, and the API enforces this anyway.
- **Sessions:** the access token is kept in memory and the refresh token in sessionStorage. **TODO(security):** move the refresh token to an httpOnly SameSite cookie set by the API.
- **Hosting:** in production, serve the web build and the API from one origin, with `/v1` going to the API.
- **Known gaps:**
  - The JS bundle is about 500 kB with no code-splitting.
  - Clients have no list of their own documents after activation.
  - There are no UI tests; the API suites cover the rules.
