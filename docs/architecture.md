# Architecture and database

For engineers and for Ellen Great Consulting's records (specification 1.21). It describes the system as built; the README covers how to run it.

## Parts

| Part | Path | What it does |
|---|---|---|
| Calculation engine | `packages/engine` | Pure functions over `decimal.js`. No database, no network, never throws on business input. Every formula names the specification section it implements. `ENGINE_VERSION` is stored on every approved snapshot. |
| API | `apps/api` | Fastify, REST under `/v1`, plain SQL through `pg`. Every route declares who may call it; a route without a declaration is refused. |
| Web app | `apps/web` | React single-page app with three areas: staff console (`/staff`), client portal (`/portal`), onboarding (`/onboarding`). It displays what the API calculated and never does money arithmetic. |
| Database | `db/migrations` | PostgreSQL 16. Row-level security on every tenant table. Migrations run in file order, once each. |

In production the web build and the API are served from one origin, with `/v1` routed to the API.

Three routes are reached with no session at all, each protected in its own way: `/v1/intake/food-costing-requests` (the website, by a signature made with a shared secret), `/v1/hooks/paystack` (Paystack, by its own signature) and `/v1/pay/:token` (the client, by an unguessable link). They, and the timer that re-checks payments, work on tables that belong to no tenant yet (`service_requests`, `request_payments`, `paystack_events`), which only staff roles can read. See [requests-and-payments.md](requests-and-payments.md).

## How a request is kept inside one tenant

1. The guard (`apps/api/src/guard.ts`) reads the token, loads the account, and checks the route's access rule: account type, staff role, permission flag, and for clients the workspace and licence state.
2. For staff it resolves which business the request is about and checks that the staff member is assigned to it. A business outside their scope answers 404, so another tenant's identifiers are never confirmed. Every refusal is written to the audit log.
3. For clients the business always comes from the token, never from the URL.
4. The handler runs inside `withContext()` (`apps/api/src/db/context.ts`): one transaction that switches to the non-owner role `egf_app` and sets `app.role`, `app.actor_id` and `app.business_id` for that transaction only.
5. Row-level security policies compare each row's `business_id` with `app.business_id`. A bug in a query therefore returns no rows from another tenant rather than the wrong rows.

A test fails the build if any table with a `business_id` column lacks a forced policy, or if code outside `src/db` touches the database driver.

## Data model

Money is `numeric(18,4)`, rates and percentages `numeric(9,6)` or `numeric(9,4)`, quantities `numeric(18,6)`. Rates are stored as fractions (0.2 is 20%). Timestamps are `timestamptz` in UTC; dates that people judge by the calendar (licence start and end) are compared in `APP_TIMEZONE` (default `Africa/Lagos`).

Business tables carry `business_id`, `created_at`, `updated_at`, `created_by` and `row_version`. A save sends the `row_version` it read; if someone else saved first the API answers 409 and the web app reloads the record.

### Identity and tenancy

| Table | Purpose |
|---|---|
| `staff_accounts` | Staff with role (`super_admin`, `admin`, and `consultant`, shown to people as Operator) and four permission flags. One active SuperAdmin, enforced by a unique index and a trigger. |
| `staff_recovery_codes` | Hashed one-time codes for signing in without the authenticator. |
| `businesses` | The tenant. Holds the engagement status (the twelve of specification 1.8), workspace status and licence status as three separate states. |
| `business_access` | Which Admins follow a business and receive its notifications (every Admin can open every business since migration 021). Consultants are assigned through `businesses.assigned_consultant_id`. |
| `client_accounts` | One sign-in per business (unique `business_id`). |
| `licences` | Start, end, status and a history of every change. |
| `refresh_tokens`, `password_reset_tokens` | Hashed tokens only. |

### Onboarding, documents, records of change

| Table | Purpose |
|---|---|
| `onboarding_links` | Hashed link tokens with expiry. |
| `submissions` | One row per onboarding section: answers as JSON, review status, and `imported_at` once carried into the workspace. |
| `documents` | Uploaded files (metadata; the file is in private storage). Soft delete only. |
| `audit_log` | Append-only. Who did what to which record, with before and after values. |
| `versions` | Immutable snapshots of approved recipes and reports, with the engine version. |
| `reports` | Draft, review, approved, released or rejected. A revision is a new row in the same `series_id`. |
| `notifications`, `export_jobs` | Outgoing mail log and data-export jobs. |

### Costing and analysis

| Table | Purpose |
|---|---|
| `ingredients`, `ingredient_prices` | Purchase details, costing method, yield, calculated unit costs, and price history. |
| `recipes`, `recipe_lines`, `direct_cost_items` | Recipe, its ingredient lines, and packaging, labour and other direct costs. |
| `expenses`, `revenue_periods`, `overhead_rates` | Operating expenses (with frequency and monthly equivalent), monthly revenue, and calculated overhead recovery rates with their source figures. |
| `pricing` | Target margin, the three prices, and the calculated breakdown and percentages. |
| `competitors` | Competitor price records per recipe. |
| `sales_summaries` | Units sold and revenue per product per month. A corrected or replaced line is voided, not erased. |
| `menu_observations` | The consultant's note per product and month. |

## Calculation flow

A write to an input recalculates everything downstream inside the same transaction, in this order: ingredient, recipe lines, recipe cost, direct cost, pricing, profitability (`apps/api/src/services/recalculate.ts`). The response lists what was recalculated so the screen can mark it. A figure that cannot be calculated is cleared and its reason stored; it never holds a stale or guessed number.

Phase 3 analyses (`apps/api/src/services/analysis.ts`) are computed on request from recorded sales and current costing. When a report is submitted for review its analysis is frozen into the report, so later changes do not alter it.

## What is preserved

- Approving a recipe costing or a report writes a row to `versions` that the application role cannot update or delete.
- An approved recipe whose inputs change is flagged "changed since approval" and can be approved again as the next version.
- A released report never changes. A revision is a new version beside it, and clients keep access to both.
- Suspending or expiring access changes what a client may do; it deletes nothing.
- Permanent deletion is a separate SuperAdmin action on an archived business. It removes the rows and the stored files, and leaves the audit record that it happened.

## Not yet in place

These are deployment items, tracked in the README: a production mail provider, object storage on a managed service, the hosting environment, and scheduled backups (the procedure is in `recovery-and-backup.md`).
