import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../../lib/api';
import { date } from '../../lib/format';
import { useAppConfig } from '../../lib/config';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, NumberInput, Panel, Select, Status, Textarea, useToast } from '../../components/ui';

type Col = { key: string; label: string; type?: 'text' | 'number' | 'month'; hint?: string };
type FormField =
  | { key: string; label: string; type: 'text' | 'textarea' | 'number'; hint?: string; required?: boolean }
  | { key: string; label: string; type: 'list'; columns: Col[]; hint?: string; required?: boolean };
type Form = { section: string; title: string; intro: string; fields: FormField[] };
type Submission = { id: string; section: string; payload: Record<string, unknown>; status: string; requested_changes: string | null; submitted_at: string | null };
type Doc = { id: string; filename: string; mime: string; size: number; section: string | null; created_at: string };
type FormsResponse = { businessName: string; forms: Form[]; submissions: Submission[]; documents: Doc[] };

type Row = Record<string, string>;
type Values = Record<string, string | Row[]>;

const TOKEN_KEY = 'egf.onboarding';
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.csv,.xlsx,.docx';
const MIME_OK = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const MAX_BYTES = 10 * 1024 * 1024;
// Browsers disagree about a file's type (Windows calls a .csv an Excel file, or gives no type),
// so the extension decides, and the upload is labelled with the type that extension means.
const TYPE_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const typeOf = (file: File) => TYPE_BY_EXT[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? (MIME_OK.has(file.type) ? file.type : null);

/** Take the token out of the address bar on first load so it is not left in history or screenshots. */
function useOnboardingToken(): string | null {
  return useMemo(() => {
    const url = new URL(window.location.href);
    // New links carry the token in the path (/onboard/<token>); older ones as ?token=.
    const inPath = /^\/onboard\/([\w-]{20,})\/?$/.exec(url.pathname)?.[1] ?? null;
    const fromUrl = inPath ?? url.searchParams.get('token');
    if (fromUrl) {
      try {
        sessionStorage.setItem(TOKEN_KEY, fromUrl);
      } catch {
        /* storage blocked: keep using the in-memory value */
      }
      url.searchParams.delete('token');
      window.history.replaceState(null, '', (inPath ? '/onboard' : url.pathname) + url.search + url.hash);
      return fromUrl;
    }
    try {
      return sessionStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  }, []);
}

function toValues(form: Form, payload: Record<string, unknown> | undefined): Values {
  const v: Values = {};
  for (const f of form.fields) {
    const raw = payload?.[f.key];
    if (f.type === 'list') {
      const rows = Array.isArray(raw) ? (raw as Record<string, unknown>[]).map((r) => Object.fromEntries(f.columns.map((c) => [c.key, r?.[c.key] == null ? '' : String(r[c.key])]))) : [];
      v[f.key] = rows.length ? rows : [emptyRow(f.columns)];
    } else {
      v[f.key] = raw == null ? '' : String(raw);
    }
  }
  return v;
}

const emptyRow = (cols: Col[]): Row => Object.fromEntries(cols.map((c) => [c.key, '']));

function toPayload(form: Form, v: Values): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of form.fields) {
    const val = v[f.key];
    if (f.type === 'list') out[f.key] = (val as Row[]).filter((r) => Object.values(r).some((x) => x.trim() !== ''));
    else out[f.key] = (val as string).trim();
  }
  return out;
}

export function Onboarding() {
  const token = useOnboardingToken();
  const config = useAppConfig();
  const q = useQuery({
    queryKey: ['onboarding', token],
    queryFn: () => api<FormsResponse>('/v1/onboarding/forms', { onboardingToken: token!, auth: false }),
    enabled: !!token,
    retry: false,
  });
  const [active, setActive] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  if (!token) return <LinkProblem reason="missing" />;
  if (q.error) {
    if (q.error instanceof ApiError && (q.error.status === 401 || q.error.status === 403)) {
      return <LinkProblem reason={q.error.status === 403 ? 'closed' : 'invalid'} />;
    }
    return <div className="public-wrap"><ErrorBanner error={q.error} /></div>;
  }
  if (!q.data) return <div className="public-wrap"><Loading /></div>;

  const { forms, submissions, documents, businessName } = q.data;
  const bySection = new Map(submissions.map((s) => [s.section, s]));
  const current = forms.find((f) => f.section === active) ?? forms[0]!;
  const done = forms.every((f) => ['submitted', 'validated'].includes(bySection.get(f.section)?.status ?? ''));
  const needsChanges = submissions.filter((s) => s.status === 'correction_requested');
  // Typed answers are never dropped silently when moving to another section or closing the page.
  const switchTo = (section: string) => {
    if (section === current.section) return;
    if (dirty && !window.confirm('You have changes in this section that are not saved. Leave without saving them?')) return;
    setDirty(false);
    setActive(section);
  };

  return (
    <div className="public-wrap stack">
      <header className="stack-sm">
        <h1>Onboarding for {businessName}</h1>
        <p className="muted" style={{ maxWidth: '62ch' }}>
          Fill in each section with what you know today. You can save a draft and come back with this same link. Your consultant reviews every section before your workspace opens.
        </p>
      </header>

      {done && needsChanges.length === 0 && (
        <Banner tone="ok">
          Every section has been sent. Your consultant will review it and may ask for changes here. When your workspace is ready, {config.data?.emailEnabled === false ? 'your consultant will give you a link to set your password' : 'you will get an email with a link to set your password'}.
        </Banner>
      )}
      {needsChanges.length > 0 && (
        <Banner tone="warn">
          Your consultant asked for changes in {needsChanges.length === 1 ? 'one section' : `${needsChanges.length} sections`}. Update and submit {needsChanges.length === 1 ? 'it' : 'them'} again.
        </Banner>
      )}

      <div className="row" style={{ alignItems: 'flex-start', gap: 24 }}>
        <nav className="panel steps" aria-label="Sections" style={{ flex: '0 0 250px', padding: 6, maxWidth: '100%' }}>
          {forms.map((f) => {
            const s = bySection.get(f.section);
            return (
              <button key={f.section} aria-current={f.section === current.section ? 'step' : undefined} onClick={() => switchTo(f.section)}>
                <span>{f.title}</span>
                <Status value={s?.status ?? 'pending'} label={s ? undefined : 'Not started'} />
              </button>
            );
          })}
        </nav>
        <div className="stack" style={{ flex: '1 1 420px', minWidth: 0 }}>
          <SectionForm key={current.section} token={token} form={current} submission={bySection.get(current.section)} onDirty={setDirty} />
          <Documents token={token} forms={forms} documents={documents} />
        </div>
      </div>
    </div>
  );
}

function SectionForm({ token, form, submission, onDirty }: { token: string; form: Form; submission?: Submission; onDirty: (dirty: boolean) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState<Values>(() => toValues(form, submission?.payload));
  const [saved, setSaved] = useState(() => JSON.stringify(toValues(form, submission?.payload)));
  const dirty = JSON.stringify(values) !== saved;
  useEffect(() => {
    onDirty(dirty);
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  const locked = submission?.status === 'validated';

  const save = useMutation({
    mutationFn: (submit: boolean) =>
      api(`/v1/onboarding/submissions/${form.section}`, { method: 'PUT', onboardingToken: token, auth: false, body: { payload: toPayload(form, values), submit } }),
    onSuccess: (_d, submit) => {
      toast(submit ? `${form.title} submitted` : 'Draft saved');
      setSaved(JSON.stringify(values));
      qc.invalidateQueries({ queryKey: ['onboarding', token] });
    },
  });

  const set = (key: string, v: string | Row[]) => setValues((prev) => ({ ...prev, [key]: v }));

  return (
    <Panel
      title={form.title}
      actions={<Status value={submission?.status ?? 'pending'} label={submission ? undefined : 'Not started'} />}
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(true);
        }}
      >
        <p className="muted">{form.intro}</p>
        <p className="muted small">You can save a draft at any time. To submit, fill in the parts marked required.</p>
        {submission?.status === 'correction_requested' && submission.requested_changes && (
          <Banner tone="warn">
            Changes requested by your consultant: {submission.requested_changes}
          </Banner>
        )}
        {locked && <Banner tone="ok">Your consultant has checked this section. It can no longer be changed here.</Banner>}

        <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
          {form.fields.map((f) =>
            f.type === 'list' ? (
              <ListField key={f.key} field={f} rows={values[f.key] as Row[]} onChange={(rows) => set(f.key, rows)} />
            ) : (
              <Field key={f.key} label={f.required ? `${f.label} (required)` : f.label} hint={f.hint}>
                {f.type === 'textarea' ? (
                  <Textarea value={values[f.key] as string} onChange={(e) => set(f.key, e.target.value)} />
                ) : f.type === 'number' ? (
                  <NumberInput value={values[f.key] as string} onChange={(v) => set(f.key, v)} />
                ) : (
                  <Input value={values[f.key] as string} onChange={(e) => set(f.key, e.target.value)} />
                )}
              </Field>
            ),
          )}
        </fieldset>

        {save.error && <Banner tone="error">{errorMessage(save.error)}</Banner>}
        {!locked && (
          <div className="row">
            <Button type="submit" busy={save.isPending && save.variables === true}>Submit section</Button>
            <Button variant="secondary" busy={save.isPending && save.variables === false} onClick={() => save.mutate(false)}>Save draft</Button>
            {submission?.submitted_at && <span className="muted small">Last submitted {date(submission.submitted_at)}</span>}
          </div>
        )}
      </form>
    </Panel>
  );
}

function ListField({ field, rows, onChange }: { field: Extract<FormField, { type: 'list' }>; rows: Row[]; onChange: (rows: Row[]) => void }) {
  const update = (i: number, key: string, v: string) => onChange(rows.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
  return (
    <div className="stack-sm">
      <div className="row-between">
        <h3 style={{ fontSize: 'var(--text-md)' }}>{field.label}{field.required && <span className="muted small"> (at least one row, or a file attached to this section)</span>}</h3>
        <span className="muted small">{rows.length} {rows.length === 1 ? 'row' : 'rows'}</span>
      </div>
      {field.hint && <p className="muted small">{field.hint}</p>}
      <div className="table-wrap panel">
        <table className="table">
          <thead>
            <tr>
              {field.columns.map((c) => (
                <th key={c.key} className={c.type === 'number' ? 'num' : undefined}>{c.label}</th>
              ))}
              <th aria-label="Row actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {field.columns.map((c) => (
                  <td key={c.key}>
                    {c.type === 'number' ? (
                      <NumberInput aria-label={`${c.label}, row ${i + 1}`} value={r[c.key] ?? ''} onChange={(v) => update(i, c.key, v)} />
                    ) : (
                      <Input
                        aria-label={`${c.label}, row ${i + 1}`}
                        type={c.type === 'month' ? 'month' : 'text'}
                        placeholder={c.hint}
                        value={r[c.key] ?? ''}
                        onChange={(e) => update(i, c.key, e.target.value)}
                      />
                    )}
                  </td>
                ))}
                <td>
                  <Button variant="ghost" size="small" aria-label={`Remove row ${i + 1}`} onClick={() => onChange(rows.length > 1 ? rows.filter((_, j) => j !== i) : [emptyRow(field.columns)])}>
                    Remove
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <Button variant="secondary" size="small" onClick={() => onChange([...rows, emptyRow(field.columns)])}>Add row</Button>
      </div>
    </div>
  );
}

function Documents({ token, forms, documents }: { token: string; forms: Form[]; documents: Doc[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [section, setSection] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      if (section) form.append('section', section);
      form.append('file', file);
      return api('/v1/onboarding/documents', { form, onboardingToken: token, auth: false });
    },
    onSuccess: () => {
      toast('Document uploaded');
      if (fileRef.current) fileRef.current.value = '';
      qc.invalidateQueries({ queryKey: ['onboarding', token] });
    },
  });

  const onPick = () => {
    setProblem(null);
    const file = fileRef.current?.files?.[0];
    if (!file) return setProblem('Choose a file first.');
    if (file.size > MAX_BYTES) return setProblem('This file is larger than 10 MB. Save a smaller copy or split it, then try again.');
    const type = typeOf(file);
    if (!type) return setProblem('Upload a PDF, PNG, JPG, CSV, Excel (.xlsx) or Word (.docx) file.');
    upload.mutate(file.type === type ? file : new File([file], file.name, { type }));
  };

  const titleOf = (s: string | null) => forms.find((f) => f.section === s)?.title ?? 'General';

  return (
    <Panel title="Supporting documents">
      <div className="stack">
        <p className="muted">Invoices, price lists, menus or sales records help your consultant check the numbers. PDF, images, CSV, Excel or Word, up to 10 MB each.</p>
        <div className="grid-form">
          <Field label="File">
            <input ref={fileRef} type="file" accept={ACCEPT} className="input" />
          </Field>
          <Field label="Relates to">
            <Select value={section} onChange={(e) => setSection(e.target.value)}>
              <option value="">General</option>
              {forms.map((f) => <option key={f.section} value={f.section}>{f.title}</option>)}
            </Select>
          </Field>
        </div>
        {(problem || upload.error) && <Banner tone="error">{problem ?? errorMessage(upload.error)}</Banner>}
        <div>
          <Button variant="secondary" busy={upload.isPending} onClick={onPick}>Upload document</Button>
        </div>
        {documents.length === 0 ? (
          <Empty title="No documents yet">Uploads are optional, but they speed up the review.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>File</th><th>Relates to</th><th className="num">Size</th><th>Uploaded</th></tr>
              </thead>
              <tbody>
                {documents.map((d) => (
                  <tr key={d.id}>
                    <td>{d.filename}</td>
                    <td>{titleOf(d.section)}</td>
                    <td className="num">{formatSize(d.size)}</td>
                    <td>{date(d.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Panel>
  );
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function LinkProblem({ reason }: { reason: 'missing' | 'invalid' | 'closed' }) {
  useEffect(() => {
    if (reason !== 'closed') return;
    try {
      sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /* ignore */
    }
  }, [reason]);
  const text = {
    missing: 'Each business has its own onboarding link. Open the link Ellen Great sent you, or ask your consultant to send a new one.',
    invalid: 'This onboarding link has expired or been replaced by a newer one. Ask your consultant to send you a new link.',
    closed: 'Onboarding for this business is finished and your workspace is open. Sign in with the email and password you set up instead.',
  }[reason];
  return (
    <div className="public-wrap">
      <div className="panel">
        <div className="panel-body stack">
          <h1>{reason === 'closed' ? 'Onboarding is complete' : reason === 'missing' ? 'Open your onboarding link' : 'This link does not work'}</h1>
          <p style={{ maxWidth: '60ch' }}>{text}</p>
          {reason === 'closed' && (
            <div><a className="btn" href="/login">Go to sign in</a></div>
          )}
        </div>
      </div>
    </div>
  );
}
