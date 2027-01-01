import type { Queryable } from '../db/types';

/**
 * What each role may do, as set by the Super Admin (owner's request, 23 Dec 2026).
 *
 * Each right lists the roles it can apply to, with the value used until the Super Admin
 * changes it. The defaults are exactly what the code allowed before rights became adjustable,
 * so nothing changes until someone flips a switch. A role missing from `defaults` can never
 * hold the right. The Super Admin holds every right and is not listed.
 *
 * Changes are stored in `role_rights` (migration 022) and checked by the guard on every
 * request, so a change applies at once, without anyone signing in again.
 */
export type RightRole = 'admin' | 'consultant' | 'client';
export const RIGHT_ROLES: readonly { key: RightRole; label: string }[] = [
  { key: 'admin', label: 'Admin' },
  { key: 'consultant', label: 'Operator' },
  { key: 'client', label: 'Client' },
];

type RightDef = { key: string; group: 'staff' | 'client'; label: string; detail: string; defaults: Partial<Record<RightRole, boolean>> };

export const RIGHTS = [
  {
    key: 'businesses.manage', group: 'staff', label: 'Create and edit business records',
    detail: 'Add a new client business and change its name, contact details and notes.',
    defaults: { admin: true },
  },
  {
    key: 'requests.view', group: 'staff', label: 'See food costing requests',
    detail: 'Open the Requests section and read what prospective clients sent from the website, with the payments made against each request.',
    defaults: { admin: true, consultant: false },
  },
  {
    key: 'requests.manage', group: 'staff', label: 'Handle food costing requests',
    detail: 'Review a request, approve or decline it, set the fee, send the payment link and retry a business account that could not be created.',
    defaults: { admin: true, consultant: false },
  },
  {
    key: 'onboarding.manage', group: 'staff', label: 'Run onboarding',
    detail: 'Send onboarding links, ask for corrections, validate or waive sections, and add or change a client’s onboarding information, which the costing modules then use.',
    defaults: { admin: true, consultant: true },
  },
  {
    key: 'documents.manage', group: 'staff', label: 'Manage documents',
    detail: 'Upload documents for a business, share them with the client or hide them, and remove them.',
    defaults: { admin: true, consultant: true },
  },
  {
    key: 'costing.edit', group: 'staff', label: 'Edit costing and pricing',
    detail: 'Change ingredients, recipes, packaging, overhead, prices, competitor prices and sales figures.',
    defaults: { admin: true, consultant: true },
  },
  {
    key: 'recipes.approve', group: 'staff', label: 'Approve a recipe costing',
    detail: 'Mark a recipe costing as approved, so it can be used in reports.',
    defaults: { admin: true, consultant: true },
  },
  {
    key: 'reports.prepare', group: 'staff', label: 'Prepare reports',
    detail: 'Create a report, edit it, submit it for approval and revise it. Approving and releasing is granted per person on the Team page.',
    defaults: { admin: true, consultant: true },
  },
  {
    key: 'data.export', group: 'staff', label: 'Export business data',
    detail: 'Download a business’s full data as JSON or CSV.',
    defaults: { admin: true, consultant: true },
  },
  {
    key: 'audit.view', group: 'staff', label: 'See the activity log',
    detail: 'Admins see actions on any business and their own; Operators see only their own actions.',
    defaults: { admin: true, consultant: true },
  },
  {
    key: 'client.ingredients', group: 'client', label: 'Add ingredients and update prices',
    detail: 'Add an ingredient, import a list, and record new purchase prices and pack sizes.',
    defaults: { client: true },
  },
  {
    key: 'client.recipes', group: 'client', label: 'Edit dishes',
    detail: 'Change a dish’s details, ingredient lines and direct costs.',
    defaults: { client: true },
  },
  {
    key: 'client.pricing', group: 'client', label: 'Set selling prices',
    detail: 'Enter the current selling price and a proposed price for a dish.',
    defaults: { client: true },
  },
  {
    key: 'client.sales', group: 'client', label: 'Record sales',
    detail: 'Add monthly sales figures and import a sales file.',
    defaults: { client: true },
  },
  {
    key: 'client.documents', group: 'client', label: 'Upload documents',
    detail: 'Send documents to the Ellen Great team from the client portal.',
    defaults: { client: true },
  },
] as const satisfies readonly RightDef[];

export type RightKey = (typeof RIGHTS)[number]['key'];
export type StaffRight = Extract<(typeof RIGHTS)[number], { group: 'staff' }>['key'];
export type ClientRight = Extract<(typeof RIGHTS)[number], { group: 'client' }>['key'];

const defs: readonly RightDef[] = RIGHTS;
export const ALL_RIGHTS: ReadonlySet<RightKey> = new Set(RIGHTS.map((r) => r.key));
export const rightDef = (key: string) => defs.find((r) => r.key === key);

/** The saved switches, as role -> right -> allowed. Rights never switched are absent. */
async function saved(q: Queryable, role?: RightRole) {
  const rows = (
    await q.query<{ role: RightRole; right_key: string; allowed: boolean }>(
      'SELECT role, right_key, allowed FROM role_rights WHERE $1::text IS NULL OR role = $1',
      [role ?? null],
    )
  ).rows;
  return new Map(rows.map((r) => [`${r.role}:${r.right_key}`, r.allowed]));
}

/** The rights a role holds right now: the Super Admin's choice where there is one, else the default. */
export async function roleRights(q: Queryable, role: RightRole): Promise<ReadonlySet<RightKey>> {
  const s = await saved(q, role);
  return new Set(defs.filter((r) => role in r.defaults && (s.get(`${role}:${r.key}`) ?? r.defaults[role])).map((r) => r.key as RightKey));
}

/** Every right with its value for every role (null: the right does not apply to that role). */
export async function rightsMatrix(q: Queryable) {
  const s = await saved(q);
  return defs.map((r) => ({
    key: r.key,
    group: r.group,
    label: r.label,
    detail: r.detail,
    roles: Object.fromEntries(
      RIGHT_ROLES.map(({ key: role }) => [role, role in r.defaults ? { allowed: s.get(`${role}:${r.key}`) ?? r.defaults[role]!, default: r.defaults[role]! } : null]),
    ) as Record<RightRole, { allowed: boolean; default: boolean } | null>,
  }));
}
