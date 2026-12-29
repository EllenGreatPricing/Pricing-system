# Ellen Great Food Costing & Menu Pricing System

Implementation of the PrimeHive developer blueprint (30 Nov 2026) against Ellen Great Consulting's Master Software Development Specification v1.0 (26 Nov 2026).

Further reading: [architecture and database](docs/architecture.md), [permissions](docs/permissions.md), [recovery and backup](docs/recovery-and-backup.md), [running the backend on Supabase](docs/supabase.md), [hosting on Render](docs/render.md).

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

Staff sign in at `/staff/login` with email and password, then a TOTP code; the first sign-in returns an enrolment secret. Business owners sign in at `/login`. The two never share a page, and with `STAFF_BASE_URL` set they are on separate addresses ([render.md](docs/render.md#separate-addresses-for-staff-and-clients)).

### Click through it with demo data

```bash
cd apps/api
DATABASE_URL=pglite:./.pgdata-demo STORAGE_DIR=./storage-demo npm run seed:demo   # prints logins and the 2FA key
DATABASE_URL=pglite:./.pgdata-demo STORAGE_DIR=./storage-demo API_BASE_URL=http://localhost:3000 npm run dev
# second terminal
npm run dev -w @egf/web    # http://localhost:3000 (proxies /v1 to the API)
```

The seed also prints an onboarding link for a second business, Sweet Crumbs Bakery, which has sent everything up to its recipes and has the phase 3 sections to do next (Operating expenses has a draft; Product sales information and Projected business figures are untouched): open it to see the client's side. The demo business, Mama Put Kitchen, has been through onboarding. It has 9 ingredients, 3 priced recipes (two of them sold below cost), three months of overhead, November sales, competitor prices and one released report. Add the printed 2FA key to an authenticator app to sign in as staff.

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
- **Lockout:** after 5 failed logins an account is locked for 15 minutes. The count clears only when the second factor passes, so wrong codes cannot be retried by repeating the password step.
- **Rate limits:** sign-in, password and onboarding-link routes are limited per address (`RATE_LIMIT_AUTH_PER_MINUTE`, `RATE_LIMIT_ONBOARDING_PER_MINUTE`).
- **Refresh tokens:** rotating and opaque. Reusing a rotated token revokes all of that account's sessions, and the revocation commits even though the request fails.
- **Idle sessions:** a session ends after 60 minutes without activity for staff, 12 hours for clients, and after 30 days regardless.
- **Recovery:** the SuperAdmin holds ten one-time recovery codes; the procedure is in [recovery-and-backup.md](docs/recovery-and-backup.md).
- **Exports:** a client can fetch only exports prepared for clients. Staff exports, which include internal notes, are refused to them.
- **Permanent delete** removes the tenant's stored files as well as its rows.

Test suites:
- [security.test.ts](apps/api/test/security.test.ts): the M3 cross-client demonstration through URLs, API calls and file links.
- [db-protections.test.ts](apps/api/test/db-protections.test.ts): the same rules checked directly in SQL.
- [workflow.test.ts](apps/api/test/workflow.test.ts): the M4 and M5 worked examples through the API.
- [audit-fixes.test.ts](apps/api/test/audit-fixes.test.ts): a regression test for each defect found in the December 2026 audit, and for the behaviour added to meet the specification.
- [audit-2.test.ts](apps/api/test/audit-2.test.ts): the second audit (21 Dec 2026): the schema check behind `/health`, failed actions in the activity log, yield from a usable quantity, and expenses paid every month.
- [spec-examples.test.ts](packages/engine/test/spec-examples.test.ts): every worked example in the specification, with its own numbers.

## Status against the build plan

| Area | State |
|---|---|
| Engine: the blueprint's 17 functions plus monthly equivalents, cost percentages, margin status, price comparison and sales performance | Done. 75 tests, including every worked example in the specification |
| Schema for all three phases, RLS, triggers, grants | Done |
| Phase 1 API: auth with 2FA and recovery codes, staff, businesses, assignment, onboarding and import into the workspace, uploads, review, workspace and licence lifecycle, report workflow with versions, audit, exports | Done |
| Phase 2 API: ingredients (three costing methods, yield and loss, import, duplicates, price history), recipes (scale, duplicate, approve, versions), packaging from purchases, expense frequencies, historical and projected overhead rate, pricing with cost percentages, competitor comparison, recalculation | Done |
| Phase 3 API: sales (import without double counting, corrections), sales performance, contribution, break-even for a product or the business with what-if inputs, menu engineering with observations, dashboard, Phase 3 reports | Done |
| Web front end: staff console, client portal, onboarding forms | Done, and loaded per area. Smoke-tested in a browser. No automated UI tests yet |
| Excel import (ingredients, sales) | Done in the browser for `.xlsx`; the first sheet is read |
| Report output | PDF made on the server from the frozen report ([report-pdf.ts](apps/api/src/services/report-pdf.ts), pdfmake on a worker thread, no headless browser), marked "not released" until it is; clients get the released version only. Also a CSV spreadsheet and browser print. Costing reports carry the spec 2.10.2 contents (ingredient register, overhead basis with its expenses, competitor records and price comparison); costing, pricing and profitability reports each show their own sections, a summary shows all |
| Hosted database and file storage | Ready for Supabase: hardening migration, verified TLS, a private-bucket storage driver and a setup check ([supabase.md](docs/supabase.md)). Tested locally; not yet run against a live project |
| Mailer | SMTP mailer chosen by `MAIL_DRIVER` (`smtp`, `outbox` or `off`); production refuses to start without a choice. Each email records whether it was delivered, and screens show the link to pass on by hand when it was not. Provider: Resend (SMTP), sending from no-reply@ellengreat.com with a help footer and the support contact as Reply-To; switched on once the domain is verified (docs/render.md, "Email") |
| Job queue | Durable, in Postgres: the `export_jobs` row is the queue entry, claimed under a 15-minute lease with `FOR UPDATE SKIP LOCKED` ([jobs.ts](apps/api/src/services/jobs.ts)). Survives restarts and deploys, is safe with several instances, and retries a failed export up to 3 times |
| Backup schedule, restore test, hosting | Procedure written ([recovery-and-backup.md](docs/recovery-and-backup.md)); not yet set up or run on a host |
| In-app notifications, licence expiry reminders | Done (fix list M9): staff notifications page; licence reminders 30, 14, 7 and 1 days before expiry and on the day, in-app to the team and by email to the client |
| End-to-end audit (21 Dec 2026) | [journey.test.ts](apps/api/test/journey.test.ts) takes one client through the whole specification in order, with its worked figures: registration, onboarding, correction, activation, costing, overhead, pricing, rounding, competitors, the client's own price change, sales, contribution, break-even, menu engineering, dashboard, report approval and release, revision, suspension, archive, export and the audit trail |
| Fix list of 11 Dec 2026 | Phases 0 to 6 done (see the commits on `fix-list`). Phase 7 waits on the decisions below |
| Development task B (23 Dec 2026): food costing requests from the website, Paystack payment, automatic business creation, Business ID, review status | Built and tested against a stand-in for Paystack ([requests-and-payments.md](docs/requests-and-payments.md), [task-b.test.ts](apps/api/test/task-b.test.ts)). Not yet run against the live Paystack account or the deployed website: that needs `PAYSTACK_SECRET_KEY` and `INTAKE_SECRET` set here, and `FC_SYSTEM_URL` and `FC_INTAKE_SECRET` on the website |
| Food costing and pricing engine, part 1: ingredient costing (27 Dec 2026) | Built and tested ([ingredient-costing.md](docs/ingredient-costing.md), [ingredient-costing.test.ts](apps/api/test/ingredient-costing.test.ts)). Needs migration 027 on the hosted database before it is deployed |
| Food costing and pricing engine, part 2: recipe and batch costing (27 Dec 2026) | Built and tested ([recipe-costing.md](docs/recipe-costing.md), [recipe-costing.test.ts](apps/api/test/recipe-costing.test.ts)). Needs migrations 027 and 028, in that order, on the hosted database before it is deployed |

### Waiting on Ellen Great Consulting

The fix list's eight questions hold up H3, H4, M1, F1, M10, L1 and H5, plus the mail provider for H1. Until they are answered the behaviour below is unchanged on purpose.


- **Onboarding fields.** All nine sections are now as specified: phase 1 (business profile, ingredients, ingredient yield, packaging) and phase 2 (recipe information, other direct production costs) on 24 Dec 2026, phase 3 (operating expenses, product sales information, projected business figures) on 25 Dec 2026. See [docs/onboarding.md](docs/onboarding.md), which also lists the readings made where the phase 3 specification left a choice (periods are months; how a recurring expense is counted; total monthly revenue is no longer asked for).
- **Client-editable fields.** Narrower than specification 1.5 in three places (ingredient name, units and yield; expenses; target margin). See [permissions.md](docs/permissions.md).
- **Access when suspended or expired.** A suspended or lapsed client can still read and export.
- **Hiding work in progress.** After activation a client sees draft recipes as well as approved ones.
- **Task B: choices made so the work could proceed.** Each is a setting or a small change if the answer is different. The fee is entered when a request is approved, with a usual fee offered from Settings. Fees can be charged in NGN, GHS, USD, ZAR or KES. A business created from a request gets NGN as its costing currency until reviewed. A business added by hand starts as Reviewed. A food costing requester is not added to the website's CRM or mailing list. Admins handle requests; Operators do not unless the Super Admin switches it on. A paid request whose email already belongs to a business is held for staff, not merged.
- **Business ID format.** To be agreed. Nothing is hard-coded: the Super Admin enters the format in Settings, and no ID is issued until then.
- **Devices per client account.** Spec 1.4 asks for restrictions against account sharing. A client account can be signed in on 3 devices at once (`CLIENT_MAX_SESSIONS`); a fourth sign-in ends the oldest session. Confirm the number.

## Front end notes

- **Stack:** Vite, React 19, React Router 7 and TanStack Query, with one token-driven stylesheet ([styles.css](apps/web/src/styles.css)).
- **Look ("Sage Glass", 5 Dec 2026):** a sage ground, a floating deep-sage navigation rail and a sage band at the top of every page holding the title, status, actions and headline figures; frosted off-white sheets below, with tables ruled like accounts. Details are in [DESIGN.md](DESIGN.md).
- **Screen sizes:** at 1024px and wider the navigation is a rail at the left. Below that it becomes a slim top bar and a floating bottom dock. On phones the ingredient, recipe and business lists turn each row into a labelled block, other tables scroll sideways, and dialogs open as bottom sheets. Touch screens get 44px controls.
- **Fonts:** Newsreader for titles and Hanken Grotesk for everything else (both self-hosted through Fontsource), with tabular figures for money.
- **Colour:** sage for chrome and off-white for sheets; tomato for primary actions; green for profit, gold for overhead, slate for direct cost and carmine for loss.
- **Price build-up bar** ([PriceBar.tsx](apps/web/src/components/PriceBar.tsx)): shows every price split into direct cost, overhead and profit. A loss is drawn as a hatched segment beyond the price. On the recipe page a price statement sits beneath it: price, less direct cost, less overhead, profit, each as a share of the price, with today's price in a second column when it differs.
- **Money** is formatted from the API's decimal strings, never through floats ([format.ts](apps/web/src/lib/format.ts)).
- **Shared costing screens:** the same screens serve staff and clients through a `Scope` ([scope.ts](apps/web/src/lib/scope.ts)). Clients only see the fields they may edit, and the API enforces this anyway.
- **Sessions:** the access token is kept in memory and the refresh token in an httpOnly, SameSite=Strict cookie set by the API; tabs take turns to rotate it. A dropped connection no longer signs anyone out.
- **Hosting:** in production the API serves the web build itself when `WEB_DIST` is set, so pages and `/v1` share one origin ([render.md](docs/render.md)).
- **Known gaps:**
  - There are no UI tests; the API suites cover the rules.
