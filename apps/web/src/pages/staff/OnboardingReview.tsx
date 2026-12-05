import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { dateTime, humanize } from '../../lib/format';
import { Banner, Button, Empty, ErrorBanner, Field, Loading, Modal, Panel, Status, Textarea, useToast } from '../../components/ui';
import { businessKey, useWorkspace } from './BusinessWorkspace';

type Submission = { id: string; section: string; payload: Record<string, unknown>; status: string; requested_changes: string | null; submitted_at: string | null; validated_at: string | null; imported_at: string | null };
type Doc = { id: string; filename: string; mime: string; size: string; section: string | null; uploaded_by_type: string; created_at: string; deleted_at: string | null };

const SECTION_ORDER = ['business_profile', 'menu_products', 'ingredients_suppliers', 'operating_costs', 'sales_history'];

export function OnboardingReview() {
  const { business: b } = useWorkspace();
  const key = ['submissions', b.id];
  const q = useQuery({ queryKey: key, queryFn: () => api<{ submissions: Submission[]; documents: Doc[] }>(`/v1/businesses/${b.id}/submissions`) });

  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data) return <Loading />;
  const subs = [...q.data.submissions].sort((x, y) => SECTION_ORDER.indexOf(x.section) - SECTION_ORDER.indexOf(y.section));
  const validated = subs.filter((s) => s.status === 'validated').length;
  const waiting = subs.filter((s) => s.status === 'submitted').length;

  return (
    <div className="stack">
      {subs.length === 0 ? (
        <Panel>
          <Empty title="Nothing submitted yet">
            {b.workspace_status === 'pending' ? 'Send the client an onboarding link from the Overview tab. Their answers appear here as they submit each section.' : 'This business was activated without onboarding submissions.'}
          </Empty>
        </Panel>
      ) : (
        <Banner tone={waiting ? 'info' : validated === subs.length ? 'ok' : 'warn'}>
          {validated} of {SECTION_ORDER.length} sections validated{waiting ? `, ${waiting} waiting for your review` : ''}.
          {validated === SECTION_ORDER.length && b.workspace_status === 'pending' && ' Everything is validated, so you can activate the workspace from the Overview tab.'}
        </Banner>
      )}
      <ImportToWorkspace subs={subs} businessId={b.id} />
      {subs.map((s) => <SectionReview key={s.id} s={s} businessId={b.id} />)}
      <Documents docs={q.data.documents} businessId={b.id} />
    </div>
  );
}

type ImportResult = { sections: string[]; created: { ingredients: number; products: number; expenses: number; revenueMonths: number }; skipped: { section: string; item: string; reason: string }[] };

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
            Added {r.created.ingredients} ingredient{r.created.ingredients === 1 ? '' : 's'}, {r.created.products} product{r.created.products === 1 ? '' : 's'}, {r.created.revenueMonths} month{r.created.revenueMonths === 1 ? '' : 's'} of revenue and {r.created.expenses} expense line{r.created.expenses === 1 ? '' : 's'}.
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

function SectionReview({ s, businessId }: { s: Submission; businessId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [changes, setChanges] = useState('');
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['submissions', businessId] });
    qc.invalidateQueries({ queryKey: businessKey(businessId) });
  };
  const validate = useMutation({ mutationFn: () => api(`/v1/submissions/${s.id}/validate`, { method: 'POST' }), onSuccess: () => { toast(`${humanize(s.section)} validated`); refresh(); } });
  const correct = useMutation({
    mutationFn: () => api(`/v1/submissions/${s.id}/request-correction`, { body: { requestedChanges: changes } }),
    onSuccess: () => { toast('Changes requested. The client has been emailed.'); setAsking(false); setChanges(''); refresh(); },
  });

  return (
    <Panel
      title={<div className="row"><h3>{humanize(s.section)}</h3><Status value={s.status} /></div>}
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
      <Modal open={asking} onClose={() => setAsking(false)} title={`Request changes to ${humanize(s.section).toLowerCase()}`}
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

function Documents({ docs, businessId }: { docs: Doc[]; businessId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const open = useMutation({
    mutationFn: (id: string) => api<{ url: string }>(`/v1/documents/${id}/download-url`),
    onSuccess: (r) => window.location.assign(r.url),
    onError: () => toast('Couldn’t open that file. Try again.', 'error'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/v1/documents/${id}/delete`, { method: 'POST' }),
    onSuccess: () => { toast('Document removed'); qc.invalidateQueries({ queryKey: ['submissions', businessId] }); },
  });
  const live = docs.filter((d) => !d.deleted_at);
  return (
    <Panel title="Documents" flush>
      {live.length === 0 ? (
        <Empty title="No documents uploaded">Invoices, menus and price lists the client uploads during onboarding appear here.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>File</th><th>Section</th><th className="num">Size</th><th>Uploaded</th><th /></tr></thead>
            <tbody>
              {live.map((d) => (
                <tr key={d.id}>
                  <td>{d.filename}</td>
                  <td>{d.section ? humanize(d.section) : <span className="muted">—</span>}</td>
                  <td className="num">{Math.max(1, Math.round(Number(d.size) / 1024))} KB</td>
                  <td className="muted">{dateTime(d.created_at)}</td>
                  <td className="num">
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      <Button variant="ghost" size="small" onClick={() => open.mutate(d.id)}>Open</Button>
                      <Button variant="ghost" size="small" onClick={() => { if (confirm(`Remove ${d.filename}? It stays recoverable by an administrator.`)) remove.mutate(d.id); }}>Remove</Button>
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
