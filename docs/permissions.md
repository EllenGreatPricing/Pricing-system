# Permissions

Who can do what, as enforced by the API (specification 1.3 to 1.5, 1.21). The web app hides what a person cannot use, but the API is the authority: every rule below is checked on the server, and tenant scope is checked again in the database.

"Assigned" means a business assigned to that consultant, or one an Admin has been authorised for. Items marked * need a permission flag that only the SuperAdmin can grant.

| Capability | SuperAdmin | Admin | Consultant | Client |
|---|---|---|---|---|
| Manage staff accounts, roles and permission flags | Yes | No | No | No |
| Reactivate staff, reset a member's two-step sign-in | Yes | No | No | No |
| Create and edit client and business records | Yes | Yes | No | No |
| Assign a consultant to a business | Yes | Yes* | No | No |
| Authorise or withdraw an Admin for a business | Yes | No | No | No |
| View a business | All | Assigned | Assigned | Own only |
| Send onboarding links, review and validate submissions, carry answers into the workspace | Yes | Assigned | Assigned | No |
| Fill in onboarding, upload documents | No | No | No | Own, before activation |
| Upload documents for a business; share one with the client or hide it again | Yes | Assigned | Assigned | No |
| See and download documents | All | Assigned | Assigned | Own uploads, and staff uploads only once shared |
| Edit costing, overhead, pricing, competitors | Yes | Assigned | Assigned | See below |
| Approve a recipe costing | Yes | Assigned | Assigned | No |
| Prepare and revise reports | Yes | Assigned | Assigned | No |
| Approve, reject and release reports | Yes | Yes* | Yes* | No |
| Activate, suspend, reactivate a workspace; enable or disable the client sign-in | Yes | Yes* | No | No |
| Set or renew a licence | Yes | No | No | No |
| Archive, restore, permanently delete | Yes | No | No | No |
| View the audit log | All | Assigned businesses and own actions | Own actions | No |
| Export business data | Yes | Assigned | Assigned | Own, without internal notes |
| Change calculation formulas | No (code change only) | No | No | No |

The three flags are: approve reports, assign consultants, manage workspaces. A consultant can hold only the first.

## What a client can change

Only while the workspace is active and the licence is in date.

| Area | Client can |
|---|---|
| Ingredients | Add an ingredient. On an existing one: price, price date, supplier, number of packs, quantity per pack. |
| Recipes | Edit a recipe's details, ingredient lines and direct costs. Cannot create or approve one. |
| Pricing | Current selling price and proposed price. Not the target margin, rounding, or which price is assessed. |
| Sales | Add monthly sales lines and import a file. Corrections and removal are done by staff. |
| Reports | Read released reports, including earlier released versions. |
| Data | Export their own data at any time, including while suspended. |

Overhead, competitor prices, analyses and the audit log are staff only. Clients see analyses through released reports.

Two points here are narrower than the list in specification 1.5 (ingredient name, units and yield; expenses; target margin) and are waiting on a decision from Ellen Great Consulting.

## Rules that code alone cannot break

Enforced by database triggers and grants on the application role, as well as by the API:

- No SuperAdmin can be created or promoted through the application, and a SuperAdmin's role, status and email cannot be changed or the account deleted. More than one may exist (migration 020); each is added or removed by the database owner (docs/recovery-and-backup.md, 1.4).
- Rows in `audit_log` and `versions` cannot be updated or deleted.
- The application role has no DELETE on business records. The exceptions are recipe line items (replaced when a recipe is edited), an Admin's authorisation for a business, and recovery codes.
- A client reads only released reports (a restrictive row-level policy on `reports`).

## Sessions

- Staff sign in with a password and a code from an authenticator app. Two-step sign-in is required for every staff account.
- Five failed attempts lock an account for 15 minutes. The count is cleared only after the second step passes.
- A session ends after 60 minutes without activity for staff and 12 hours for clients, and in any case after 30 days.
- Sign-in, password and onboarding-link routes are rate limited per address.
- Deactivating a staff account or disabling a client sign-in takes effect on the next request and ends open sessions.
