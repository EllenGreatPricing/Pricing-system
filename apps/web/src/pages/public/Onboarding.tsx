import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../../lib/api';
import { date, plain, setCurrency, sym } from '../../lib/format';
import { useAppConfig } from '../../lib/config';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, NumberInput, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { Combobox, MultiSelect, type Choice } from '../../components/Pickers';

// The form is drawn from the definition the API sends (apps/api/src/lib/onboarding-forms.ts).
type Col = {
  key: string; label: string; type?: 'text' | 'number' | 'month' | 'textarea' | 'select' | 'ref';
  options?: Choice[]; other?: boolean; from?: { section: string; field: string; column: string };
  hint?: string; required?: boolean; positive?: boolean; money?: boolean; unique?: boolean; when?: { key: string; in: string[] };
};
type FormField = {
  key: string; label: string; type: 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'region' | 'list';
  options?: Choice[]; other?: boolean; otherOptions?: Choice[]; searchable?: boolean; hint?: string; required?: boolean;
  countryKey?: string; columns?: Col[]; layout?: 'items'; itemName?: string; summary?: string[];
};
type Form = { section: string; title: string; intro: string; note?: string; fields: FormField[] };
type Submission = { id: string; section: string; payload: Record<string, unknown>; status: string; requested_changes: string | null; submitted_at: string | null };
type Doc = { id: string; filename: string; mime: string; size: number; section: string | null; created_at: string };
type OnRecord = { businessName: string; clientName: string | null; contactEmail: string | null; contactPhone: string | null; businessCode: string | null };
type FormsResponse = {
  businessName: string; business: OnRecord; currency: string; prefill: Record<string, Record<string, unknown>>; regions: Record<string, string[]>;
  forms: Form[]; submissions: Submission[]; documents: Doc[];
};

type Row = Record<string, string>;
type Values = Record<string, string | string[] | Row[]>;
/** What a field needs from outside itself: the states of a country, and the rows of another section. */
type Ctx = { regions: Record<string, string[]>; refs: (from: NonNullable<Col['from']>) => string[] };

const OTHER = 'Other';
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

const str = (v: unknown) => (v == null ? '' : String(v));
/** A column or field label, with the costing currency's symbol where it is an amount of money. */
const labelOf = (c: { label: string; money?: boolean }) => (c.money ? `${c.label} (${sym()})` : c.label);

/**
 * A choice as the form holds it. An answer that is not on the list (typed before the list
 * existed, or carried from the business record) becomes "Other" with that text.
 */
function readChoice(def: { options?: Choice[]; other?: boolean }, raw: unknown, rawOther: unknown): { value: string; other: string } {
  const v = str(raw);
  if (v && def.other && v !== OTHER && !def.options?.some((o) => o.value === v)) return { value: OTHER, other: v };
  return { value: v, other: str(rawOther) };
}

const emptyRow = (cols: Col[]): Row => Object.fromEntries(cols.flatMap((c) => (c.other ? [[c.key, ''], [`${c.key}Other`, '']] : [[c.key, '']])));

function toRow(cols: Col[], raw: Record<string, unknown> | null | undefined): Row {
  const row = emptyRow(cols);
  for (const c of cols) {
    if (c.type === 'select') {
      const choice = readChoice(c, raw?.[c.key], raw?.[`${c.key}Other`]);
      row[c.key] = choice.value;
      if (c.other) row[`${c.key}Other`] = choice.other;
    } else row[c.key] = str(raw?.[c.key]);
  }
  return row;
}

function toValues(form: Form, payload: Record<string, unknown> | undefined): Values {
  const v: Values = {};
  for (const f of form.fields) {
    const raw = payload?.[f.key];
    if (f.type === 'list') {
      const rows = Array.isArray(raw) ? (raw as Record<string, unknown>[]).map((r) => toRow(f.columns!, r)) : [];
      // A plain table always shows one row to type into; an item list starts empty.
      v[f.key] = rows.length || f.layout === 'items' ? rows : [emptyRow(f.columns!)];
    } else if (f.type === 'multiselect') {
      v[f.key] = Array.isArray(raw) ? raw.map(str).filter(Boolean) : [];
      if (f.other) v[`${f.key}Other`] = str(payload?.[`${f.key}Other`]);
    } else if (f.type === 'select') {
      const choice = readChoice(f, raw, payload?.[`${f.key}Other`]);
      v[f.key] = choice.value;
      if (f.other) v[`${f.key}Other`] = choice.other;
    } else {
      v[f.key] = str(raw);
    }
  }
  return v;
}

function toPayload(form: Form, v: Values): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(v)) {
    if (typeof val === 'string') out[key] = val.trim();
    else if (form.fields.some((f) => f.key === key && f.type === 'list')) out[key] = (val as Row[]).filter((r) => Object.values(r).some((x) => x.trim() !== ''));
    else out[key] = val;
  }
  return out;
}

const statusLabel = (s: Submission | undefined) => (!s ? 'Not started' : s.status === 'pending' ? 'Draft' : s.status === 'waived' ? 'Not needed' : undefined);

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

  const { forms, submissions, documents, businessName, business, prefill, regions } = q.data;
  // Every price in the form is labelled in the costing currency the client chose (or the one on record).
  setCurrency(q.data.currency);
  const bySection = new Map(submissions.map((s) => [s.section, s]));
  const current = forms.find((f) => f.section === active) ?? forms[0]!;
  const done = forms.every((f) => ['submitted', 'validated', 'waived'].includes(bySection.get(f.section)?.status ?? ''));
  const needsChanges = submissions.filter((s) => s.status === 'correction_requested');
  // Typed answers are never dropped silently when moving to another section or closing the page.
  const switchTo = (section: string) => {
    if (section === current.section) return;
    if (dirty && !window.confirm('You have changes in this section that are not saved. Leave without saving them?')) return;
    setDirty(false);
    setActive(section);
  };
  const ctx: Ctx = {
    regions,
    refs: (from) => {
      const rows = bySection.get(from.section)?.payload?.[from.field];
      return Array.isArray(rows) ? [...new Set(rows.map((r) => str((r as Record<string, unknown>)?.[from.column]).trim()).filter(Boolean))] : [];
    },
  };

  return (
    <div className="public-wrap stack">
      <header className="stack-sm">
        <h1>Onboarding for {businessName}</h1>
        <p className="muted" style={{ maxWidth: '62ch' }}>
          Fill in each section with what you know today. Your progress is saved, so you can stop and come back with this same link. Your consultant reviews every section before your workspace opens.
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
        <nav className="panel steps" aria-label="Sections" style={{ flex: '0 0 280px', padding: 6, maxWidth: '100%' }}>
          {forms.map((f) => {
            const s = bySection.get(f.section);
            return (
              <button key={f.section} aria-current={f.section === current.section ? 'step' : undefined} onClick={() => switchTo(f.section)}>
                <span>{f.title}</span>
                <Status value={s?.status ?? 'pending'} label={statusLabel(s)} />
              </button>
            );
          })}
        </nav>
        <div className="stack" style={{ flex: '1 1 420px', minWidth: 0 }}>
          <SectionForm
            key={current.section} token={token} form={current} submission={bySection.get(current.section)} prefill={prefill[current.section]}
            onRecord={current.section === 'business_profile' ? business : undefined} ctx={ctx} onDirty={setDirty}
            next={forms[forms.indexOf(current) + 1]} onNext={(section) => { setDirty(false); setActive(section); window.scrollTo({ top: 0 }); }}
          />
          <Documents token={token} forms={forms} documents={documents} />
        </div>
      </div>
    </div>
  );
}

function SectionForm({ token, form, submission, prefill, onRecord, ctx, onDirty, next, onNext }: {
  token: string; form: Form; submission?: Submission; prefill?: Record<string, unknown>; onRecord?: OnRecord; ctx: Ctx;
  onDirty: (dirty: boolean) => void; next?: Form; onNext: (section: string) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  // Nothing saved yet: start from what the business record already holds.
  const [values, setValues] = useState<Values>(() => toValues(form, submission?.payload ?? prefill));
  const [saved, setSaved] = useState(() => JSON.stringify(toValues(form, submission?.payload ?? prefill)));
  // An entry being typed in an item list that has not been added to the list yet.
  const [pending, setPending] = useState<string | null>(null);
  const dirty = JSON.stringify(values) !== saved || !!pending;
  useEffect(() => {
    onDirty(dirty);
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  const status = submission?.status;
  const locked = status === 'validated' || status === 'waived';
  const [justSubmitted, setJustSubmitted] = useState(false);

  const save = useMutation({
    // One at a time, in the order they were asked for: a later save never lands before an earlier one.
    scope: { id: `onboarding-${form.section}` },
    mutationFn: (v: { submit: boolean; values: Values; quiet?: boolean }) =>
      api(`/v1/onboarding/submissions/${form.section}`, { method: 'PUT', onboardingToken: token, auth: false, body: { payload: toPayload(form, v.values), submit: v.submit } }),
    onSuccess: (_d, v) => {
      if (!v.quiet) toast(v.submit ? `${form.title} submitted` : 'Draft saved');
      setSaved(JSON.stringify(v.values));
      setJustSubmitted(v.submit);
      qc.invalidateQueries({ queryKey: ['onboarding', token] });
    },
  });

  const set = (key: string, v: string | string[] | Row[]) => setValues((prev) => ({ ...prev, [key]: v }));
  /**
   * An entry added to, changed in or removed from a list is saved straight away, so a long list
   * is never lost. A section already sent to the consultant is not quietly changed: the client
   * submits it again.
   */
  const setList = (key: string, rows: Row[]) => {
    const nextValues = { ...values, [key]: rows };
    setValues(nextValues);
    if (status !== 'submitted') save.mutate({ submit: false, values: nextValues, quiet: true });
  };

  return (
    <Panel title={form.title} actions={<Status value={status ?? 'pending'} label={statusLabel(submission)} />}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!pending) save.mutate({ submit: true, values }); }}>
        <p className="muted" style={{ maxWidth: '68ch' }}>{form.intro}</p>
        {form.note && <Banner tone="info">{form.note}</Banner>}
        {status === 'correction_requested' && submission?.requested_changes && (
          <Banner tone="warn">
            Changes requested by your consultant: {submission.requested_changes}
          </Banner>
        )}
        {status === 'validated' && <Banner tone="ok">Your consultant has checked this section. It can no longer be changed here.</Banner>}
        {status === 'waived' && <Banner tone="info">Your consultant has marked this section as not needed for your business.</Banner>}
        {onRecord && <AlreadyOnRecord b={onRecord} />}

        <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }} className="stack">
          {form.fields.map((f) =>
            f.type === 'list' && f.layout === 'items' ? (
              <ItemsField key={f.key} field={f} rows={values[f.key] as Row[]} onChange={(rows) => setList(f.key, rows)} onPending={setPending} ctx={ctx} locked={locked} />
            ) : f.type === 'list' ? (
              <ListField key={f.key} field={f} rows={values[f.key] as Row[]} onChange={(rows) => set(f.key, rows)} />
            ) : (
              <ScalarField key={f.key} field={f} values={values} set={set} ctx={ctx} locked={locked} />
            ),
          )}
        </fieldset>

        {save.error && <Banner tone="error">{errorMessage(save.error)}</Banner>}
        {pending && <Banner tone="warn">You have started {pending} that is not in the list yet. Add it to the list, or cancel it, before you submit.</Banner>}
        {status === 'submitted' && dirty && !pending && <Banner tone="warn">You have changed this section since you submitted it. Submit it again to send the changes.</Banner>}
        {!locked && (
          <div className="row">
            <Button type="submit" disabled={!!pending} busy={save.isPending && save.variables?.submit === true}>
              {status === 'submitted' || status === 'correction_requested' ? 'Submit again' : 'Submit section'}
            </Button>
            <Button variant="secondary" busy={save.isPending && save.variables?.submit === false && !save.variables.quiet} onClick={() => save.mutate({ submit: false, values })}>Save draft</Button>
            {justSubmitted && !dirty && next && <Button variant="ghost" onClick={() => onNext(next.section)}>Next: {next.title}</Button>}
            {submission?.submitted_at && <span className="muted small">Last submitted {date(submission.submitted_at)}</span>}
          </div>
        )}
        {!locked && <p className="muted small">Save a draft at any time and come back later. Submit the section when it is complete.</p>}
      </form>
    </Panel>
  );
}

/** What the system already holds about the business: shown, not asked for again. */
function AlreadyOnRecord({ b }: { b: OnRecord }) {
  const rows: [string, string | null][] = [
    ['Business name', b.businessName], ['Business ID', b.businessCode], ['Contact person', b.clientName], ['Email', b.contactEmail], ['Phone', b.contactPhone],
  ];
  return (
    <div className="stack-sm">
      <h3 style={{ fontSize: 'var(--text-md)' }}>What we already have</h3>
      <dl className="kv">
        {rows.filter(([, v]) => v).map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <p className="muted small">If any of this is wrong, tell your consultant. You do not need to enter it again.</p>
    </div>
  );
}

/** A field that is not inside a label: dropdowns that open a list of their own. */
function Group({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <span>{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

function ScalarField({ field: f, values, set, ctx, locked }: { field: FormField; values: Values; set: (key: string, v: string | string[]) => void; ctx: Ctx; locked: boolean }) {
  const label = f.required ? `${f.label} (required)` : f.label;
  const value = values[f.key];
  const otherKey = `${f.key}Other`;
  const otherLabel = `Other ${f.label.toLowerCase()}`;
  const other = (picked: boolean) => picked && (
    f.otherOptions ? (
      <Group label={otherLabel} hint="Search for the one you use.">
        <Combobox label={otherLabel} options={f.otherOptions} value={values[otherKey] as string} onChange={(v) => set(otherKey, v)} disabled={locked} />
      </Group>
    ) : (
      <Field label={otherLabel} hint="Tell us in your own words.">
        <Input value={values[otherKey] as string} maxLength={100} onChange={(e) => set(otherKey, e.target.value)} />
      </Field>
    )
  );

  if (f.type === 'multiselect') {
    const picked = value as string[];
    return (
      <>
        <Group label={label} hint={f.hint}>
          <MultiSelect label={f.label} options={f.options ?? []} value={picked} onChange={(v) => set(f.key, v)} disabled={locked} />
        </Group>
        {f.other && other(picked.includes(OTHER))}
      </>
    );
  }
  if (f.type === 'select') {
    return (
      <>
        {f.searchable ? (
          <Group label={label} hint={f.hint}>
            <Combobox label={f.label} options={f.options ?? []} value={value as string} disabled={locked}
              onChange={(v) => {
                set(f.key, v);
                // A new country has different states and regions.
                if (f.key === 'country' && v !== value) set('region', '');
              }} />
          </Group>
        ) : (
          <Field label={label} hint={f.hint}>
            <Select value={value as string} onChange={(e) => set(f.key, e.target.value)}>
              <option value="">Select…</option>
              {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </Field>
        )}
        {f.other && other(value === OTHER)}
      </>
    );
  }
  if (f.type === 'region') {
    const country = str(values[f.countryKey ?? 'country']);
    const list = ctx.regions[country];
    if (list) {
      const options = list.map((r) => ({ value: r, label: r }));
      // An answer typed before the country was chosen stays selectable.
      if (value && !list.includes(value as string)) options.unshift({ value: value as string, label: value as string });
      return (
        <Group label={label} hint="Pick the state or region from the list.">
          <Combobox label={f.label} options={options} value={value as string} onChange={(v) => set(f.key, v)} disabled={locked} />
        </Group>
      );
    }
    return (
      <Field label={label} hint={country ? 'Type the state, region or province.' : 'Choose the country first.'}>
        <Input value={value as string} maxLength={100} onChange={(e) => set(f.key, e.target.value)} />
      </Field>
    );
  }
  return (
    <Field label={label} hint={f.hint}>
      {f.type === 'textarea' ? (
        <Textarea value={value as string} maxLength={500} rows={2} onChange={(e) => set(f.key, e.target.value)} />
      ) : f.type === 'number' ? (
        <NumberInput value={value as string} onChange={(v) => set(f.key, v)} />
      ) : (
        <Input value={value as string} maxLength={200} onChange={(e) => set(f.key, e.target.value)} />
      )}
    </Field>
  );
}

const NUMBER = /^\d+(\.\d+)?$/;
/** Whether a question applies to this entry: some are asked only after a particular answer to another. */
const asked = (c: Col, row: Row) => !c.when || c.when.in.includes(row[c.when.key] ?? '');
/** The answer to a choice: the choice, or what was typed after picking "Other". */
const chosen = (c: Col, row: Row) => (c.other && row[c.key] === OTHER ? row[`${c.key}Other`] ?? '' : row[c.key] ?? '');

/** What is wrong with one entry, field by field. The server checks the same things again on submit. */
function rowProblems(cols: Col[], row: Row, others: Row[]): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const c of cols) {
    if (!asked(c, row)) continue;
    const v = (row[c.key] ?? '').trim();
    if (!v) { if (c.required) problems[c.key] = 'This is needed'; continue; }
    if (c.type === 'number' && !NUMBER.test(v)) problems[c.key] = 'Enter a number';
    else if (c.positive && Number(v) <= 0) problems[c.key] = 'Must be above 0';
    else if (c.other && v === OTHER && !(row[`${c.key}Other`] ?? '').trim()) problems[`${c.key}Other`] = 'Tell us what it is';
    else if (c.unique && others.some((o) => (o[c.key] ?? '').trim().toLowerCase() === v.toLowerCase())) problems[c.key] = 'This is already in your list';
  }
  return problems;
}

/**
 * A list filled in one entry at a time: a form with a note under every field, and the entries
 * added so far listed above it, each of which can be changed or removed.
 */
function ItemsField({ field, rows, onChange, onPending, ctx, locked }: {
  field: FormField; rows: Row[]; onChange: (rows: Row[]) => void; onPending: (what: string | null) => void; ctx: Ctx; locked: boolean;
}) {
  const cols = field.columns!;
  const item = field.itemName ?? 'entry';
  const plural = item.endsWith('y') ? `${item.slice(0, -1)}ies` : `${item}s`;
  const article = /^[aeiou]/i.test(item) ? 'an' : 'a';
  // The form is open on an empty list, so the first thing the client sees is where to start.
  const [editing, setEditing] = useState<number | 'new' | null>(rows.length === 0 && !locked ? 'new' : null);
  const [draft, setDraft] = useState<Row>(() => emptyRow(cols));
  const [problems, setProblems] = useState<Record<string, string>>({});
  const editor = useRef<HTMLDivElement>(null);
  const started = editing !== null && (editing !== 'new' ? JSON.stringify(draft) !== JSON.stringify({ ...emptyRow(cols), ...rows[editing] }) : Object.values(draft).some((v) => v.trim() !== ''));
  useEffect(() => {
    onPending(started ? `${article} ${item}` : null);
    return () => onPending(null);
  }, [started]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (which: number | 'new') => {
    setDraft(which === 'new' ? emptyRow(cols) : { ...emptyRow(cols), ...rows[which] });
    setProblems({});
    setEditing(which);
    requestAnimationFrame(() => editor.current?.querySelector<HTMLElement>('input, select, textarea')?.focus());
  };
  const commit = () => {
    const found = rowProblems(cols, draft, rows.filter((_, i) => i !== editing));
    setProblems(found);
    if (Object.keys(found).length) return;
    // Answers to questions that no longer apply are not kept.
    const clean: Row = Object.fromEntries(Object.entries(draft).map(([k, v]) => {
      const col = cols.find((c) => c.key === k || `${c.key}Other` === k);
      const dropped = col && (!asked(col, draft) || (k !== col.key && draft[col.key] !== OTHER));
      return [k, dropped ? '' : v.trim()];
    }));
    if (editing === 'new') {
      onChange([...rows, clean]);
      open('new'); // straight on to the next one
    } else {
      onChange(rows.map((r, i) => (i === editing ? clean : r)));
      setEditing(null);
    }
  };
  const setCell = (key: string, v: string) => {
    setDraft((d) => ({ ...d, [key]: v }));
    setProblems((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== key)));
  };

  // The first summary column names the entry and the second sits under it in small type, so the list stays narrow.
  const [title, sub, ...rest] = (field.summary ?? cols.slice(0, 4).map((c) => c.key)).map((k) => cols.find((c) => c.key === k)).filter((c): c is Col => !!c);
  const summary = [title!, ...rest];
  const cell = (c: Col, row: Row) => {
    const v = chosen(c, row);
    if (!v) return '';
    if (c.money) return `${sym()}${plain(v, 2)}`;
    // A quantity reads with its unit: "2 Bag", "25 Kilogram (kg)".
    const unit = c.key.endsWith('Qty') ? cols.find((u) => u.key === `${c.key.slice(0, -3)}Unit`) : undefined;
    return unit && chosen(unit, row) ? `${v} ${chosen(unit, row)}` : v;
  };
  const nameOf = (r: Row) => r[cols[0]!.key] || `this ${item}`;

  return (
    <div className="stack">
      <div className="row-between">
        <h3 style={{ fontSize: 'var(--text-md)' }}>{field.label}</h3>
        <span className="muted small">{rows.length} added</span>
      </div>

      {rows.length > 0 && (
        <div className="table-wrap panel">
          <table className="table cards compact">
            <thead>
              <tr>
                {summary.map((c) => <th key={c.key} className={c.type === 'number' ? 'num' : undefined}>{labelOf(c)}</th>)}
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} style={editing === i ? { background: 'var(--surface-2)' } : undefined}>
                  {summary.map((c, j) => (
                    <td key={c.key} className={c.type === 'number' ? 'num' : undefined} data-label={j ? c.label : undefined}>
                      {j ? cell(c, r) : <><strong>{cell(c, r)}</strong>{sub && cell(sub, r) && <div className="small muted">{cell(sub, r)}</div>}</>}
                    </td>
                  ))}
                  <td className="num cell-actions">
                    {!locked && (
                      <>
                        <Button variant="ghost" size="small" aria-label={`Edit ${nameOf(r)}`} onClick={() => open(i)}>Edit</Button>
                        <Button variant="ghost" size="small" aria-label={`Remove ${nameOf(r)}`}
                          onClick={() => {
                            if (!window.confirm(`Remove ${nameOf(r)} from your list?`)) return;
                            setEditing(null);
                            onChange(rows.filter((_, j) => j !== i));
                          }}>
                          Remove
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing !== null ? (
        // Enter adds the entry; it must not send the whole section.
        <div className="item-editor" ref={editor} onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); commit(); } }}>
          <h3 style={{ fontSize: 'var(--text-md)' }}>{editing === 'new' ? `Add ${article} ${item}` : `Change ${nameOf(draft)}`}</h3>
          <div className="grid-form">
            {cols.filter((c) => asked(c, draft)).map((c) => {
              const label = c.required ? `${labelOf(c)} (required)` : labelOf(c);
              const options = c.type === 'ref' ? ctx.refs(c.from!).map((n) => ({ value: n, label: n })) : [...(c.options ?? [])];
              if (c.type === 'ref' && draft[c.key] && !options.some((o) => o.value === draft[c.key])) options.unshift({ value: draft[c.key]!, label: draft[c.key]! });
              const invalid = problems[c.key] ? true : undefined;
              return (
                <div key={c.key} className="stack" style={c.type === 'textarea' ? { gridColumn: '1 / -1' } : undefined}>
                  <Field label={label} hint={c.type === 'ref' && options.length === 0 ? 'Add your ingredients in the Ingredient information section first, then come back here.' : c.hint} error={problems[c.key]}>
                    {c.type === 'select' || c.type === 'ref' ? (
                      <Select value={draft[c.key] ?? ''} aria-invalid={invalid} onChange={(e) => setCell(c.key, e.target.value)}>
                        <option value="">Select…</option>
                        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </Select>
                    ) : c.type === 'number' ? (
                      <NumberInput value={draft[c.key] ?? ''} aria-invalid={invalid} onChange={(v) => setCell(c.key, v)} />
                    ) : c.type === 'textarea' ? (
                      <Textarea value={draft[c.key] ?? ''} maxLength={1000} rows={2} onChange={(e) => setCell(c.key, e.target.value)} />
                    ) : (
                      <Input value={draft[c.key] ?? ''} maxLength={200} aria-invalid={invalid} onChange={(e) => setCell(c.key, e.target.value)} />
                    )}
                  </Field>
                  {c.other && draft[c.key] === OTHER && (
                    <Field label={`Other ${c.label.toLowerCase()}`} hint="Tell us in your own words." error={problems[`${c.key}Other`]}>
                      <Input value={draft[`${c.key}Other`] ?? ''} maxLength={100} aria-invalid={problems[`${c.key}Other`] ? true : undefined} onChange={(e) => setCell(`${c.key}Other`, e.target.value)} />
                    </Field>
                  )}
                </div>
              );
            })}
          </div>
          <div className="row">
            <Button variant="secondary" onClick={commit}>{editing === 'new' ? 'Add to list' : 'Save changes'}</Button>
            {(rows.length > 0 || started) && <Button variant="ghost" onClick={() => setEditing(null)}>{editing === 'new' && !started ? 'Done adding' : 'Cancel'}</Button>}
          </div>
        </div>
      ) : (
        !locked && <div><Button variant="secondary" onClick={() => open('new')}>Add {rows.length ? 'another' : article} {item}</Button></div>
      )}
      {rows.length === 0 && editing === null && (
        <Empty title={`No ${plural} added`}>{field.required ? `Add at least one ${item}, or attach a file with your list below.` : 'This section can be submitted with nothing in it.'}</Empty>
      )}
    </div>
  );
}

/** A plain table of rows, typed straight into: the sections that are still provisional. */
function ListField({ field, rows, onChange }: { field: FormField; rows: Row[]; onChange: (rows: Row[]) => void }) {
  const columns = field.columns ?? [];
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
              {columns.map((c) => (
                <th key={c.key} className={c.type === 'number' ? 'num' : undefined}>{labelOf(c)}</th>
              ))}
              <th aria-label="Row actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {columns.map((c) => (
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
                  <Button variant="ghost" size="small" aria-label={`Remove row ${i + 1}`} onClick={() => onChange(rows.length > 1 ? rows.filter((_, j) => j !== i) : [emptyRow(columns)])}>
                    Remove
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <Button variant="secondary" size="small" onClick={() => onChange([...rows, emptyRow(columns)])}>Add row</Button>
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
