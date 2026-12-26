import { useState, type FormEvent, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bell, History, Inbox, Settings, ShieldCheck, Users } from 'lucide-react';
import { api } from '../../lib/api';
import { date } from '../../lib/format';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, Modal, ModuleCards, PageBand, Panel, Status, Textarea, useToast, type Module } from '../../components/ui';
import { businessesKey, useBusinesses } from './StaffLayout';
import { errorMessage } from '../../lib/api';

export function Businesses() {
  const me = useMe<StaffMe>();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  // Ask the server once typing pauses, not on every keystroke.
  const [query, setQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  const list = useBusinesses(query);
  // The band counts every business, whatever is typed in the search box.
  const all = useBusinesses('');
  const mayCreate = me.data ? can.editBusiness(me.data) : false;
  // The same places the rail offers, by the same rights (StaffLayout), as cards to start from.
  const m = me.data;
  const modules: Module[] = m ? [
    ...(can.has(m, 'requests.view') ? [{ to: '/staff/requests', label: 'Requests', text: 'Food costing requests from the website', icon: Inbox, tone: 'blue' as const }] : []),
    ...(can.manageTeam(m) ? [{ to: '/staff/team', label: 'Team', text: 'Staff accounts and what each person does', icon: Users, tone: 'green' as const }] : []),
    ...(can.superAdmin(m) ? [{ to: '/staff/roles', label: 'User access and permissions', text: 'What each role may see and change', icon: ShieldCheck, tone: 'purple' as const }] : []),
    { to: '/staff/notifications', label: 'Notifications', text: 'What has happened and needs you', icon: Bell, tone: 'orange' as const },
    ...(can.has(m, 'audit.view') ? [{ to: '/staff/audit', label: 'Activity log', text: 'Who changed what, and when', icon: History, tone: 'teal' as const }] : []),
    ...(can.superAdmin(m) ? [{ to: '/staff/settings', label: 'Settings', text: 'Business IDs, currency and system defaults', icon: Settings, tone: 'indigo' as const }] : []),
  ] : [];
  const firstName = m?.full_name.trim().split(/\s+/)[0];
  const assigned = m?.role === 'consultant' ? 'The businesses assigned to you.' : 'Every client business you can work on.';

  return (
    <div className="stack">
      <PageBand
        title={firstName ? `Welcome, ${firstName}!` : 'Businesses'}
        sub={modules.length > 1 ? 'Select a module to get started, or open a business below.' : assigned}
        actions={mayCreate && <Button onClick={() => setCreating(true)}>Add business</Button>}
        evenFigures
        figures={
          all.data && all.data.items.length > 0
            ? [
                { label: all.data.total === 1 ? 'Business' : 'Businesses', value: all.data.total },
                { label: 'Workspaces active', value: all.data.items.filter((b) => b.workspace_status === 'active').length },
                { label: 'Licences active', value: all.data.items.filter((b) => b.licence_status === 'active').length },
                { label: 'Licences expired', value: all.data.items.filter((b) => b.licence_status === 'expired').length },
                ...(all.data.items.some((b) => b.review_status === 'pending_review')
                  ? [{ label: 'Pending review', value: all.data.items.filter((b) => b.review_status === 'pending_review').length }]
                  : []),
              ]
            : undefined
        }
      />

      {modules.length > 1 && (
        <>
          <ModuleCards items={modules} />
          <div style={{ marginTop: 12 }}>
            <h2>Businesses</h2>
            <p className="muted">{assigned}</p>
          </div>
        </>
      )}

      <Panel
        title={<Input type="search" placeholder="Search by business, client or Business ID" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 360 }} aria-label="Search businesses" />}
        actions={list.data && <span className="muted small">{list.data.total} {list.data.total === 1 ? 'business' : 'businesses'}</span>}
        flush
      >
        {list.error ? (
          <div className="panel-body"><ErrorBanner error={list.error} /></div>
        ) : !list.data ? (
          <div className="panel-body"><Loading /></div>
        ) : list.data.items.length === 0 ? (
          <Empty
            title={search ? 'No businesses match that search' : 'No businesses yet'}
            action={!search && mayCreate ? <Button onClick={() => setCreating(true)}>Add the first business</Button> : undefined}
          >
            {!search && !mayCreate && 'When an Admin assigns a business to you, it appears here.'}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table cards">
              <thead>
                <tr><th>Business</th><th>Client</th><th>Operator</th><th>Engagement</th><th>Workspace</th><th>Licence</th><th>Last change</th></tr>
              </thead>
              <tbody>
                {list.data.items.map((b) => (
                  <tr key={b.id} className="clickable" onClick={() => navigate(`/staff/businesses/${b.id}`)}>
                    <td>
                      <a href={`/staff/businesses/${b.id}`} onClick={(e) => e.preventDefault()} style={{ fontWeight: 600, color: 'inherit', textDecoration: 'none' }}>{b.business_name}</a>
                      {/* Task B: the Business ID, and a flag on a business created from a paid request that nobody has checked yet. */}
                      {(b.business_code || b.review_status === 'pending_review') && (
                        <div className="row small muted" style={{ gap: 8, marginTop: 2 }}>
                          {b.business_code && <span>{b.business_code}</span>}
                          {b.review_status === 'pending_review' && <Status value="pending_review" label="Pending review" />}
                        </div>
                      )}
                    </td>
                    <td data-label="Client">{b.client_name}</td>
                    <td data-label="Operator">
                      {/* F5: a deactivated consultant leaves the business without anyone working on it. */}
                      {!b.assigned_consultant_id ? (
                        <span className="muted">Not assigned</span>
                      ) : b.consultant_active === false ? (
                        <Status value="warning" label="No active operator" />
                      ) : (
                        b.consultant_name
                      )}
                    </td>
                    <td data-label="Engagement"><Status value={b.engagement_status} /></td>
                    <td data-label="Workspace"><Status value={b.workspace_status} /></td>
                    <td data-label="Licence"><Status value={b.licence_status} /></td>
                    <td data-label="Last change" className="muted">{date(b.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <CreateBusiness open={creating} onClose={() => setCreating(false)} onCreated={(id) => navigate(`/staff/businesses/${id}`)} />
    </div>
  );
}

function CreateBusiness({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  // Left empty, the currency is the system's default costing currency (Settings).
  const [form, setForm] = useState({ businessName: '', clientName: '', contactEmail: '', contactPhone: '', regNumber: '', internalNotes: '', currency: 'NGN' });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });

  const create = useMutation({
    mutationFn: () =>
      api<{ id: string }>('/v1/businesses', {
        body: {
          businessName: form.businessName.trim(),
          clientName: form.clientName.trim(),
          contactEmail: form.contactEmail.trim(),
          contactPhone: form.contactPhone.trim() || undefined,
          regNumber: form.regNumber.trim() || undefined,
          internalNotes: form.internalNotes.trim() || undefined,
          currency: form.currency.trim().toUpperCase() || undefined,
        },
      }),
    onSuccess: (b) => {
      qc.invalidateQueries({ queryKey: businessesKey });
      toast(`${form.businessName} added`);
      onClose();
      onCreated(b.id);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a business"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="create-business" busy={create.isPending}>Add business</Button>
        </>
      }
    >
      <form id="create-business" className="stack" onSubmit={submit}>
        <div className="grid-form">
          <Field label="Business name"><Input required value={form.businessName} onChange={set('businessName')} /></Field>
          <Field label="Client name" hint="The owner or main contact"><Input required value={form.clientName} onChange={set('clientName')} /></Field>
          <Field label="Contact email" hint="Onboarding and sign-in emails go here"><Input type="email" required value={form.contactEmail} onChange={set('contactEmail')} /></Field>
          <Field label="Phone"><Input value={form.contactPhone} onChange={set('contactPhone')} /></Field>
          <Field label="Registration number"><Input value={form.regNumber} onChange={set('regNumber')} /></Field>
          <Field label="Currency" hint="Three-letter code. Every amount for this business is shown in it."><Input required maxLength={3} value={form.currency} onChange={set('currency')} style={{ textTransform: 'uppercase' }} /></Field>
        </div>
        <Field label="Internal notes" hint="Only staff can see these. They never appear in client reports, emails or exports.">
          <Textarea value={form.internalNotes} onChange={set('internalNotes')} />
        </Field>
        {create.error && <Banner tone="error">{errorMessage(create.error)}</Banner>}
      </form>
    </Modal>
  );
}
