import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { dateTime, humanize } from '../../lib/format';
import { can } from '../../lib/scope';
import { useConfirm } from '../../components/Confirm';
import { Banner, Button, Empty, ErrorBanner, Field, Loading, Modal, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { businessKey, useWorkspace } from './BusinessWorkspace';

type Submission = { id: string; section: string; payload: Record<string, unknown>; status: string; requested_changes: string | null; submitted_at: string | null; validated_at: string | null; imported_at: string | null };
type Doc = { id: string; filename: string; mime: string; size: string; section: string | null; uploaded_by_type: string; client_visible: boolean; created_at: string; deleted_at: string | null; deleted_by: string | null };
type SectionState = {
  section: string; title: string; status: string; submissionId: string | null; submittedAt: string | null; validatedAt: string | null;
  requestedChanges: string | null; waivedReason: string | null; waivedAt: string | null; importedAt: string | null;
};

export function OnboardingReview() {
  const { business: b } = useWorkspace();
  const key = ['submissions', b.id];
  const q = useQuery({ queryKey: key, queryFn: () => api<{ submissions: Submission[]; sections: SectionState[]; documents: Doc[] }>(`/v1/businesses/${b.id}/submissions`) });

  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data) return <Loading />;
  // F2/U3: every section of the form, started or not, in form order.
  const sections = q.data.sections;
  const subs = sections.map((st) => q.data.submissions.find((s) => s.section === st.section)).filter((s): s is Submission => !!s);
  const done = sections.filter((s) => s.status === 'validated' || s.status === 'waived').length;
  const waiting = sections.filter((s) => s.status === 'submitted').length;
  const open = sections.filter((s) => s.status !== 'validated' && s.status !== 'waived');

  return (
    <div className="stack">
      <Banner tone={waiting ? 'info' : open.length === 0 ? 'ok' : 'warn'}>
        {done} of {sections.length} sections validated or marked not applicable{waiting ? `, ${waiting} waiting for your review` : ''}.
        {open.length === 0
          ? b.workspace_status === 'pending' && ' Everything is done, so the workspace can be activated from the Overview tab.'
          : b.workspace_status === 'pending' && ` Before activation: ${open.map((s) => s.title).join(', ')}.`}
      </Banner>
      <SectionList sections={sections} businessId={b.id} editable={b.workspace_status === 'pending'} />
      <ImportToWorkspace subs={subs} businessId={b.id} />
      {subs.map((s) => <SectionReview key={s.id} s={s} title={sections.find((x) => x.section === s.section)?.title ?? humanize(s.section)} businessId={b.id} />)}
      <Documents docs={q.data.documents} businessId={b.id} sections={sections} />
    </div>
  );
}

/** All five sections at a glance, with "not applicable" for a section this business has nothing for (F2). */
function SectionList({ sections, businessId, editable }: { sections: SectionState[]; businessId: string; editable: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [waiving, setWaiving] = useState<SectionState | null>(null);
  const [reason, setReason] = useState('');
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['submissions', businessId] });
    qc.invalidateQueries({ queryKey: businessKey(businessId) });
  };
  const waive = useMutation({
    mutationFn: (s: SectionState) => api(`/v1/businesses/${businessId}/submissions/${s.section}/waive`, { body: { reason: reason.trim() } }),
    onSuccess: (_d, s) => { toast(`${s.title} marked not applicable`); setWaiving(null); setReason(''); refresh(); },
  });
  const unwaive = useMutation({
    mutationFn: (s: SectionState) => api(`/v1/businesses/${businessId}/submissions/${s.section}/unwaive`, { method: 'POST' }),
    onSuccess: (_d, s) => { toast(`${s.title} is required again`); refresh(); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not change that section', 'error'),
  });
  return (
    <Panel title="Sections" flush>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Section</th><th>State</th><th>Detail</th><th /></tr></thead>
          <tbody>
            {sections.map((s) => (
              <tr key={s.section}>
                <td style={{ fontWeight: 600 }}>{s.title}</td>
                <td><Status value={s.status} label={s.status === 'waived' ? 'Not applicable' : undefined} /></td>
                <td className="small muted">
                  {s.status === 'waived'
                    ? `${s.waivedReason}${s.waivedAt ? ` (${dateTime(s.waivedAt)})` : ''}`
                    : s.status === 'not_started'
                      ? 'The client has not started this section'
                      : s.validatedAt ? `Validated ${dateTime(s.validatedAt)}` : s.submittedAt ? `Submitted ${dateTime(s.submittedAt)}` : 'Draft, not submitted'}
                </td>
                <td className="num">
                  {editable && s.status !== 'validated' && s.status !== 'waived' && (
                    <Button variant="ghost" size="small" onClick={() => { waive.reset(); setReason(''); setWaiving(s); }}>Mark not applicable</Button>
                  )}
                  {editable && s.status === 'waived' && (
                    <Button variant="ghost" size="small" busy={unwaive.isPending && unwaive.variables?.section === s.section} onClick={() => unwaive.mutate(s)}>Require again</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Modal open={!!waiving} onClose={() => setWaiving(null)} title={`Mark ${waiving?.title.toLowerCase() ?? ''} as not applicable`}
        footer={<><Button variant="secondary" onClick={() => setWaiving(null)}>Cancel</Button><Button disabled={reason.trim().length < 3} busy={waive.isPending} onClick={() => waiving && waive.mutate(waiving)}>Mark not applicable</Button></>}>
        <div className="stack">
          <p>The workspace can then be activated without this section. The client can no longer change it, and the reason is kept in the activity log.</p>
          <Field label="Why does this section not apply?" hint="For example: a new business with no sales history yet.">
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          </Field>
          {waive.error && <ErrorBanner error={waive.error} />}
        </div>
      </Modal>
    </Panel>
  );
}

type ImportResult = { sections: string[]; created: { ingredients: number; products: number; expenses: number; revenueMonths: number; salesLines?: number }; skipped: { section: string; item: string; reason: string }[] };

/** Spec 1.2: validated answers go into the workspace so nobody types them a second time. */
function ImportToWorkspace({ subs, businessId }: { subs: Submission[]; businessId: string }) {
  const qc = useQueryClient();
  const ready = subs.filter((s) => s.status === 'validated' && !s.imported_at);
  const imported = subs.filter((s) => s.imported_at);
  const run = useMutation({
    mutationFn: () => api<ImportResult>(`/v1/businesses/${businessId}/onboarding-import`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries(),
  });
  if (ready.length === 0 && imported.length === 0 && !run.data) return null;
  const r = run.data;
  return (
    <Panel title="Carry answers into the workspace">
      <div className="stack">
        <p className="muted" style={{ maxWidth: '68ch' }}>
          Creates ingredients, products with today’s selling price, monthly revenue and operating costs from the validated sections. Each section is carried over once.
          Anything that cannot be read safely is listed for you to enter by hand; nothing is guessed.
        </p>
        {ready.length > 0 ? (
          <div className="row">
            <Button busy={run.isPending} onClick={() => run.mutate()}>Carry over {ready.length} validated section{ready.length === 1 ? '' : 's'}</Button>
            <span className="small muted">{ready.map((s) => humanize(s.section)).join(', ')}</span>
          </div>
        ) : (
          !r && <p className="small muted">Carried over: {imported.map((s) => humanize(s.section)).join(', ')}.</p>
        )}
        <ErrorBanner error={run.error} />
        {r && (
          <Banner tone={r.skipped.length ? 'warn' : 'ok'}>
            Added {r.created.ingredients} ingredient{r.created.ingredients === 1 ? '' : 's'}, {r.created.products} product{r.created.products === 1 ? '' : 's'}, {r.created.revenueMonths} month{r.created.revenueMonths === 1 ? '' : 's'} of revenue, {r.created.salesLines ?? 0} product sales line{r.created.salesLines === 1 ? '' : 's'} and {r.created.expenses} expense line{r.created.expenses === 1 ? '' : 's'}.
            Products have no cost until their ingredients are added on the Recipes tab; expenses still need classifying on the Overhead tab.
            {r.skipped.length > 0 && (
              <>
                <div style={{ marginTop: 8 }}>Not carried over:</div>
                <ul>{r.skipped.map((s, i) => <li key={i}>{s.item}: {s.reason}</li>)}</ul>
              </>
            )}
          </Banner>
        )}
      </div>
    </Panel>
  );
}

function SectionReview({ s, title, businessId }: { s: Submission; title: string; businessId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [changes, setChanges] = useState('');
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['submissions', businessId] });
    qc.invalidateQueries({ queryKey: businessKey(businessId) });
  };
  const validate = useMutation({ mutationFn: () => api(`/v1/submissions/${s.id}/validate`, { method: 'POST' }), onSuccess: () => { toast(`${title} validated`); refresh(); } });
  const correct = useMutation({
    mutationFn: () => api(`/v1/submissions/${s.id}/request-correction`, { body: { requestedChanges: changes } }),
    onSuccess: (r: { emailDelivered?: boolean; sentTo?: string }) => {
      // U1: only say "emailed" when the email went out.
      toast(r.emailDelivered ? `Changes requested. ${r.sentTo ?? 'The client'} has been emailed.` : 'Changes requested. No email was sent: tell the client to open their onboarding link.', r.emailDelivered ? undefined : 'error');
      setAsking(false); setChanges(''); refresh();
    },
  });

  return (
    <Panel
      title={<div className="row"><h3>{title}</h3><Status value={s.status} label={s.status === 'waived' ? 'Not applicable' : undefined} /></div>}
      actions={s.status === 'submitted' && (
        <>
          <Button variant="secondary" size="small" onClick={() => setAsking(true)}>Request changes</Button>
          <Button size="small" busy={validate.isPending} onClick={() => validate.mutate()}>Validate</Button>
        </>
      )}
    >
      <div className="stack">
        <p className="muted small">
          {s.submitted_at ? `Submitted ${dateTime(s.submitted_at)}` : 'Saved as a draft, not submitted yet'}
          {s.validated_at && `. Validated ${dateTime(s.validated_at)}`}
        </p>
        {s.status === 'correction_requested' && s.requested_changes && <Banner tone="warn">You asked for: {s.requested_changes}</Banner>}
        <Payload payload={s.payload} />
        {validate.error && <ErrorBanner error={validate.error} />}
      </div>
      <Modal open={asking} onClose={() => setAsking(false)} title={`Request changes to ${title.toLowerCase()}`}
        footer={<><Button variant="secondary" onClick={() => setAsking(false)}>Cancel</Button><Button disabled={!changes.trim()} busy={correct.isPending} onClick={() => correct.mutate()}>Send request</Button></>}>
        <div className="stack">
          <Field label="What should the client change?" hint="The client sees this text exactly as written, in the form and in an email.">
            <Textarea value={changes} onChange={(e) => setChanges(e.target.value)} autoFocus />
          </Field>
          {correct.error && <ErrorBanner error={correct.error} />}
        </div>
      </Modal>
    </Panel>
  );
}

function Payload({ payload }: { payload: Record<string, unknown> }) {
  const entries = Object.entries(payload ?? {});
  if (entries.length === 0) return <p className="muted">No answers in this section.</p>;
  return (
    <div className="stack">
      {entries.map(([k, v]) =>
        Array.isArray(v) ? (
          <div key={k} className="stack-sm">
            <strong className="small">{humanize(k.replace(/([A-Z])/g, '_$1').toLowerCase())}</strong>
            {v.length === 0 ? <span className="muted small">None listed</span> : <ListTable rows={v as Record<string, unknown>[]} />}
          </div>
        ) : (
          <dl key={k} className="kv"><dt>{humanize(k.replace(/([A-Z])/g, '_$1').toLowerCase())}</dt><dd>{String(v ?? '') || '—'}</dd></dl>
        ),
      )}
    </div>
  );
}

function ListTable({ rows }: { rows: Record<string, unknown>[] }) {
  const cols = [...new Set(rows.flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : [])))];
  return (
    <div className="table-wrap panel">
      <table className="table">
        <thead><tr>{cols.map((c) => <th key={c}>{humanize(c.replace(/([A-Z])/g, '_$1').toLowerCase())}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c}>{String(r?.[c] ?? '')}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Documents({ docs, businessId, sections }: { docs: Doc[]; businessId: string; sections: SectionState[] }) {
  const { me } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const confirmStep = useConfirm();
  const fileRef = useRef<HTMLInputElement>(null);
  const [section, setSection] = useState('');
  const [showRemoved, setShowRemoved] = useState(false);
  // Staff uploads are internal unless shared (specs 1.2, 3.10).
  const [share, setShare] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['submissions', businessId] });
  const open = useMutation({
    mutationFn: (id: string) => api<{ url: string }>(`/v1/documents/${id}/download-url`),
    onSuccess: (r) => window.location.assign(r.url),
    onError: () => toast('Couldn’t open that file. Try again.', 'error'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/v1/documents/${id}/delete`, { method: 'POST' }),
    onSuccess: () => { toast('Document removed'); refresh(); },
  });
  // U7: a removed document can be brought back by the Super Admin.
  const restore = useMutation({
    mutationFn: (id: string) => api(`/v1/documents/${id}/restore`, { method: 'POST' }),
    onSuccess: () => { toast('Document restored'); refresh(); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not restore', 'error'),
  });
  const visibility = useMutation({
    mutationFn: ({ id, clientVisible }: { id: string; clientVisible: boolean }) =>
      api(`/v1/documents/${id}/visibility`, { method: 'POST', body: { clientVisible } }),
    onSuccess: (_r, v) => { toast(v.clientVisible ? 'Shared with the client' : 'Hidden from the client'); refresh(); },
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not change who can see it', 'error'),
  });
  // U9: staff add a file for the business, such as an invoice handed over in person.
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      if (section) form.append('section', section);
      if (share) form.append('clientVisible', 'true');
      form.append('file', file);
      return api(`/v1/businesses/${businessId}/documents`, { form });
    },
    onSuccess: () => {
      toast(share ? 'Document uploaded and shared with the client' : 'Document uploaded. Only staff can see it.');
      if (fileRef.current) fileRef.current.value = '';
      refresh();
    },
  });
  const superAdmin = can.superAdmin(me);
  const live = docs.filter((d) => !d.deleted_at);
  const removed = docs.filter((d) => d.deleted_at);
  const shown = showRemoved ? docs : live;
  const title = (sec: string | null) => (sec ? sections.find((x) => x.section === sec)?.title ?? humanize(sec) : null);
  const who = (t: string) => ({ onboarding: 'Client (onboarding)', client: 'Client', staff: 'Staff' } as Record<string, string>)[t] ?? humanize(t);
  return (
    <Panel
      title="Documents"
      actions={superAdmin && removed.length > 0 && (
        <label className="check small"><input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} /> Show removed ({removed.length})</label>
      )}
      flush
    >
      <div className="panel-body stack-sm">
        <div className="row">
          <Select aria-label="Section for the new document" value={section} onChange={(e) => setSection(e.target.value)} style={{ maxWidth: 240 }}>
            <option value="">No particular section</option>
            {sections.map((x) => <option key={x.section} value={x.section}>{x.title}</option>)}
          </Select>
          <input ref={fileRef} type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.csv,.xlsx" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); }} />
          <label className="check small"><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /> Share with the client</label>
          <Button variant="secondary" size="small" busy={upload.isPending} onClick={() => fileRef.current?.click()}>Upload a document</Button>
          <span className="small muted">PDF, image, CSV or Excel, up to 10 MB.</span>
        </div>
        {upload.error && <ErrorBanner error={upload.error} />}
      </div>
      {shown.length === 0 ? (
        <Empty title="No documents uploaded">Invoices, menus and price lists the client or the team uploads appear here.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>File</th><th>Section</th><th>From</th><th>Client can see</th><th className="num">Size</th><th>Uploaded</th><th /></tr></thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.id} style={d.deleted_at ? { opacity: 0.6 } : undefined}>
                  <td>{d.filename}{d.deleted_at && <> <Status value="removed" label={`Removed ${dateTime(d.deleted_at)}`} /></>}</td>
                  <td>{title(d.section) ?? <span className="muted">—</span>}</td>
                  <td className="small">{who(d.uploaded_by_type)}</td>
                  <td className="small">
                    {d.uploaded_by_type !== 'staff' ? 'Yes' : d.client_visible ? <Status value="shared" label="Shared" /> : <span className="muted">No, staff only</span>}
                  </td>
                  <td className="num">{Math.max(1, Math.round(Number(d.size) / 1024))} KB</td>
                  <td className="muted">{dateTime(d.created_at)}</td>
                  <td className="num">
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      {d.deleted_at ? (
                        superAdmin && <Button variant="ghost" size="small" busy={restore.isPending && restore.variables === d.id} onClick={() => restore.mutate(d.id)}>Restore</Button>
                      ) : (
                        <>
                          <Button variant="ghost" size="small" onClick={() => open.mutate(d.id)}>Open</Button>
                          {d.uploaded_by_type === 'staff' && (
                            <Button
                              variant="ghost"
                              size="small"
                              busy={visibility.isPending && visibility.variables?.id === d.id}
                              onClick={async () => {
                                if (!d.client_visible) {
                                  const ok = await confirmStep({
                                    title: `Share ${d.filename} with the client?`,
                                    body: 'It appears in their documents and they can download it. You can hide it again later, but they may already have a copy.',
                                    confirmLabel: 'Share',
                                  });
                                  if (!ok) return;
                                }
                                visibility.mutate({ id: d.id, clientVisible: !d.client_visible });
                              }}
                            >
                              {d.client_visible ? 'Hide from client' : 'Share'}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="small"
                            onClick={async () => {
                              const ok = await confirmStep({
                                title: `Remove ${d.filename}?`,
                                body: 'It disappears from this list and from the client’s documents. The Super Admin can restore it.',
                                confirmLabel: 'Remove',
                                tone: 'danger',
                              });
                              if (ok) remove.mutate(d.id);
                            }}
                          >
                            Remove
                          </Button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
