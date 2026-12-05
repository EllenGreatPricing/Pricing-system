import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, endSession, errorMessage } from '../../lib/api';
import { dateTime, humanize } from '../../lib/format';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { Banner, Button, ErrorBanner, Field, Input, Loading, Modal, PageBand, Panel, Select, Status, useToast } from '../../components/ui';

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

  const act = useMutation({
    mutationFn: (v: { m: Member; action: 'reactivate' | 'reset-2fa' }) => api(`/v1/staff/${v.m.id}/${v.action}`, { method: 'POST' }),
    onSuccess: (_d, v) => { toast(v.action === 'reactivate' ? `${v.m.full_name} can sign in again` : `${v.m.full_name} will set up two-step sign-in again at next sign-in`); refresh(); },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const setRole = useMutation({
    mutationFn: (v: { m: Member; role: string }) => api(`/v1/staff/${v.m.id}`, { method: 'PATCH', body: { rowVersion: v.m.row_version, role: v.role } }),
    onSuccess: () => { toast('Role changed'); refresh(); },
    onError: (e) => { toast(errorMessage(e), 'error'); refresh(); },
  });

  if (me.data && !can.superAdmin(me.data)) return <Navigate to="/staff" replace />;
  if (list.error) return <ErrorBanner error={list.error} />;
  if (!list.data) return <Loading />;

  return (
    <div className="stack">
      <PageBand
        title="Team"
        sub="Staff accounts and what each person is allowed to do. Only you, as SuperAdmin, can change these."
        actions={<Button onClick={() => setInviting(true)}>Invite staff member</Button>}
      />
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
                    <td>
                      {isSuper || inactive ? humanize(m.role) : (
                        <Select aria-label={`Role for ${m.full_name}`} value={m.role} disabled={setRole.isPending}
                          onChange={(e) => { if (confirm(`Change ${m.full_name} to ${humanize(e.target.value)}? Permissions that do not apply to the new role stop working.`)) setRole.mutate({ m, role: e.target.value }); }}>
                          <option value="consultant">Consultant</option>
                          <option value="admin">Admin</option>
                        </Select>
                      )}
                      {inactive && <> <Status value={m.status} /></>}
                    </td>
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
                      {!isSuper && !inactive && m.totp_enabled && (
                        <Button variant="ghost" size="small" onClick={() => { if (confirm(`Reset two-step sign-in for ${m.full_name}? Use this when they have lost their authenticator. They are signed out and set it up again at next sign-in.`)) act.mutate({ m, action: 'reset-2fa' }); }}>Reset two-step</Button>
                      )}
                      {!isSuper && !inactive && (
                        <Button variant="ghost" size="small" onClick={() => { if (confirm(`Deactivate ${m.full_name}? They are signed out immediately and can no longer sign in.`)) deactivate.mutate(m); }}>Deactivate</Button>
                      )}
                      {!isSuper && inactive && (
                        <Button variant="ghost" size="small" busy={act.isPending} onClick={() => act.mutate({ m, action: 'reactivate' })}>Reactivate</Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
      <Recovery />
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

/** SuperAdmin recovery (spec 1.10): one-time codes, and a way to replace a lost authenticator. */
function Recovery() {
  const [params] = useSearchParams();
  const recovered = params.get('recovered') === '1';
  const [codes, setCodes] = useState<string[] | null>(null);
  const create = useMutation({ mutationFn: () => api<{ codes: string[] }>('/v1/auth/staff/recovery-codes', { method: 'POST' }), onSuccess: (r) => setCodes(r.codes) });
  const reset = useMutation({ mutationFn: () => api('/v1/auth/staff/2fa/reset', { method: 'POST' }), onSuccess: () => endSession() });
  return (
    <Panel title="Account recovery">
      <div className="stack">
        {recovered && (
          <Banner tone="warn">
            You signed in with a recovery code. If your authenticator is lost, replace it now: you will be signed out and asked to set up a new one when you sign in again.
            <div style={{ marginTop: 8 }}><Button variant="secondary" size="small" busy={reset.isPending} onClick={() => { if (confirm('Replace your authenticator? You are signed out now and set up a new one at next sign-in.')) reset.mutate(); }}>Replace my authenticator</Button></div>
          </Banner>
        )}
        <p className="muted">Recovery codes let you sign in if your authenticator app is lost, so control of this system never depends on anyone else. Each code works once. Creating a new set cancels the old one.</p>
        <div><Button variant="secondary" busy={create.isPending} onClick={() => { if (confirm('Create ten new recovery codes? Any earlier codes stop working.')) create.mutate(); }}>Create recovery codes</Button></div>
        {codes && (
          <Banner tone="ok">
            Save these somewhere safe and offline now. They are not shown again.
            <code className="secret" style={{ display: 'block', whiteSpace: 'pre-wrap', marginTop: 8 }}>{codes.join('\n')}</code>
            <div style={{ marginTop: 8 }}><Button size="small" variant="secondary" onClick={() => window.print()}>Print</Button></div>
          </Banner>
        )}
        {(create.error || reset.error) && <ErrorBanner error={create.error ?? reset.error} />}
      </div>
    </Panel>
  );
}
