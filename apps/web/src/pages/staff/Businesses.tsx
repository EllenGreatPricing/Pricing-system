import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { date } from '../../lib/format';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, Modal, Panel, Status, Textarea, useToast } from '../../components/ui';
import { businessesKey, useBusinesses } from './StaffLayout';
import { errorMessage } from '../../lib/api';

export function Businesses() {
  const me = useMe<StaffMe>();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const list = useBusinesses(search);
  const mayCreate = me.data ? can.editBusiness(me.data) : false;

  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <h1>Businesses</h1>
          <p className="sub">
            {me.data?.role === 'consultant' ? 'The businesses assigned to you.' : 'Every client business you can work on.'}
          </p>
        </div>
        {mayCreate && <Button onClick={() => setCreating(true)}>Add business</Button>}
      </header>

      <Panel
        title={<Input type="search" placeholder="Search by business or client name" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 360 }} aria-label="Search businesses" />}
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
            <table className="table">
              <thead>
                <tr><th>Business</th><th>Client</th><th>Engagement</th><th>Workspace</th><th>Licence</th><th>Last change</th></tr>
              </thead>
              <tbody>
                {list.data.items.map((b) => (
                  <tr key={b.id} className="clickable" onClick={() => navigate(`/staff/businesses/${b.id}`)}>
                    <td><a href={`/staff/businesses/${b.id}`} onClick={(e) => e.preventDefault()} style={{ fontWeight: 600, color: 'inherit', textDecoration: 'none' }}>{b.business_name}</a></td>
                    <td>{b.client_name}</td>
                    <td><Status value={b.engagement_status} /></td>
                    <td><Status value={b.workspace_status} /></td>
                    <td><Status value={b.licence_status} /></td>
                    <td className="muted">{date(b.updated_at)}</td>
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
  const [form, setForm] = useState({ businessName: '', clientName: '', contactEmail: '', contactPhone: '', regNumber: '', internalNotes: '' });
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
        </div>
        <Field label="Internal notes" hint="Only staff can see these. They never appear in client reports, emails or exports.">
          <Textarea value={form.internalNotes} onChange={set('internalNotes')} />
        </Field>
        {create.error && <Banner tone="error">{errorMessage(create.error)}</Banner>}
      </form>
    </Modal>
  );
}
