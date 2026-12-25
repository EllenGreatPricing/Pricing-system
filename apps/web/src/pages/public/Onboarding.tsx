import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../../lib/api';
import { currentPeriod, date, isPeriod, periodAgo, plain, setCurrency, sym } from '../../lib/format';
import { fileToCsv, IMPORT_ACCEPT } from '../../lib/spreadsheet';
import { useAppConfig } from '../../lib/config';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, Modal, NumberInput, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { Combobox, MultiSelect, type Choice } from '../../components/Pickers';

// The form is drawn from the definition the API sends (apps/api/src/lib/onboarding-forms.ts).
type RefSource = 'ingredients' | 'packaging' | 'recipes';
type Col = {
  key: string; label: string; type?: 'text' | 'number' | 'month' | 'textarea' | 'select' | 'ref' | 'lines';
  options?: Choice[]; other?: boolean; from?: { section: string; field: string; column: string };
  /** A pick from the client's own records that keeps its link: the name under the key, the record's id under `<key>Id`. */
  source?: RefSource; addMissing?: boolean;
  /** `lines`: a short list inside one entry, such as the ingredients of a recipe. */
  columns?: Col[]; lineName?: string;
  hint?: string; required?: boolean; positive?: boolean; money?: boolean; unique?: boolean; when?: { key: string; in: string[] };
  /** `month`: no month after the current one. */
  range?: 'past';
  /** With `source`: a name that is not in the list may be typed instead. */
  unlisted?: boolean;
  /** With `unique`: the answer may repeat where this other answer differs. */
  uniqueWith?: string;
};
type FormField = {
  key: string; label: string; type: 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'region' | 'list' | 'confirm';
  options?: Choice[]; other?: boolean; otherOptions?: Choice[]; searchable?: boolean; hint?: string; required?: boolean;
  countryKey?: string; columns?: Col[]; layout?: 'items'; itemName?: string; summary?: string[]; ids?: boolean; orNone?: string;
  /** Whether the list holds what happened or what is expected. */
  basis?: 'actual' | 'projected'; startClosed?: boolean;
  /** Entries can also be read from a spreadsheet with these columns. */
  upload?: { columns: string[]; example: string };
};
type Form = { section: string; title: string; intro: string; note?: string; fields: FormField[] };
type Submission = { id: string; section: string; payload: Record<string, unknown>; status: string; requested_changes: string | null; submitted_at: string | null };
type Doc = { id: string; filename: string; mime: string; size: number; section: string | null; created_at: string };
type OnRecord = { businessName: string; clientName: string | null; contactEmail: string | null; contactPhone: string | null; businessCode: string | null };
type FormsResponse = {
  businessName: string; business: OnRecord; currency: string; prefill: Record<string, Record<string, unknown>>; regions: Record<string, string[]>;
  refs: Record<RefSource, RefOption[]>; forms: Form[]; submissions: Submission[]; documents: Doc[];
};
/** One of the client's own records, as a dropdown offers it. `ids` are every id the record is known by. */
type RefOption = { value: string; ids: string[]; name: string; fill?: Record<string, string> };

/** One entry of a list. A `lines` column holds entries of its own. */
type Row = { [key: string]: string | Row[] };
type Values = Record<string, string | string[] | Row[]>;
/** What a field needs from outside itself: the states of a country, the client's own records, the entries of another section. */
type Ctx = {
  token: string; forms: Form[]; regions: Record<string, string[]>;
  refs: (from: NonNullable<Col['from']>) => string[];
  options: (source: RefSource) => RefOption[];
  entries: (section: string, field: string) => Row[];
};
const SOURCE: Record<RefSource, { section: string; what: string }> = {
  ingredients: { section: 'ingredients', what: 'ingredient' },
  packaging: { section: 'packaging', what: 'packaging item' },
  recipes: { section: 'recipes', what: 'product' },
};

const OTHER = 'Other';
/** What a product pick holds in place of a record's id when the client typed a product that is not in their list. */
const UNLISTED = 'unlisted';
const monthName = (period: string) => new Date(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
/**
 * The months a period can be picked from. Actual figures: this month and the five years before
 * it, newest first. Anything else (a projection): from six months back to three years ahead.
 */
function monthOptions(range: Col['range'], value: string): Choice[] {
  const periods = range === 'past' ? Array.from({ length: 60 }, (_, i) => periodAgo(i)) : Array.from({ length: 43 }, (_, i) => periodAgo(6 - i));
  if (isPeriod(value) && !periods.includes(value)) periods.unshift(value);
  return periods.map((p) => ({ value: p, label: monthName(p) }));
}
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

const cellOf = (row: Row, key: string) => { const v = row[key]; return typeof v === 'string' ? v : ''; };
const linesOf = (row: Row, key: string) => { const v = row[key]; return Array.isArray(v) ? v : []; };
/** Nothing typed in it yet. The id an entry carries is not an answer. */
const blank = (row: Row): boolean => Object.entries(row).every(([k, v]) => k === 'id' || (typeof v === 'string' ? v.trim() === '' : v.every(blank)));
const newId = () => (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
/** The record a pick points at: by its id, or failing that by its name, so a rename does not lose it. */
const resolve = (options: RefOption[], id: string, name: string) =>
  (id ? options.find((o) => o.ids.includes(id)) : undefined) ?? (name ? options.find((o) => o.ids.includes(`n:${name.trim().toLowerCase()}`)) : undefined);

const emptyRow = (cols: Col[]): Row => Object.fromEntries(cols.flatMap((c): [string, string | Row[]][] =>
  c.type === 'lines' ? [[c.key, []]] : c.other ? [[c.key, ''], [`${c.key}Other`, '']] : c.source ? [[c.key, ''], [`${c.key}Id`, '']] : [[c.key, '']]));

function toRow(cols: Col[], raw: Record<string, unknown> | null | undefined): Row {
  const row = emptyRow(cols);
  if (raw?.id) row.id = str(raw.id);
  for (const c of cols) {
    if (c.type === 'lines') {
      row[c.key] = Array.isArray(raw?.[c.key]) ? (raw![c.key] as Record<string, unknown>[]).map((r) => toRow(c.columns!, r)) : [];
    } else if (c.type === 'select') {
      const choice = readChoice(c, raw?.[c.key], raw?.[`${c.key}Other`]);
      row[c.key] = choice.value;
      if (c.other) row[`${c.key}Other`] = choice.other;
    } else {
      row[c.key] = str(raw?.[c.key]);
      if (c.source) row[`${c.key}Id`] = str(raw?.[`${c.key}Id`]);
    }
  }
  return row;
}

/** An entry as it is saved: answers trimmed, empty lines dropped, and nothing kept for a question that no longer applies. */
function cleanRow(cols: Col[], draft: Row): Row {
  const out: Row = {};
  for (const c of cols) {
    const on = asked(c, draft);
    if (c.type === 'lines') { out[c.key] = on ? linesOf(draft, c.key).filter((l) => !blank(l)).map((l) => cleanRow(c.columns!, l)) : []; continue; }
    out[c.key] = on ? cellOf(draft, c.key).trim() : '';
    if (c.other) out[`${c.key}Other`] = on && out[c.key] === OTHER ? cellOf(draft, `${c.key}Other`).trim() : '';
    if (c.source) out[`${c.key}Id`] = on && out[c.key] ? cellOf(draft, `${c.key}Id`) : '';
  }
  if (cellOf(draft, 'id')) out.id = cellOf(draft, 'id');
  return out;
}

function toValues(form: Form, payload: Record<string, unknown> | undefined): Values {
  const v: Values = {};
  for (const f of form.fields) {
    const raw = payload?.[f.key];
    if (f.type === 'list') {
      v[f.key] = Array.isArray(raw) ? (raw as Record<string, unknown>[]).map((r) => toRow(f.columns!, r)) : [];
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
    else if (form.fields.some((f) => f.key === key && f.type === 'list')) out[key] = (val as Row[]).filter((r) => !blank(r));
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

  const { forms, submissions, documents, businessName, business, prefill, regions, refs } = q.data;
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
    token, forms, regions,
    options: (source) => refs[source] ?? [],
    entries: (section, field) => {
      const rows = bySection.get(section)?.payload?.[field];
      return Array.isArray(rows) ? (rows as Row[]) : [];
    },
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
  // An entry being typed in an item list that has not been added to the list yet, list by list.
  const [pendingBy, setPendingBy] = useState<Record<string, string | null>>({});
  const pending = Object.values(pendingBy).find(Boolean) ?? null;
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
  /** Entries the server added from a spreadsheet: already saved, so they are shown without being sent again. */
  const setImported = (f: FormField, raw: Record<string, unknown>[]) => {
    const rows = raw.map((r) => toRow(f.columns!, r));
    const merge = (v: Values): Values => ({ ...v, [f.key]: rows, ...(f.orNone ? { [f.orNone]: '' } : {}) });
    setValues(merge);
    setSaved((was) => JSON.stringify(merge(JSON.parse(was) as Values)));
    qc.invalidateQueries({ queryKey: ['onboarding', token] });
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
            // A list the client has said is empty ("we have none") is not asked for.
            f.type === 'list' && f.orNone && values[f.orNone] === 'yes' ? null
            : f.type === 'confirm' ? (
              <ConfirmField key={f.key} field={f} checked={values[f.key] === 'yes'} onChange={(on) => set(f.key, on ? 'yes' : '')}
                blocked={form.fields.some((l) => l.orNone === f.key && (values[l.key] as Row[]).length > 0)} />
            ) : f.type === 'list' && f.layout === 'items' ? (
              <ItemsField key={f.key} field={f} section={form.section} rows={values[f.key] as Row[]} onChange={(rows) => setList(f.key, rows)}
                onPending={(what) => setPendingBy((p) => ({ ...p, [f.key]: what }))} onImported={(rows) => setImported(f, rows)} ctx={ctx} locked={locked} />
            ) : f.type === 'list' ? null : (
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
function Group({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <span>{label}</span>
      {children}
      {error ? <span className="error">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

/** A tick box that answers a whole list: "we have none". It cannot be ticked while the list has entries. */
function ConfirmField({ field, checked, onChange, blocked }: { field: FormField; checked: boolean; onChange: (on: boolean) => void; blocked: boolean }) {
  return (
    <div className="field">
      <label className="check">
        <input type="checkbox" checked={checked} disabled={blocked} onChange={(e) => onChange(e.target.checked)} />
        {field.label}
      </label>
      <span className="hint">{blocked ? 'You have entries listed below. Remove them first if you have none after all.' : field.hint}</span>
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
const asked = (c: Col, row: Row) => !c.when || c.when.in.includes(cellOf(row, c.when.key));
/** The answer to a choice: the choice, or what was typed after picking "Other". */
const chosen = (c: Col, row: Row) => (c.other && cellOf(row, c.key) === OTHER ? cellOf(row, `${c.key}Other`) : cellOf(row, c.key));
const articleFor = (word: string) => (/^[aeiou]/i.test(word) ? 'an' : 'a');

/**
 * What is wrong with one entry, question by question. A problem inside a line is keyed
 * `<lines>.<line number>.<question>`. The server checks the same things again on submit.
 */
function rowProblems(cols: Col[], row: Row, others: Row[], ctx: Ctx): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const c of cols) {
    if (!asked(c, row)) continue;
    if (c.type === 'lines') {
      const lines = linesOf(row, c.key);
      const used = lines.filter((l) => !blank(l));
      if (c.required && !used.length) problems[c.key] = `Add at least one ${c.lineName ?? 'line'}`;
      lines.forEach((line, i) => {
        if (blank(line)) return;
        for (const [k, message] of Object.entries(rowProblems(c.columns!, line, used.filter((o) => o !== line), ctx))) problems[`${c.key}.${i}.${k}`] = message;
      });
      continue;
    }
    const v = cellOf(row, c.key).trim();
    if (!v) { if (c.required) problems[c.key] = 'This is needed'; continue; }
    if (c.type === 'number' && !NUMBER.test(v)) problems[c.key] = 'Enter a number';
    else if (c.type === 'month' && !isPeriod(v)) problems[c.key] = 'Choose a month';
    else if (c.type === 'month' && c.range === 'past' && v > currentPeriod()) problems[c.key] = 'This month has not come yet. Actual figures cannot be for a future month.';
    else if (c.positive && Number(v) <= 0) problems[c.key] = 'Must be above 0';
    else if (c.other && v === OTHER && !cellOf(row, `${c.key}Other`).trim()) problems[`${c.key}Other`] = 'Tell us what it is';
    else if (c.source && !c.unlisted && !resolve(ctx.options(c.source), cellOf(row, `${c.key}Id`), v)) problems[c.key] = 'This is no longer in your list. Pick another, or add it again.';
    else if (c.unique && others.some((o) => cellOf(o, c.key).trim().toLowerCase() === v.toLowerCase() && (!c.uniqueWith || cellOf(o, c.uniqueWith) === cellOf(row, c.uniqueWith)))) {
      const other = c.uniqueWith ? cellOf(row, c.uniqueWith) : '';
      problems[c.key] = other ? `You have already added this one for ${isPeriod(other) ? monthName(other) : other}` : c.source ? 'You have already added this one' : 'This is already in your list';
    }
  }
  return problems;
}

/** Stands for a pick whose record has since been removed from the client's list. */
const LOST = '\u0000lost';

/** One question of an entry, or of a line inside an entry, with its note or what is wrong with the answer. */
function Question({ c, row, patch, problems, at = '', ctx, notes = true }: {
  c: Col; row: Row; patch: (changes: Row) => void; problems: Record<string, string>; at?: string; ctx: Ctx; notes?: boolean;
}) {
  const label = c.required ? `${labelOf(c)} (required)` : labelOf(c);
  const value = cellOf(row, c.key);
  const problem = problems[`${at}${c.key}`];
  const otherProblem = problems[`${at}${c.key}Other`];
  const invalid = problem ? true : undefined;
  const hint = notes ? c.hint : undefined;

  if (c.source) {
    // A searchable pick from the client's own records. The record's id is kept with its name.
    const all = ctx.options(c.source);
    const { section, what } = SOURCE[c.source];
    const picked = resolve(all, cellOf(row, `${c.key}Id`), value);
    if (c.unlisted && (cellOf(row, `${c.key}Id`) === UNLISTED || (value && !picked))) {
      // A product the client sells that is not in their Recipe information: typed, and flagged for the consultant.
      return (
        <div className="stack-sm">
          <Field label={label} hint={`Type the name of the ${what}. It is not in your list, so your consultant will check it before it is used.`} error={problem}>
            <Input value={value} maxLength={200} aria-invalid={invalid} onChange={(e) => patch({ [c.key]: e.target.value, [`${c.key}Id`]: UNLISTED })} />
          </Field>
          {all.length > 0 && <div><Button variant="ghost" size="small" onClick={() => patch({ [c.key]: '', [`${c.key}Id`]: '' })}>Pick from your {what} list instead</Button></div>}
        </div>
      );
    }
    const options = all.map((o) => ({ value: o.value, label: o.name }));
    if (value && !picked) options.unshift({ value: LOST, label: `${value} (no longer in your list)` });
    const empty = all.length > 0 ? undefined
      : c.unlisted ? `Your ${what} list is empty. Open the list and choose “Type the ${what} name”.`
      : c.addMissing ? `Your ${what} list is empty. Use “Add a new ${what}” below.`
      : `Add your ${what}s in the ${ctx.forms.find((f) => f.section === section)?.title ?? section} section first, then come back here.`;
    return (
      <Group label={label} hint={empty ?? hint} error={problem}>
        <Combobox label={c.label} options={options} value={picked?.value ?? (value ? LOST : '')} invalid={!!problem}
          always={c.unlisted ? { value: UNLISTED, label: `Not in your list? Type the ${what} name` } : undefined}
          onChange={(v, typed) => {
            // Not in the list: the name is typed instead, starting from what was searched for.
            if (c.unlisted && v === UNLISTED) return patch({ [c.key]: typed, [`${c.key}Id`]: UNLISTED });
            const o = all.find((x) => x.value === v);
            if (!o) return;
            // What the record already says about its use (a packaging item's usual quantity) fills the empty answers beside it.
            const fill = Object.fromEntries(Object.entries(o.fill ?? {}).filter(([k]) => !cellOf(row, k)));
            patch({ ...fill, [c.key]: o.name, [`${c.key}Id`]: o.value });
          }} />
      </Group>
    );
  }

  const options = c.type === 'ref' ? ctx.refs(c.from!).map((n) => ({ value: n, label: n })) : c.type === 'month' ? monthOptions(c.range, value) : [...(c.options ?? [])];
  if (c.type === 'ref' && value && !options.some((o) => o.value === value)) options.unshift({ value, label: value });
  return (
    <div className="stack">
      <Field label={label} hint={c.type === 'ref' && options.length === 0 ? 'Add your ingredients in the Ingredient information section first, then come back here.' : hint} error={problem}>
        {c.type === 'select' || c.type === 'ref' || c.type === 'month' ? (
          <Select value={value} aria-invalid={invalid} onChange={(e) => patch({ [c.key]: e.target.value })}>
            <option value="">Select…</option>
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        ) : c.type === 'number' ? (
          <NumberInput value={value} aria-invalid={invalid} onChange={(v) => patch({ [c.key]: v })} />
        ) : c.type === 'textarea' ? (
          <Textarea value={value} maxLength={1000} rows={2} onChange={(e) => patch({ [c.key]: e.target.value })} />
        ) : (
          <Input value={value} maxLength={200} aria-invalid={invalid} onChange={(e) => patch({ [c.key]: e.target.value })} />
        )}
      </Field>
      {c.other && value === OTHER && (
        <Field label={`Other ${c.label.toLowerCase()}`} hint={notes ? 'Tell us in your own words.' : undefined} error={otherProblem}>
          <Input value={cellOf(row, `${c.key}Other`)} maxLength={100} aria-invalid={otherProblem ? true : undefined} onChange={(e) => patch({ [`${c.key}Other`]: e.target.value })} />
        </Field>
      )}
    </div>
  );
}

/**
 * A short list inside one entry: the ingredients of a recipe, its packaging, its other prices.
 * Each line is picked or typed in place, and any number can be added. Where the lines pick
 * from the client's own records, a record that is missing can be added without leaving.
 */
function LinesField({ c, row, patch, problems, ctx, onAddMissing }: {
  c: Col; row: Row; patch: (changes: Row) => void; problems: Record<string, string>; ctx: Ctx; onAddMissing: (ref: Col) => void;
}) {
  const sub = c.columns!;
  const lines = linesOf(row, c.key);
  const name = c.lineName ?? 'line';
  const ref = sub.find((s) => s.source && s.addMissing);
  const setLines = (next: Row[]) => patch({ [c.key]: next });
  return (
    <div className="field" style={{ gridColumn: '1 / -1' }}>
      <span>{c.required ? `${c.label} (required)` : c.label}</span>
      {c.hint && <span className="hint">{c.hint}</span>}
      {lines.map((line, i) => (
        <div key={i} className="line-row">
          {sub.filter((s) => asked(s, line)).map((s) => (
            <div key={s.key} className={s.source ? 'line-cell wide' : 'line-cell'}>
              {/* The note under each question is given once, on the first line. */}
              <Question c={s} row={line} at={`${c.key}.${i}.`} problems={problems} ctx={ctx} notes={i === 0}
                patch={(changes) => setLines(lines.map((l, j) => (j === i ? { ...l, ...changes } : l)))} />
            </div>
          ))}
          <Button variant="ghost" size="small" className="line-remove" aria-label={`Remove ${cellOf(line, sub[0]!.key) || `${name} ${i + 1}`}`}
            onClick={() => setLines(lines.filter((_, j) => j !== i))}>
            Remove
          </Button>
        </div>
      ))}
      {problems[c.key] && <span className="error">{problems[c.key]}</span>}
      <div className="row">
        <Button variant="secondary" size="small" onClick={() => setLines([...lines, emptyRow(sub)])}>Add {lines.length ? 'another' : articleFor(name)} {name}</Button>
        {ref && <Button variant="ghost" size="small" onClick={() => onAddMissing(ref)}>Not in your list? Add a new {SOURCE[ref.source!].what}</Button>}
      </div>
    </div>
  );
}

/**
 * Adds an ingredient or packaging item that turns out to be missing while a recipe is being
 * entered. It is saved in its own section (Ingredient information, Packaging information),
 * with the same questions as there, so it exists once and the recipe only points at it.
 */
function AddMissing({ source, ctx, onClose, onAdded }: { source: RefSource; ctx: Ctx; onClose: () => void; onAdded: (record: { id: string; name: string }) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { section, what } = SOURCE[source];
  const form = ctx.forms.find((f) => f.section === section)!;
  const field = form.fields.find((f) => f.type === 'list')!;
  const cols = field.columns!;
  const [draft, setDraft] = useState<Row>(() => emptyRow(cols));
  const [problems, setProblems] = useState<Record<string, string>>({});
  const add = useMutation({
    mutationFn: (row: Row) => api<{ row: Record<string, string> }>(`/v1/onboarding/submissions/${section}/items`, { method: 'POST', onboardingToken: ctx.token, auth: false, body: { row } }),
    onSuccess: async ({ row }) => {
      // The lists are read again first, so the new record is there to be picked.
      await qc.invalidateQueries({ queryKey: ['onboarding', ctx.token] });
      toast(`${row.name} added to ${form.title}`);
      onAdded({ id: row.id!, name: row.name! });
    },
  });
  const submit = () => {
    const found = rowProblems(cols, draft, ctx.entries(section, field.key), ctx);
    setProblems(found);
    if (Object.keys(found).length === 0) add.mutate({ ...cleanRow(cols, draft), id: newId() });
  };
  return (
    <Modal open onClose={onClose} title={`Add a new ${what}`} wide
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button busy={add.isPending} onClick={submit}>Add {what}</Button></>}>
      {/* Enter adds this record; it must not reach the recipe or the section behind the dialog. */}
      <div className="stack" onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); e.stopPropagation(); submit(); } }}>
        <p className="muted">This is saved in your {form.title} section, so you only enter it once. You can then pick it here.</p>
        <div className="grid-form">
          {cols.filter((c) => asked(c, draft)).map((c) => (
            <div key={c.key} style={c.type === 'textarea' ? { gridColumn: '1 / -1' } : undefined}>
              <Question c={c} row={draft} problems={problems} ctx={ctx}
                patch={(changes) => {
                  setDraft((d) => ({ ...d, ...changes }));
                  setProblems((p) => Object.fromEntries(Object.entries(p).filter(([k]) => !(k in changes))));
                }} />
            </div>
          ))}
        </div>
        {add.error && <Banner tone="error">{errorMessage(add.error)}</Banner>}
      </div>
    </Modal>
  );
}

/**
 * A list filled in one entry at a time: a form with a note under every field, and the entries
 * added so far listed above it, each of which can be changed or removed.
 */
function ItemsField({ field, section, rows, onChange, onPending, onImported, ctx, locked }: {
  field: FormField; section: string; rows: Row[]; onChange: (rows: Row[]) => void; onPending: (what: string | null) => void;
  onImported: (rows: Record<string, unknown>[]) => void; ctx: Ctx; locked: boolean;
}) {
  const cols = field.columns!;
  const item = field.itemName ?? 'entry';
  const plural = item.endsWith('y') ? `${item.slice(0, -1)}ies` : `${item}s`;
  const article = articleFor(item);
  /** A new entry opens with one empty line wherever lines are required, so the first pick is in view. */
  const fresh = (): Row => ({ ...emptyRow(cols), ...Object.fromEntries(cols.filter((c) => c.type === 'lines' && c.required).map((c) => [c.key, [emptyRow(c.columns!)]])) });
  // The form is open on an empty list, so the first thing the client sees is where to start.
  const [editing, setEditing] = useState<number | 'new' | null>(rows.length === 0 && !locked && !field.startClosed ? 'new' : null);
  const [draft, setDraft] = useState<Row>(fresh);
  const [problems, setProblems] = useState<Record<string, string>>({});
  // The lines, and the pick within them, that a missing record is being added for.
  const [adding, setAdding] = useState<{ lines: Col; ref: Col } | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const started = editing !== null && (editing !== 'new' ? JSON.stringify(draft) !== JSON.stringify({ ...emptyRow(cols), ...rows[editing] }) : !blank(draft));
  useEffect(() => {
    onPending(started ? `${article} ${item}` : null);
    return () => onPending(null);
  }, [started]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (which: number | 'new') => {
    setDraft(which === 'new' ? fresh() : { ...emptyRow(cols), ...rows[which] });
    setProblems({});
    setEditing(which);
    requestAnimationFrame(() => editor.current?.querySelector<HTMLElement>('input, select, textarea')?.focus());
  };
  const commit = () => {
    const found = rowProblems(cols, draft, rows.filter((_, i) => i !== editing), ctx);
    setProblems(found);
    if (Object.keys(found).length) {
      requestAnimationFrame(() => editor.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    const clean = cleanRow(cols, draft);
    if (editing === 'new') {
      // An entry other sections can point at keeps an id of its own from the start.
      onChange([...rows, field.ids ? { ...clean, id: newId() } : clean]);
      open('new'); // straight on to the next one
    } else {
      onChange(rows.map((r, i) => (i === editing ? clean : r)));
      setEditing(null);
    }
  };
  const patch = (changes: Row) => {
    setDraft((d) => ({ ...d, ...changes }));
    // What was wrong with an answer is forgotten once the answer changes.
    setProblems((p) => Object.fromEntries(Object.entries(p).filter(([k]) => !Object.keys(changes).some((c) => k === c || k.startsWith(`${c}.`)))));
  };
  /** The record just added is picked in the first line still waiting for one, or in a new line. */
  const pickAdded = (record: { id: string; name: string }) => {
    if (!adding) return;
    const { lines: l, ref } = adding;
    const pick = { [ref.key]: record.name, [`${ref.key}Id`]: record.id };
    setDraft((d) => {
      const lines = linesOf(d, l.key);
      const at = lines.findIndex((line) => !cellOf(line, ref.key));
      return { ...d, [l.key]: at >= 0 ? lines.map((line, i) => (i === at ? { ...line, ...pick } : line)) : [...lines, { ...emptyRow(l.columns!), ...pick }] };
    });
    setAdding(null);
  };

  // The first summary column names the entry and the second sits under it in small type, so the list stays narrow.
  const [title, sub, ...rest] = (field.summary ?? cols.slice(0, 4).map((c) => c.key)).map((k) => cols.find((c) => c.key === k)).filter((c): c is Col => !!c);
  const summary = [title!, ...rest];
  const cell = (c: Col, row: Row) => {
    if (c.type === 'lines') {
      const n = linesOf(row, c.key).length;
      return n ? `${n} ${c.lineName ?? 'line'}${n === 1 ? '' : 's'}` : '';
    }
    const v = chosen(c, row);
    if (!v) return '';
    if (c.type === 'month') return isPeriod(v) ? monthName(v) : v;
    if (c.money) return `${sym()}${plain(v, 2)}`;
    // A quantity reads with its unit: "2 Bag", "25 Kilogram (kg)".
    const unit = c.key.endsWith('Qty') ? cols.find((u) => u.key === `${c.key.slice(0, -3)}Unit`) : undefined;
    return unit && chosen(unit, row) ? `${v} ${chosen(unit, row)}` : v;
  };
  const nameOf = (r: Row) => cell(title!, r) || `this ${item}`;

  return (
    <div className="stack">
      <div className="row-between">
        <h3 style={{ fontSize: 'var(--text-md)' }}>
          {field.label}{' '}
          {field.basis && <Status value={field.basis === 'projected' ? 'pending' : 'active'} label={field.basis === 'projected' ? 'Projected' : 'Actual'} />}
        </h3>
        <span className="muted small">{rows.length} added</span>
      </div>
      {field.hint && <p className="muted small" style={{ maxWidth: '68ch' }}>{field.hint}</p>}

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
            {cols.filter((c) => asked(c, draft)).map((c) =>
              c.type === 'lines' ? (
                <LinesField key={c.key} c={c} row={draft} patch={patch} problems={problems} ctx={ctx} onAddMissing={(ref) => setAdding({ lines: c, ref })} />
              ) : (
                <div key={c.key} style={c.type === 'textarea' ? { gridColumn: '1 / -1' } : undefined}>
                  <Question c={c} row={draft} patch={patch} problems={problems} ctx={ctx} />
                </div>
              ),
            )}
          </div>
          {Object.keys(problems).length > 0 && <Banner tone="error">Some answers above need attention before this {item} can be added.</Banner>}
          <div className="row">
            <Button variant="secondary" onClick={commit}>{editing === 'new' ? 'Add to list' : 'Save changes'}</Button>
            {(rows.length > 0 || started) && <Button variant="ghost" onClick={() => setEditing(null)}>{editing === 'new' && !started ? 'Done adding' : 'Cancel'}</Button>}
          </div>
          {adding && <AddMissing source={adding.ref.source!} ctx={ctx} onClose={() => setAdding(null)} onAdded={pickAdded} />}
        </div>
      ) : (
        !locked && <div><Button variant="secondary" onClick={() => open('new')}>Add {rows.length ? 'another' : article} {item}</Button></div>
      )}
      {field.upload && !locked && <UploadEntries field={field} section={section} ctx={ctx} blocked={started} onImported={(added) => { setEditing(null); onImported(added); }} />}
      {rows.length === 0 && editing === null && !field.startClosed && (
        <Empty title={`No ${plural} added`}>
          {field.orNone ? `Add ${article} ${item}, or tick the box above if you have none.` : field.required ? `Add at least one ${item}, or attach a file with your list below.` : 'This section can be submitted with nothing in it.'}
        </Empty>
      )}
    </div>
  );
}

/**
 * Reads entries from a spreadsheet instead of typing them: an Excel or CSV file with one row
 * for each entry. The server checks every row as it checks a typed one, and adds none of them
 * if any is wrong. The template lists the client's own products, ready for the figures.
 */
function UploadEntries({ field, section, ctx, blocked, onImported }: {
  field: FormField; section: string; ctx: Ctx; blocked: boolean; onImported: (rows: Record<string, unknown>[]) => void;
}) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const columns = field.upload!.columns;
  const run = useMutation({
    mutationFn: (csv: string) => api<{ added: number; unmatched: string[]; blank: number; rows: Record<string, unknown>[] }>(
      `/v1/onboarding/submissions/${section}/import`, { csv, onboardingToken: ctx.token, auth: false }),
    onSuccess: (r) => {
      toast(`${r.added} ${r.added === 1 ? 'record' : 'records'} added from your file${r.unmatched.length ? `. ${r.unmatched.length} ${r.unmatched.length === 1 ? 'product is' : 'products are'} not in your list and will be checked by your consultant` : ''}`);
      onImported(r.rows);
    },
  });
  const bad: { row: number; problem: string }[] | undefined = run.error instanceof ApiError ? run.error.body?.rows : undefined;
  const template = useMemo(() => {
    const quote = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const products = ctx.options('recipes').map((o) => o.name);
    const lines = products.length ? products.map((name) => `${periodAgo(1)},${quote(name)},,`) : [field.upload!.example];
    return `data:text/csv;charset=utf-8,${encodeURIComponent([columns.join(','), ...lines].join('\r\n') + '\r\n')}`;
  }, [ctx, columns, field.upload]);
  return (
    <div className="stack-sm" style={{ borderTop: '1px solid var(--line)', paddingTop: 16 }}>
      <h3 style={{ fontSize: 'var(--text-md)' }}>Or upload a spreadsheet</h3>
      <p className="muted small" style={{ maxWidth: '68ch' }}>
        An Excel (.xlsx) or CSV file with one row for each product and month, under the column names <code>{columns.join(', ')}</code>. The period is the month, written like {periodAgo(1)}.
        Rows are added to the list above. If any row has a problem, nothing is added and you are told which.
      </p>
      <input ref={fileRef} type="file" hidden accept={IMPORT_ACCEPT}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setFileError(null);
          run.reset();
          try { run.mutate(await fileToCsv(file)); } catch (err) { setFileError(errorMessage(err)); }
        }} />
      <div className="row">
        <Button variant="secondary" size="small" busy={run.isPending} disabled={blocked} onClick={() => fileRef.current?.click()}>Upload a spreadsheet</Button>
        <a className="btn ghost small" href={template} download="sales-template.csv">Download a template</a>
      </div>
      {blocked && <span className="muted small">Add or cancel the record you have started before uploading a file.</span>}
      {fileError && <Banner tone="error">{fileError}</Banner>}
      {run.error && (
        <Banner tone="error">
          {errorMessage(run.error)}
          {bad && <ul>{bad.slice(0, 20).map((r) => <li key={r.row}>Row {r.row}: {r.problem}</li>)}{bad.length > 20 && <li>and {bad.length - 20} more</li>}</ul>}
        </Banner>
      )}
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
