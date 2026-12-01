import { useState } from 'react';
import { Navigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { dateTime, humanize } from '../../lib/format';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { Banner, Button, ErrorBanner, Field, Input, Loading, Modal, Panel, Select, Status, useToast } from '../../components/ui';

type Member = {
  id: string; email: string; full_name: string; role: string; status: string; totp_enabled: boolean; last_login_at: string | null;
  can_approve_reports: boolean; can_assign_consultants: boolean; can_manage_workspaces: boolean; row_version: number;
};

const PERMS = [
  { key: 'can_approve_reports', body: 'canApproveReports', label: 'Approve and release reports', roles: ['admin', 'consultant'] },
  { key: 'can_assign_consultants', body: 'canAssignConsultants', label: 'Assign consultants', roles: ['admin'] },
  { key: 'can_manage_workspaces', body: 'canManageWorkspaces', label: 'Activate and suspend workspaces', roles: ['admin'] },
] as const;

export function Team() {
  const me = useMe<StaffMe>();
  const qc = useQueryClient();
  const toast = useToast();
  const [inviting, setInviting] = useState(false);
  const list = useQuery({ queryKey: ['staff'], queryFn: () => api<{ items: Member[] }>('/v1/staff?limit=200'), enabled: !!me.data && can.superAdmin(me.data) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['staff'] }); qc.invalidateQueries({ queryKey: ['staff-directory'] }); };

  const setPerm = useMutation({
    mutationFn: (m: Member) => api(`/v1/staff/${m.id}/permissions`, { method: 'PUT', body: { canApproveReports: m.can_approve_reports, canAssignConsultants: m.can_assign_consultants, canManageWorkspaces: m.can_manage_workspaces } }),
    onSuccess: () => { toast('Permissions saved'); refresh(); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not save permissions', 'error'),
  });
  const deactivate = useMutation({
    mutationFn: (m: Member) => api(`/v1/staff/${m.id}/deactivate`, { method: 'POST' }),
    onSuccess: () => { toast('Account deactivated and signed out everywhere'); refresh(); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not deactivate', 'error'),
  });

  if (me.data && !can.superAdmin(me.data)) return <Navigate to="/staff" replace />;
  if (list.error) return <ErrorBanner error={list.error} />;
  if (!list.data) return <Loading />;

  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <h1>Team</h1>
          <p className="sub">Staff accounts and what each person is allowed to do. Only you, as SuperAdmin, can change these.</p>
        </div>
        <Button onClick={() => setInviting(true)}>Invite staff member</Button>
      </header>
      <Panel flush>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Role</th>{PERMS.map((p) => <th key={p.key}>{p.label}</th>)}<th>Two-step</th><th>Last sign-in</th><th /></tr>
            </thead>
            <tbody>
              {list.data.items.map((m) => {
                const isSuper = m.role === 'super_admin';
                const inactive = m.status !== 'active';
                return (
                  <tr key={m.id} style={inactive ? { opacity: 0.6 } : undefined}>
                    <td><div style={{ fontWeight: 600 }}>{m.full_name}</div><div className="small muted">{m.email}</div></td>
                    <td>{humanize(m.role)}{inactive && <> <Status value={m.status} /></>}</td>
                    {PERMS.map((p) => (
                      <td key={p.key}>
                        {isSuper ? <span className="muted small">Always</span> : (p.roles as readonly string[]).includes(m.role) ? (
                          <input
                            type="checkbox"
                            aria-label={`${p.label} for ${m.full_name}`}
                            checked={m[p.key]}
                            disabled={inactive || setPerm.isPending}
                            onChange={(e) => setPerm.mutate({ ...m, [p.key]: e.target.checked })}
                          />
                        ) : <span className="muted small">n/a</span>}
                      </td>
                    ))}
                    <td>{m.totp_enabled ? <Status value="active" label="Set up" /> : <Status value="pending" label="Not yet" />}</td>
                    <td className="muted small">{dateTime(m.last_login_at)}</td>
                    <td className="num">
                      {!isSuper && !inactive && (
                        <Button variant="ghost" size="small" onClick={() => { if (confirm(`Deactivate ${m.full_name}? They are signed out immediately and can no longer sign in.`)) deactivate.mutate(m); }}>Deactivate</Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
      <Invite open={inviting} onClose={() => setInviting(false)} onDone={refresh} />
    </div>
  );
}

function Invite({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ fullName: '', email: '', role: 'consultant' });
  const invite = useMutation({
    mutationFn: () => api('/v1/staff', { body: form }),
    onSuccess: () => { toast(`Invitation emailed to ${form.email}`); onDone(); onClose(); setForm({ fullName: '', email: '', role: 'consultant' }); },
  });
  return (
    <Modal open={open} onClose={onClose} title="Invite a staff member"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!form.fullName || !form.email} busy={invite.isPending} onClick={() => invite.mutate()}>Send invitation</Button></>}>
      <div className="stack">
        <div className="grid-form">
          <Field label="Full name"><Input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} autoFocus /></Field>
          <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Role">
            <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="consultant">Consultant: works on assigned businesses</option>
              <option value="admin">Admin: manages client records</option>
            </Select>
          </Field>
        </div>
        <Banner tone="info">They get an email to set a password (valid for 72 hours) and set up two-step sign-in the first time they sign in. Grant extra permissions after they join.</Banner>
        {invite.error && <ErrorBanner error={invite.error} />}
      </div>
    </Modal>
  );
}
