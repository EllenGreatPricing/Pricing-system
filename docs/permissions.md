# Permissions

Who can do what, as enforced by the API (specification 1.3 to 1.5, 1.21). The web app hides what a person cannot use, but the API is the authority: every rule below is checked on the server, and tenant scope is checked again in the database.

The three internal roles are **Super Admin**, **Admin** and **Operator** (development task 01). The Operator role was called Consultant until December 2026; it is still stored as `consultant` in the database and in API responses, and only the name people see has changed.

"Assigned" means a business assigned to that Operator. An Admin can open every business (owner's decision, 22 December 2026). Items marked * need a permission flag that only the Super Admin can grant.

| Capability | Super Admin | Admin | Operator | Client |
|---|---|---|---|---|
| Create and edit Admin accounts, change roles, grant permission flags | Yes | No | No | No |
| Create, edit, deactivate and reactivate Operator accounts; send a set-password link; reset an Operator's two-step sign-in | Yes | Yes* | No | No |
| Create and edit client and business records | Yes | Yes | No | No |
| Assign an Operator to a business | Yes | Yes* | No | No |
| Choose which Admins follow a business (receive its notifications) | Yes | No | No | No |
| View a business | All | All | Assigned | Own only |
| Send onboarding links, review and validate submissions, carry answers into the workspace | Yes | Yes | Assigned | No |
| Fill in onboarding, upload documents | No | No | No | Own, before activation |
| Upload documents for a business; share one with the client or hide it again | Yes | Yes | Assigned | No |
| See and download documents | All | Yes | Assigned | Own uploads, and staff uploads only once shared |
| Edit costing, overhead, pricing, competitors | Yes | Yes | Assigned | See below |
| Approve a recipe costing | Yes | Yes | Assigned | No |
| Prepare and revise reports | Yes | Yes | Assigned | No |
| Approve, reject and release reports | Yes | Yes* | Yes* | No |
| Activate, suspend, reactivate a workspace; enable or disable the client sign-in | Yes | Yes* | No | No |
| Set or renew a licence | Yes | No | No | No |
| Archive, restore, permanently delete | Yes | No | No | No |
| View the audit log | All | Actions on any business, and own actions | Own actions | No |
| Export business data | Yes | Yes | Assigned | Own, without internal notes |
| Change calculation formulas | No (code change only) | No | No | No |

The four flags are: approve reports, assign operators, manage workspaces, manage operators. An Operator can hold only the first.

An Admin with "manage operators" sees Operator accounts only on the Team page. They cannot create an Admin, change anyone's role, grant a flag, or touch an Admin or Super Admin account; those accounts answer "not found" to them. Changing a person's role clears their flags and signs them out, so the new role applies at once.

## Who is told about account changes

| Event | Notified in the app |
|---|---|
| Internal account created | Every Super Admin; for an Operator account, also Admins who manage Operators |
| Role changed | Every Super Admin, and the person concerned |
| Permissions changed | Every Super Admin, and the person concerned |
| Account deactivated | Every Super Admin; for an Operator account, also Admins who manage Operators |
| Account reactivated | As above, and the person concerned |

Whoever made the change is not notified of their own action. Each change is also in the activity log (`staff.create`, `staff.update`, `staff.role_change`, `staff.permissions`, `staff.deactivate`, `staff.reactivate`), with who did it and when.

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

- Only the Super Admin can change a role or a permission flag. An Admin can add or change an Operator account only while holding "manage operators", and nobody can change their own role, flags or status (migration 021).
- No Super Admin can be created or promoted through the application, and a Super Admin's role, status and email cannot be changed or the account deleted. More than one may exist (migration 020); each is added or removed by the database owner (docs/recovery-and-backup.md, 1.4).
- Rows in `audit_log` and `versions` cannot be updated or deleted.
- The application role has no DELETE on business records. The exceptions are recipe line items (replaced when a recipe is edited), an Admin's authorisation for a business, and recovery codes.
- A client reads only released reports (a restrictive row-level policy on `reports`).

## Sessions

- Staff sign in with a password and a code from an authenticator app. Two-step sign-in is required for every staff account.
- Five failed attempts lock an account for 15 minutes. The count is cleared only after the second step passes.
- A session ends after 60 minutes without activity for staff and 12 hours for clients, and in any case after 30 days.
- Sign-in, password and onboarding-link routes are rate limited per address.
- Deactivating a staff account or disabling a client sign-in takes effect on the next request and ends open sessions.
