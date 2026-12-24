import { Link, Navigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { Banner, ErrorBanner, Loading, PageBand, Panel, useToast } from '../../components/ui';

type Role = 'admin' | 'consultant' | 'client';
type Right = {
  key: string;
  group: 'staff' | 'client';
  label: string;
  detail: string;
  /** null: the right does not apply to that role. */
  roles: Record<Role, { allowed: boolean; default: boolean } | null>;
};
type Matrix = { roles: { key: Role; label: string }[]; rights: Right[] };

const KEY = ['role-rights'];

/** What stays with the Super Admin whatever is ticked on this page. */
const SUPER_ONLY = [
  'Create Admin accounts, change a person’s role and grant permissions',
  'Change what each role may do (this page)',
  'Set or renew a licence',
  'Archive, restore or permanently delete a business',
  'Choose which Admins follow a business',
];

/**
 * The Super Admin decides here what the Admin, Operator and Client roles may do. A change
 * applies from the person's next click: nobody has to sign in again.
 */
export function RolesPage() {
  const me = useMe<StaffMe>();
  const qc = useQueryClient();
  const toast = useToast();
  const superAdmin = !!me.data && can.superAdmin(me.data);
  const matrix = useQuery({ queryKey: KEY, queryFn: () => api<Matrix>('/v1/role-rights'), enabled: superAdmin });

  const change = useMutation({
    mutationFn: (v: { role: Role; right: Right; allowed: boolean }) =>
      api<Matrix>('/v1/role-rights', { method: 'PUT', body: { role: v.role, right: v.right.key, allowed: v.allowed } }),
    // Tick the box at once; put it back if the save is refused.
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: KEY });
      const before = qc.getQueryData<Matrix>(KEY);
      if (before) {
        qc.setQueryData<Matrix>(KEY, {
          ...before,
          rights: before.rights.map((r) => (r.key === v.right.key ? { ...r, roles: { ...r.roles, [v.role]: { ...r.roles[v.role]!, allowed: v.allowed } } } : r)),
        });
      }
      return { before };
    },
    onSuccess: (data, v) => {
      qc.setQueryData(KEY, data);
      const role = data.roles.find((r) => r.key === v.role)?.label ?? v.role;
      toast(`${role}s ${v.allowed ? 'can now' : 'can no longer'}: ${v.right.label.toLowerCase()}`);
    },
    onError: (e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(KEY, ctx.before);
      toast(errorMessage(e), 'error');
    },
  });

  if (me.data && !superAdmin) return <Navigate to="/staff" replace />;
  if (matrix.error) return <ErrorBanner error={matrix.error} />;
  if (!matrix.data) return <Loading />;

  const table = (group: Right['group'], roles: Role[]) => {
    const rights = matrix.data.rights.filter((r) => r.group === group);
    const label = (role: Role) => matrix.data.roles.find((r) => r.key === role)?.label ?? role;
    return (
      <div className="table-wrap">
        <table className="table rights-table">
          <thead>
            <tr><th>Permission</th>{roles.map((role) => <th key={role} className="tick">{label(role)}</th>)}</tr>
          </thead>
          <tbody>
            {rights.map((r) => (
              <tr key={r.key}>
                <td>
                  <div style={{ fontWeight: 600 }}>{r.label}</div>
                  <div className="small muted">{r.detail}</div>
                </td>
                {roles.map((role) => {
                  const cell = r.roles[role];
                  return (
                    <td key={role} className="tick">
                      {cell ? (
                        <>
                          <input
                            type="checkbox"
                            aria-label={`${label(role)}: ${r.label}`}
                            checked={cell.allowed}
                            disabled={change.isPending}
                            onChange={(e) => change.mutate({ role, right: r, allowed: e.target.checked })}
                          />
                          {cell.allowed !== cell.default && <div className="small muted">Changed</div>}
                        </>
                      ) : <span className="muted small" title={`This does not apply to the ${label(role)} role`}>n/a</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  return (
    <div className="stack">
      <PageBand
        title="User access and permissions"
        sub="Decide what each role may do. A change applies straight away, to everyone with that role, and is recorded in the activity log."
      />
      <Panel title="Team roles" flush>
        {table('staff', ['admin', 'consultant'])}
      </Panel>
      <Banner tone="info">
        Admins can open every business; Operators only the businesses assigned to them. Four permissions are granted person by person on the{' '}
        <Link to="/staff/team">Team page</Link>: approving and releasing reports, assigning operators, activating and suspending workspaces, and managing operator accounts.
      </Banner>
      <Panel title="Client portal" flush>
        {table('client', ['client'])}
      </Panel>
      <Banner tone="info">
        These apply to every client while their workspace is active and their licence is in date. Clients can always read their released reports and export their own data.
      </Banner>
      <Panel title="Always the Super Admin’s">
        <p className="muted">These cannot be handed to another role:</p>
        <ul>
          {SUPER_ONLY.map((s) => <li key={s}>{s}</li>)}
        </ul>
      </Panel>
    </div>
  );
}
