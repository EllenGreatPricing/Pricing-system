import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { dateTime, humanize } from '../../lib/format';
import { Pencil } from 'lucide-react';
import { can } from '../../lib/scope';
import { useConfirm } from '../../components/Confirm';
import { Banner, Button, Empty, ErrorBanner, Field, Loading, Modal, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { businessKey, useWorkspace } from './BusinessWorkspace';
import { Answers, ReviewNotes, type OnboardingForm, type ReviewNote } from './OnboardingAnswers';
import { SectionEditor, syncSummary, type SyncResult } from './OnboardingEdit';
import { str, type Ctx, type Form, type RefOption, type RefSource, type Row } from '../public/onboarding/model';

type Submission = { id: string; section: string; row_version: number; payload: Record<string, unknown>; status: string; requested_changes: string | null; submitted_at: string | null; validated_at: string | null; imported_at: string | null };
type Doc = { id: string; filename: string; mime: string; size: string; section: string | null; uploaded_by_type: string; client_visible: boolean; created_at: string; deleted_at: string | null; deleted_by: string | null };
/** Where each section's records are read in the costing modules. */
const MODULE: Record<string, { tab: string; label: string }> = {
  business_profile: { tab: '', label: 'Overview' }, ingredients: { tab: 'ingredients', label: 'Ingredients' }, ingredient_yield: { tab: 'ingredients', label: 'Ingredients' },
  packaging: { tab: 'recipes', label: 'Recipes & pricing' }, recipes: { tab: 'recipes', label: 'Recipes & pricing' }, direct_costs: { tab: 'recipes', label: 'Recipes & pricing' },
  operating_costs: { tab: 'overhead', label: 'Overhead' }, sales_history: { tab: 'sales', label: 'Sales' }, projected_figures: { tab: 'overhead', label: 'Overhead' },
};
type SyncState = Record<string, { connected: number; notes: ReviewNote[] }>;
type SectionState = {
  section: string; title: string; status: string; submissionId: string | null; submittedAt: string | null; validatedAt: string | null;
  requestedChanges: string | null; waivedReason: string | null; waivedAt: string | null; importedAt: string | null;
};

export function OnboardingReview() {
  const { business: b, me } = useWorkspace();
  const key = ['submissions', b.id];
  const q = useQuery({ queryKey: key, queryFn: () => api<{
    submissions: Submission[]; sections: SectionState[]; documents: Doc[]; forms: OnboardingForm[]; reviewNotes: Record<string, ReviewNote[]>;
    refs: Record<RefSource, RefOption[]>; regions: Record<string, string[]>; prefill: Record<string, Record<string, unknown>>; sync: SyncState;
  }>(`/v1/businesses/${b.id}/submissions`) });
  // A costing module sends the team here to add or change a record: ?edit=ingredients opens that section.
  const [params, setParams] = useSearchParams();
  const asked = params.get('edit');
  // The section whose answers are open for the team to change. One at a time.
  const [editing, setEditing] = useState<string | null>(null);
  const unsaved = useRef(false);
  useEffect(() => {
    if (!asked || !q.data) return;
    const st = q.data.sections.find((x) => x.section === asked);
    if (st && st.status !== 'waived' && can.has(me, 'onboarding.manage')) setEditing(asked);
    setParams((p) => { p.delete('edit'); return p; }, { replace: true });
  }, [asked, !!q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (editing) requestAnimationFrame(() => document.getElementById(`onb-section-${editing}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  }, [editing]);

  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data) return <Loading />;
  // F2/U3: every section of the form, started or not, in form order.
  const sections = q.data.sections;
  const subs = sections.map((st) => q.data.submissions.find((s) => s.section === st.section)).filter((s): s is Submission => !!s);
  const done = sections.filter((s) => s.status === 'validated' || s.status === 'waived').length;
  const waiting = sections.filter((s) => s.status === 'submitted').length;
  const open = sections.filter((s) => s.status !== 'validated' && s.status !== 'waived');
  const mayEdit = can.has(me, 'onboarding.manage');
  /** The team can add to or change a section at any time, unless it is marked not applicable. */
  const editable = (st: SectionState) => mayEdit && st.status !== 'waived';
  const startEdit = (section: string) => {
    if (editing && editing !== section && unsaved.current && !window.confirm('Another section has changes that are not saved. Leave it without saving?')) return;
    setEditing(section);
  };
  const forms = q.data.forms as unknown as Form[];
  const payloadOf = (section: string) => q.data.submissions.find((s) => s.section === section)?.payload;
  // What the client's form draws on, for the team: the client's own records and the entries of their other sections.
  const ctx: Ctx = {
    token: '', staff: true, forms, regions: q.data.regions,
    options: (source) => q.data.refs[source] ?? [],
    entries: (sec, field) => { const rows = payloadOf(sec)?.[field]; return Array.isArray(rows) ? (rows as Row[]) : []; },
    refs: (from) => {
      const rows = payloadOf(from.section)?.[from.field];
      return Array.isArray(rows) ? [...new Set(rows.map((r) => str((r as Record<string, unknown>)?.[from.column]).trim()).filter(Boolean))] : [];
    },
  };

  return (
    <div className="stack">
      <Banner tone={waiting ? 'info' : open.length === 0 ? 'ok' : 'warn'}>
        {done} of {sections.length} sections validated or marked not applicable{waiting ? `, ${waiting} waiting for your review` : ''}.
        {open.length === 0
          ? b.workspace_status === 'pending' && ' Everything is done, so the workspace can be activated from the Overview tab.'
          : b.workspace_status === 'pending' && ` Before activation: ${open.map((s) => s.title).join(', ')}.`}
      </Banner>
      <SectionList sections={sections} businessId={b.id} editable={b.workspace_status === 'pending'} onEdit={(st) => (editable(st) ? () => startEdit(st.section) : undefined)} />
      <ModulesPanel sections={sections} sync={q.data.sync} businessId={b.id} mayRun={mayEdit} />
      {sections.map((st) => {
        const s = subs.find((x) => x.section === st.section);
        const form = forms.find((f) => f.section === st.section);
        const editor = editing === st.section && form
          ? <SectionEditor key={st.section} businessId={b.id} form={form} submission={s} prefill={q.data.prefill[st.section]} ctx={ctx} onDone={() => setEditing(null)} onDirty={(d) => { unsaved.current = d; }} />
          : null;
        // A section nobody has started has nothing to show until the team begins it for the client.
        if (!s && !editor) return null;
        return (
          <div key={st.section} id={`onb-section-${st.section}`} style={{ scrollMarginTop: 88 }}>
            {s ? (
              <SectionReview s={s} title={st.title} businessId={b.id} form={q.data.forms.find((f) => f.section === s.section)} notes={q.data.reviewNotes[s.section]}
                editor={editor} onEdit={editable(st) ? () => startEdit(st.section) : undefined} sync={q.data.sync[st.section]} linked={!!st.importedAt} />
            ) : (
              <Panel title={<div className="row"><h3>{st.title}</h3><Status value="not_started" /></div>}>{editor}</Panel>
            )}
          </div>
        );
      })}
      <History businessId={b.id} forms={q.data.forms} />
      <Documents docs={q.data.documents} businessId={b.id} sections={sections} />
    </div>
  );
}

/** Every section at a glance, with "not applicable" for a section this business has nothing for (F2). */
function SectionList({ sections, businessId, editable, onEdit }: { sections: SectionState[]; businessId: string; editable: boolean; onEdit: (s: SectionState) => (() => void) | undefined }) {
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
                  {onEdit(s) && <Button variant="ghost" size="small" onClick={onEdit(s)}>{s.status === 'not_started' ? 'Enter information' : 'Add or edit'}</Button>}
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

/**
 * Onboarding is where this business's information is entered; the costing modules read it.
 * What is submitted or saved here reaches them by itself. This says where that stands.
 */
function ModulesPanel({ sections, sync, businessId, mayRun }: { sections: SectionState[]; sync: SyncState; businessId: string; mayRun: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const run = useMutation({
    mutationFn: () => api<SyncResult>(`/v1/businesses/${businessId}/onboarding-import`, { method: 'POST' }),
    onSuccess: (r) => { toast(syncSummary(r) || 'The modules are up to date'); qc.invalidateQueries(); },
  });
  const linked = sections.filter((s) => s.importedAt && s.status !== 'waived');
  if (linked.length === 0) return null;
  const notes = linked.flatMap((s) => (sync[s.section]?.notes ?? []).map((n) => ({ ...n, title: s.title })));
  const base = `/staff/businesses/${businessId}`;
  return (
    <Panel title="In the costing modules" actions={mayRun && <Button variant="secondary" size="small" busy={run.isPending} onClick={() => run.mutate()}>Update the modules</Button>}>
      <div className="stack">
        <p className="muted" style={{ maxWidth: '70ch' }}>
          Information submitted by the client, or added and changed here by the team, is passed to the costing modules as soon as it is saved. Each record is kept once:
          to add or correct an ingredient, recipe, packaging item or expense, edit its section here.
        </p>
        <ul className="plain-list">
          {linked.map((s) => {
            const m = MODULE[s.section]!;
            const n = sync[s.section]?.connected ?? 0;
            return (
              <li key={s.section} className="row" style={{ gap: 8 }}>
                <strong>{s.title}</strong>
                <span className="muted small">
                  {s.section === 'business_profile' ? 'on the business record' : `${n} record${n === 1 ? '' : 's'}`}
                  {(sync[s.section]?.notes.length ?? 0) > 0 && `, ${sync[s.section]!.notes.length} to look at`}
                </span>
                <Link className="small" to={m.tab ? `${base}/${m.tab}` : base}>Open {m.label}</Link>
              </li>
            );
          })}
        </ul>
        <ErrorBanner error={run.error} />
        {run.data?.failed && <Banner tone="error">{run.data.failed}</Banner>}
        {notes.length > 0 && (
          <Banner tone="warn">
            Not in the modules as they stand. Correct the entry in its section and it follows:
            <ul>{notes.map((n, i) => <li key={i}><strong>{n.title}, {n.item}:</strong> {n.note}</li>)}</ul>
          </Banner>
        )}
      </div>
    </Panel>
  );
}

const ACTION: Record<string, string> = {
  submitted: 'Submitted', corrected: 'Sent again after a request for changes', changed: 'Changed by the client', team_edit: 'Changed by the team',
  validated: 'Validated', changes_requested: 'Changes requested', waived: 'Marked not applicable', required_again: 'Required again',
};
type Version = { id: string; section: string; title: string; action: string; actor_type: string; actor_name: string | null; status: string; changes: string[]; created_at: string };

/** Earlier submissions and changes: every version kept of each section, who made it, when, and what changed. */
function History({ businessId, forms }: { businessId: string; forms: OnboardingForm[] }) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState('');
  const [viewing, setViewing] = useState<Version | null>(null);
  const list = useQuery({ queryKey: ['submissions', businessId, 'history'], enabled: open, queryFn: () => api<{ items: Version[] }>(`/v1/businesses/${businessId}/onboarding-history`) });
  const one = useQuery({ queryKey: ['submissions', businessId, 'history', viewing?.id], enabled: !!viewing, queryFn: () => api<Version & { payload: Record<string, unknown> }>(`/v1/businesses/${businessId}/onboarding-history/${viewing!.id}`) });
  const items = (list.data?.items ?? []).filter((v) => !section || v.section === section);
  const who = (v: Version) => (v.actor_type === 'staff' ? v.actor_name ?? 'The team' : 'The client');
  return (
    <Panel title="Earlier submissions and changes" actions={<Button variant="ghost" size="small" onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Show'}</Button>} flush={open}>
      {!open ? <p className="muted small">Every version of each section: who submitted or changed it, when, and what changed.</p> : (
        <>
          <div className="filters">
            <Select value={section} onChange={(e) => setSection(e.target.value)} aria-label="Section">
              <option value="">All sections</option>
              {forms.map((f) => <option key={f.section} value={f.section}>{f.title}</option>)}
            </Select>
          </div>
          <ErrorBanner error={list.error} />
          {!list.data ? <div className="panel-body"><Loading /></div> : items.length === 0 ? <Empty title="Nothing recorded yet">A version is kept each time a section is submitted, changed, validated or sent back.</Empty> : (
            <div className="table-wrap">
              <table className="table cards">
                <thead><tr><th>When</th><th>Section</th><th>What happened</th><th>By</th><th>What changed</th><th /></tr></thead>
                <tbody>
                  {items.map((v) => (
                    <tr key={v.id}>
                      <td className="small" data-label="When">{dateTime(v.created_at)}</td>
                      <td data-label="Section">{v.title}</td>
                      <td data-label="What happened">{ACTION[v.action] ?? humanize(v.action)}</td>
                      <td data-label="By">{who(v)}</td>
                      <td className="small" data-label="What changed">
                        {v.changes.length === 0 ? <span className="muted">—</span> : <ul className="plain-list">{v.changes.slice(0, 6).map((c, i) => <li key={i}>{c}</li>)}{v.changes.length > 6 && <li className="muted">and {v.changes.length - 6} more</li>}</ul>}
                      </td>
                      <td className="num"><Button variant="ghost" size="small" onClick={() => setViewing(v)}>View answers</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <Modal open={!!viewing} onClose={() => setViewing(null)} wide title={viewing ? `${viewing.title}, as at ${dateTime(viewing.created_at)}` : ''}
        footer={<Button variant="secondary" onClick={() => setViewing(null)}>Close</Button>}>
        {viewing && (
          <div className="stack">
            <p className="muted small">{ACTION[viewing.action] ?? humanize(viewing.action)} by {who(viewing)}. These are the answers as they were then; the current ones are on the page behind.</p>
            {viewing.changes.length > 0 && <ul className="small">{viewing.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>}
            <ErrorBanner error={one.error} />
            {!one.data ? <Loading /> : <Answers form={forms.find((f) => f.section === viewing.section)} payload={one.data.payload} />}
          </div>
        )}
      </Modal>
    </Panel>
  );
}

function SectionReview({ s, title, businessId, form, notes, editor, onEdit, sync, linked }: {
  s: Submission; title: string; businessId: string; form?: OnboardingForm; notes?: ReviewNote[];
  /** The section's form, open for the team to change the answers. Shown in place of the answers. */
  editor: React.ReactNode; onEdit?: () => void;
  /** How this section stands in its costing module. */
  sync?: SyncState[string]; linked: boolean;
}) {
  const module = MODULE[s.section];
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
      actions={!editor && (onEdit || s.status === 'submitted') && (
        <>
          {onEdit && <Button variant="ghost" size="small" onClick={onEdit}><Pencil aria-hidden />Add or edit</Button>}
          {s.status === 'submitted' && (
            <>
              <Button variant="secondary" size="small" onClick={() => setAsking(true)}>Request changes</Button>
              <Button size="small" busy={validate.isPending} onClick={() => validate.mutate()}>Validate</Button>
            </>
          )}
        </>
      )}
    >
      <div className="stack">
        <p className="muted small">
          {s.submitted_at ? `Submitted ${dateTime(s.submitted_at)}` : 'Saved as a draft, not submitted yet'}
          {s.validated_at && `. Validated ${dateTime(s.validated_at)}`}
          {linked && module && s.status !== 'waived' && (
            <>. {s.section === 'business_profile' ? 'On the business record' : `${sync?.connected ?? 0} record${sync?.connected === 1 ? '' : 's'} in the costing modules`}: <Link to={module.tab ? `/staff/businesses/${businessId}/${module.tab}` : `/staff/businesses/${businessId}`}>open {module.label}</Link></>
          )}
        </p>
        {!editor && linked && (sync?.notes.length ?? 0) > 0 && (
          <Banner tone="warn">
            Not in {module?.label ?? 'the modules'} as they stand:
            <ul>{sync!.notes.map((n, i) => <li key={i}><strong>{n.item}:</strong> {n.note}</li>)}</ul>
          </Banner>
        )}
        {s.status === 'correction_requested' && s.requested_changes && <Banner tone="warn">You asked for: {s.requested_changes}</Banner>}
        {s.status !== 'validated' && s.status !== 'waived' && !editor && <ReviewNotes notes={notes} />}
        {editor ?? <Answers form={form} payload={s.payload} />}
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
