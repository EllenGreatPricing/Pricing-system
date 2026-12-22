import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, endSession, errorMessage } from '../../lib/api';
import { dateTime, roleLabel } from '../../lib/format';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { LinkNotice } from '../../components/LinkNotice';
import { useConfirm } from '../../components/Confirm';
import { Banner, Button, ErrorBanner, Field, Input, Loading, Modal, PageBand, Panel, Select, Status, useToast } from '../../components/ui';

type Member = {
  id: string; email: string; full_name: string; role: string; status: string; totp_enabled: boolean; last_login_at: string | null;
  can_approve_reports: boolean; can_assign_consultants: boolean; can_manage_workspaces: boolean; can_manage_operators: boolean; row_version: number;
  assigned_businesses: number;
};
type LinkResult = { emailDelivered: boolean; setPasswordUrl: string | null; linkValidHours: number; sentTo: string };

const PERMS = [
  { key: 'can_approve_reports', body: 'canApproveReports', label: 'Approve and release reports', roles: ['admin', 'consultant'] },
  { key: 'can_assign_consultants', body: 'canAssignConsultants', label: 'Assign operators', roles: ['admin'] },
  { key: 'can_manage_workspaces', body: 'canManageWorkspaces', label: 'Activate and suspend workspaces', roles: ['admin'] },
  { key: 'can_manage_operators', body: 'canManageOperators', label: 'Create and manage operators', roles: ['admin'] },
] as const;

export function Team() {
  const me = useMe<StaffMe>();
  const qc = useQueryClient();
  const toast = useToast();
  const confirmStep = useConfirm();
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState<LinkResult | null>(null);
  const [affected, setAffected] = useState<{ name: string; businesses: { id: string; business_name: string }[]; hidden: number } | null>(null);
  const list = useQuery({ queryKey: ['staff'], queryFn: () => api<{ items: Member[] }>('/v1/staff?limit=200'), enabled: !!me.data && can.manageTeam(me.data) });
  // The Super Admin manages everyone. An Admin with the permission sees and manages Operator accounts only.
  const superAdmin = !!me.data && can.superAdmin(me.data);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['staff'] }); qc.invalidateQueries({ queryKey: ['staff-directory'] }); };

  const setPerm = useMutation({
    mutationFn: (m: Member) => api(`/v1/staff/${m.id}/permissions`, { method: 'PUT', body: { canApproveReports: m.can_approve_reports, canAssignConsultants: m.can_assign_consultants, canManageWorkspaces: m.can_manage_workspaces, canManageOperators: m.can_manage_operators } }),
    onSuccess: () => { toast('Permissions saved'); refresh(); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not save permissions', 'error'),
  });
  const deactivate = useMutation({
    mutationFn: (m: Member) => api<{ affectedBusinesses: { id: string; business_name: string }[]; affectedCount: number }>(`/v1/staff/${m.id}/deactivate`, { method: 'POST' }),
    onSuccess: (r, m) => {
      toast('Account deactivated and signed out everywhere');
      // F5: name the businesses that are now without an active operator.
      if (r.affectedCount > 0) setAffected({ name: m.full_name, businesses: r.affectedBusinesses, hidden: r.affectedCount - r.affectedBusinesses.length });
      refresh();
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not deactivate', 'error'),
  });

  const act = useMutation({
    mutationFn: (v: { m: Member; action: 'reactivate' | 'reset-2fa' }) => api(`/v1/staff/${v.m.id}/${v.action}`, { method: 'POST' }),
    onSuccess: (_d, v) => { toast(v.action === 'reactivate' ? `${v.m.full_name} can sign in again` : `${v.m.full_name} will set up two-step sign-in again at next sign-in`); refresh(); },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const sendLink = useMutation({
    mutationFn: (m: Member) => api<Omit<LinkResult, 'sentTo'>>(`/v1/staff/${m.id}/password-link`, { method: 'POST' }).then((r) => ({ ...r, sentTo: m.email })),
    onSuccess: (r) => setLink(r),
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const askDeactivate = async (m: Member) => {
    const ok = await confirmStep({
      title: `Deactivate ${m.full_name}?`,
      body: m.assigned_businesses > 0
        ? `They are signed out immediately and can no longer sign in. ${m.assigned_businesses === 1 ? 'One business is' : `${m.assigned_businesses} businesses are`} assigned to them and will show "No active operator" until someone reassigns ${m.assigned_businesses === 1 ? 'it' : 'them'}.`
        : 'They are signed out immediately and can no longer sign in.',
      details: [{ label: 'Account', value: m.email }, { label: 'Assigned businesses', value: m.assigned_businesses }],
      confirmLabel: 'Deactivate',
      tone: 'danger',
    });
    if (ok) deactivate.mutate(m);
  };
  const setRole = useMutation({
    mutationFn: (v: { m: Member; role: string }) => api(`/v1/staff/${v.m.id}`, { method: 'PATCH', body: { rowVersion: v.m.row_version, role: v.role } }),
    onSuccess: () => { toast('Role changed. They are signed out and sign in again with the new role.'); refresh(); },
    onError: (e) => { toast(errorMessage(e), 'error'); refresh(); },
  });

  if (me.data && !can.manageTeam(me.data)) return <Navigate to="/staff" replace />;
  if (list.error) return <ErrorBanner error={list.error} />;
  if (!list.data) return <Loading />;

  return (
    <div className="stack">
      <PageBand
        title="Team"
        sub={superAdmin
          ? 'Team accounts and what each person is allowed to do. Only a Super Admin can change roles and permissions.'
          : 'The Operator accounts you manage. Roles and permissions are set by the Super Admin.'}
        actions={<Button onClick={() => setInviting(true)}>{superAdmin ? 'Add team member' : 'Add operator'}</Button>}
      />
      {link && (
        <div className="stack">
          <LinkNotice emailDelivered={link.emailDelivered} sentTo={link.sentTo} url={link.setPasswordUrl} what="set-password link" validFor={`${link.linkValidHours} hours`} />
          <div><Button variant="ghost" size="small" onClick={() => setLink(null)}>Dismiss</Button></div>
        </div>
      )}
      {affected && (
        <Banner tone="warn">
          <div className="stack">
            <span>{affected.name} was the operator for these businesses. Each now shows “No active operator” until it is reassigned:</span>
            <ul>
              {affected.businesses.map((b) => <li key={b.id}><a href={`/staff/businesses/${b.id}`}>{b.business_name}</a></li>)}
              {affected.hidden > 0 && <li>{affected.hidden === 1 ? 'One more business' : `${affected.hidden} more businesses`}. The Super Admin has been notified.</li>}
            </ul>
            <div><Button variant="ghost" size="small" onClick={() => setAffected(null)}>Dismiss</Button></div>
          </div>
        </Banner>
      )}
      <Panel flush>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Role</th>{PERMS.map((p) => <th key={p.key}>{p.label}</th>)}<th>Businesses</th><th>Two-step</th><th>Last sign-in</th><th /></tr>
            </thead>
            <tbody>
              {list.data.items.map((m) => {
                const isSuper = m.role === 'super_admin';
                const inactive = m.status !== 'active';
                return (
                  <tr key={m.id} style={inactive ? { opacity: 0.6 } : undefined}>
                    <td><div style={{ fontWeight: 600 }}>{m.full_name}</div><div className="small muted">{m.email}</div></td>
                    <td>
                      {isSuper || inactive || !superAdmin ? roleLabel(m.role) : (
                        <Select aria-label={`Role for ${m.full_name}`} value={m.role} disabled={setRole.isPending}
                          onChange={(e) => { if (confirm(`Change ${m.full_name} to ${roleLabel(e.target.value)}? Their extra permissions are cleared and they are signed out, so the new role applies at once.`)) setRole.mutate({ m, role: e.target.value }); }}>
                          <option value="consultant">Operator</option>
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
                            disabled={inactive || !superAdmin || setPerm.isPending}
                            onChange={(e) => setPerm.mutate({ ...m, [p.key]: e.target.checked })}
                          />
                        ) : <span className="muted small">n/a</span>}
                      </td>
                    ))}
                    <td className="num">{m.role === 'consultant' ? m.assigned_businesses : <span className="muted small">—</span>}</td>
                    <td>{m.totp_enabled ? <Status value="active" label="Set up" /> : <Status value="pending" label="Not yet" />}</td>
                    <td className="muted small">{dateTime(m.last_login_at)}</td>
                    <td className="num">
                      {!isSuper && !inactive && m.totp_enabled && (
                        <Button variant="ghost" size="small" onClick={() => { if (confirm(`Reset two-step sign-in for ${m.full_name}? Use this when they have lost their authenticator. They are signed out and set it up again at next sign-in.`)) act.mutate({ m, action: 'reset-2fa' }); }}>Reset two-step</Button>
                      )}
                      {/* A SuperAdmin added by the database owner (020) gets their first password this way too,
                          but only until they have signed in; after that, nobody else can reset it here. */}
                      {!inactive && !m.last_login_at && (
                        <Button variant="ghost" size="small" busy={sendLink.isPending && sendLink.variables?.id === m.id} onClick={() => sendLink.mutate(m)}>New set-password link</Button>
                      )}
                      {!isSuper && !inactive && (
                        <Button variant="ghost" size="small" onClick={() => askDeactivate(m)}>Deactivate</Button>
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
      {superAdmin && <Recovery />}
      <Invite open={inviting} superAdmin={superAdmin} onClose={() => setInviting(false)} onDone={refresh} />
    </div>
  );
}

function Invite({ open, superAdmin, onClose, onDone }: { open: boolean; superAdmin: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [form, setForm] = useState({ fullName: '', email: '', role: 'consultant' });
  const [sent, setSent] = useState<LinkResult | null>(null);
  const close = () => { setSent(null); invite.reset(); onClose(); };
  const invite = useMutation({
    mutationFn: () => api<Omit<LinkResult, 'sentTo'>>('/v1/staff', { body: form }),
    onSuccess: (r) => {
      // U1: say "emailed" only when it was; otherwise keep the dialog open with the link to pass on.
      if (r.emailDelivered) toast(`Invitation emailed to ${form.email}`);
      else setSent({ ...r, sentTo: form.email });
      onDone();
      if (r.emailDelivered) close();
      setForm({ fullName: '', email: '', role: 'consultant' });
    },
  });
  if (sent) {
    return (
      <Modal open={open} onClose={close} title="Team member added" footer={<Button onClick={close}>Done</Button>}>
        <LinkNotice emailDelivered={false} sentTo={sent.sentTo} url={sent.setPasswordUrl} what="set-password link" validFor={`${sent.linkValidHours} hours`} />
      </Modal>
    );
  }
  return (
    <Modal open={open} onClose={close} title={superAdmin ? 'Add a team member' : 'Add an operator'}
      footer={<><Button variant="secondary" onClick={close}>Cancel</Button><Button disabled={!form.fullName || !form.email} busy={invite.isPending} onClick={() => invite.mutate()}>Send invitation</Button></>}>
      <div className="stack">
        <div className="grid-form">
          <Field label="Full name"><Input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} autoFocus /></Field>
          <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Role">
            <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="consultant">Operator: works on assigned businesses</option>
              {superAdmin && <option value="admin">Admin: manages client records</option>}
            </Select>
          </Field>
        </div>
        <Banner tone="info">They get a link to set a password (valid for 72 hours) and set up two-step sign-in the first time they sign in. {superAdmin ? ' Grant extra permissions after they join.' : ''}</Banner>
        {invite.error && <ErrorBanner error={invite.error} />}
      </div>
    </Modal>
  );
}

/** Super Admin recovery (spec 1.10): one-time codes, and a way to replace a lost authenticator. */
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
