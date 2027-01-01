import { currentPeriod, isPeriod, periodAgo, sym } from '../../../lib/format';
import type { Choice } from '../../../components/Pickers';

// The form is drawn from the definition the API sends (apps/api/src/lib/onboarding-forms.ts).
export type RefSource = 'ingredients' | 'packaging' | 'recipes';
export type Col = {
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
export type FormField = {
  key: string; label: string; type: 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'region' | 'list' | 'confirm';
  options?: Choice[]; other?: boolean; otherOptions?: Choice[]; searchable?: boolean; hint?: string; required?: boolean;
  countryKey?: string; columns?: Col[]; layout?: 'items'; itemName?: string; summary?: string[]; ids?: boolean; orNone?: string;
  /** Whether the list holds what happened or what is expected. */
  basis?: 'actual' | 'projected'; startClosed?: boolean;
  /** Entries can also be read from a spreadsheet with these columns. */
  upload?: { columns: string[]; example: string };
};
export type Form = { section: string; title: string; intro: string; note?: string; why?: string; tip?: string; fields: FormField[] };
export type Submission = { id: string; section: string; payload: Record<string, unknown>; status: string; requested_changes: string | null; submitted_at: string | null };
export type Doc = { id: string; filename: string; mime: string; size: number; section: string | null; created_at: string };
export type OnRecord = { businessName: string; clientName: string | null; contactEmail: string | null; contactPhone: string | null; businessCode: string | null };
export type FormsResponse = {
  businessName: string; business: OnRecord; currency: string; prefill: Record<string, Record<string, unknown>>; regions: Record<string, string[]>;
  refs: Record<RefSource, RefOption[]>; forms: Form[]; submissions: Submission[]; documents: Doc[];
  /**
   * The countdown, from the stored dates: the days given, when the client started, the deadline
   * and when they submitted. `now` is the server's clock at the moment this was read.
   */
  timeline: { days: number | null; startedAt: string | null; dueAt: string | null; submittedAt: string | null; deliveryDueOn: string | null; note: string | null; now: string; deadlineChanges: { at: string; to: string }[] };
  /** Where the engagement stands, in the client's words, and the steps it moves through. */
  engagement: { key: string; label: string; step: number; steps: string[] };
  /** What each section still needs before it can be submitted. */
  problems: Record<string, string[]>;
};
/** One of the client's own records, as a dropdown offers it. `ids` are every id the record is known by. */
export type RefOption = { value: string; ids: string[]; name: string; fill?: Record<string, string> };

/** One entry of a list. A `lines` column holds entries of its own. */
export type Row = { [key: string]: string | Row[] };
export type Values = Record<string, string | string[] | Row[]>;
/** What a field needs from outside itself: the states of a country, the client's own records, the entries of another section. */
export type Ctx = {
  token: string; forms: Form[]; regions: Record<string, string[]>;
  /** The team is changing the answers for the client: nothing is sent with the client's link, and the wording is not addressed to the client. */
  staff?: boolean;
  refs: (from: NonNullable<Col['from']>) => string[];
  options: (source: RefSource) => RefOption[];
  entries: (section: string, field: string) => Row[];
};
export const SOURCE: Record<RefSource, { section: string; what: string }> = {
  ingredients: { section: 'ingredients', what: 'ingredient' },
  packaging: { section: 'packaging', what: 'packaging item' },
  recipes: { section: 'recipes', what: 'product' },
};

export const OTHER = 'Other';
/** What a product pick holds in place of a record's id when the client typed a product that is not in their list. */
export const UNLISTED = 'unlisted';
export const monthName = (period: string) => new Date(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
/**
 * The months a period can be picked from. Actual figures: this month and the five years before
 * it, newest first. Anything else (a projection): from six months back to three years ahead.
 */
export function monthOptions(range: Col['range'], value: string): Choice[] {
  const periods = range === 'past' ? Array.from({ length: 60 }, (_, i) => periodAgo(i)) : Array.from({ length: 43 }, (_, i) => periodAgo(6 - i));
  if (isPeriod(value) && !periods.includes(value)) periods.unshift(value);
  return periods.map((p) => ({ value: p, label: monthName(p) }));
}
export const str = (v: unknown) => (v == null ? '' : String(v));
/** A column or field label, with the costing currency's symbol where it is an amount of money. */
export const labelOf = (c: { label: string; money?: boolean }) => (c.money ? `${c.label} (${sym()})` : c.label);

/**
 * A choice as the form holds it. An answer that is not on the list (typed before the list
 * existed, or carried from the business record) becomes "Other" with that text.
 */
export function readChoice(def: { options?: Choice[]; other?: boolean }, raw: unknown, rawOther: unknown): { value: string; other: string } {
  const v = str(raw);
  if (v && def.other && v !== OTHER && !def.options?.some((o) => o.value === v)) return { value: OTHER, other: v };
  return { value: v, other: str(rawOther) };
}

export const cellOf = (row: Row, key: string) => { const v = row[key]; return typeof v === 'string' ? v : ''; };
export const linesOf = (row: Row, key: string) => { const v = row[key]; return Array.isArray(v) ? v : []; };
/** Nothing typed in it yet. The id an entry carries is not an answer. */
export const blank = (row: Row): boolean => Object.entries(row).every(([k, v]) => k === 'id' || (typeof v === 'string' ? v.trim() === '' : v.every(blank)));
export const newId = () => (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
/** The record a pick points at: by its id, or failing that by its name, so a rename does not lose it. */
export const resolve = (options: RefOption[], id: string, name: string) =>
  (id ? options.find((o) => o.ids.includes(id)) : undefined) ?? (name ? options.find((o) => o.ids.includes(`n:${name.trim().toLowerCase()}`)) : undefined);

export const emptyRow = (cols: Col[]): Row => Object.fromEntries(cols.flatMap((c): [string, string | Row[]][] =>
  c.type === 'lines' ? [[c.key, []]] : c.other ? [[c.key, ''], [`${c.key}Other`, '']] : c.source ? [[c.key, ''], [`${c.key}Id`, '']] : [[c.key, '']]));

export function toRow(cols: Col[], raw: Record<string, unknown> | null | undefined): Row {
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
export function cleanRow(cols: Col[], draft: Row): Row {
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

export function toValues(form: Form, payload: Record<string, unknown> | undefined): Values {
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

export function toPayload(form: Form, v: Values): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(v)) {
    if (typeof val === 'string') out[key] = val.trim();
    else if (form.fields.some((f) => f.key === key && f.type === 'list')) out[key] = (val as Row[]).filter((r) => !blank(r));
    else out[key] = val;
  }
  return out;
}
export const NUMBER = /^\d+(\.\d+)?$/;
/** Whether a question applies to this entry: some are asked only after a particular answer to another. */
export const asked = (c: Col, row: Row) => !c.when || c.when.in.includes(cellOf(row, c.when.key));
/** The answer to a choice: the choice, or what was typed after picking "Other". */
export const chosen = (c: Col, row: Row) => (c.other && cellOf(row, c.key) === OTHER ? cellOf(row, `${c.key}Other`) : cellOf(row, c.key));
export const articleFor = (word: string) => (/^[aeiou]/i.test(word) ? 'an' : 'a');

/**
 * What is wrong with one entry, question by question. A problem inside a line is keyed
 * `<lines>.<line number>.<question>`. The server checks the same things again on submit.
 */
export function rowProblems(cols: Col[], row: Row, others: Row[], ctx: Ctx): Record<string, string> {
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
export const LOST = '\u0000lost';

// ── Where a section stands, as the client sees it ────────────────────────────
export type SectionState = 'not_started' | 'in_progress' | 'ready' | 'submitted' | 'validated' | 'waived' | 'changes';
export function sectionState(submission: Submission | undefined, problems: string[] | undefined): SectionState {
  if (!submission) return 'not_started';
  if (submission.status === 'validated' || submission.status === 'waived' || submission.status === 'submitted') return submission.status;
  if (submission.status === 'correction_requested') return 'changes';
  return problems?.length ? 'in_progress' : 'ready';
}
export const STATE_LABEL: Record<SectionState, string> = {
  not_started: 'Not started', in_progress: 'In progress', ready: 'Complete', submitted: 'Submitted',
  validated: 'Checked', waived: 'Not needed', changes: 'Changes requested',
};
/** Nothing more is needed from the client in this section for now. */
export const isComplete = (s: SectionState) => s === 'ready' || s === 'submitted' || s === 'validated' || s === 'waived';
/** Already with the consultant: not part of the next submission. */
export const isSent = (s: SectionState) => s === 'submitted' || s === 'validated' || s === 'waived';

/**
 * A note under a field, with its example set apart. The words are the approved ones: an example
 * that the note ends with ("..., for example, 5, 10 or 25.") is only shown on a line of its own.
 */
export function splitHint(hint: string): { main: string; example: string } {
  const at = hint.search(/\bfor example\b/i);
  if (at < 0) return { main: hint, example: '' };
  let main = hint.slice(0, at).replace(/[\s,:]+$/, '');
  if (main && !/[.!?]$/.test(main)) main += '.';
  return { main, example: hint.slice(at).replace(/^for example[,:]?\s*/i, '') };
}

/** A select with a handful of fixed answers is shown as buttons to pick from, not a dropdown. */
export const fewChoices = (def: { type?: string; options?: Choice[]; other?: boolean; searchable?: boolean }) =>
  def.type === 'select' && !def.other && !def.searchable && !!def.options && def.options.length > 0 && def.options.length <= 4;

export const pluralOf = (item: string) => (item.endsWith('y') ? `${item.slice(0, -1)}ies` : `${item}s`);

/** What the client gave in a section, as short lines for the review page. Empty answers are left out. */
export function summarise(form: Form, payload: Record<string, unknown> | undefined): { label: string; value: string; names?: string[] }[] {
  const out: { label: string; value: string; names?: string[] }[] = [];
  if (!payload) return out;
  const labelFor = (options: Choice[] | undefined, v: string) => options?.find((o) => o.value === v)?.label ?? v;
  for (const f of form.fields) {
    const raw = payload[f.key];
    if (f.type === 'list') {
      const rows = Array.isArray(raw) ? (raw as Record<string, unknown>[]).map((r) => toRow(f.columns!, r)).filter((r) => !blank(r)) : [];
      if (!rows.length) continue;
      const item = f.itemName ?? 'entry';
      const title = f.columns!.find((c) => c.key === (f.summary?.[0] ?? f.columns![0]!.key))!;
      const names = rows.map((r) => { const v = chosen(title, r); return title.type === 'month' && isPeriod(v) ? monthName(v) : v; }).filter(Boolean);
      out.push({ label: f.label, value: `${rows.length} ${rows.length === 1 ? item : pluralOf(item)}`, names });
    } else if (f.type === 'multiselect') {
      const picked = Array.isArray(raw) ? raw.map(str).filter(Boolean) : [];
      const shown = picked.map((p) => (p === OTHER ? str(payload[`${f.key}Other`]) || OTHER : labelFor(f.options, p)));
      if (shown.length) out.push({ label: f.label, value: shown.join(', ') });
    } else if (f.type === 'confirm') {
      if (raw === 'yes') out.push({ label: f.label, value: 'Yes' });
    } else {
      const v = str(raw).trim();
      if (!v) continue;
      const other = str(payload[`${f.key}Other`]).trim();
      out.push({ label: f.label, value: v === OTHER && other ? labelFor(f.otherOptions, other) : labelFor(f.options, v) });
    }
  }
  return out;
}

// ── Countdown and timeline ───────────────────────────────────────────────────
export type Timeline = FormsResponse['timeline'];
export type Clock =
  | { status: 'not_started' | 'no_deadline' | 'reached' | 'completed' }
  | { status: 'running'; days: number; hours: number; minutes: number; seconds: number; soon: boolean };
/** Where the countdown stands at `now` (the server's time, in milliseconds). It never goes below zero. */
export function clockAt(t: Timeline, now: number): Clock {
  if (t.submittedAt) return { status: 'completed' };
  if (!t.startedAt) return { status: 'not_started' };
  if (!t.dueAt) return { status: 'no_deadline' };
  const left = new Date(t.dueAt).getTime() - now;
  if (left <= 0) return { status: 'reached' };
  const minutes = Math.floor(left / 60_000);
  return { status: 'running', days: Math.floor(minutes / 1440), hours: Math.floor((minutes % 1440) / 60), minutes: minutes % 60, seconds: Math.floor((left % 60_000) / 1000), soon: left < 48 * 3_600_000 };
}

/** The nine stages of the timeline, and the sections each one stands for. */
const STAGES: { title: string; sections: string[] }[] = [
  { title: 'Business Information', sections: ['business_profile'] },
  { title: 'Ingredient and Yield Information', sections: ['ingredients', 'ingredient_yield'] },
  { title: 'Packaging Information', sections: ['packaging'] },
  { title: 'Recipe Information', sections: ['recipes'] },
  { title: 'Production Costs and Operating Expenses', sections: ['direct_costs', 'operating_costs'] },
  { title: 'Sales Information', sections: ['sales_history', 'projected_figures'] },
];
export type StageState = 'completed' | 'ongoing' | 'outstanding';
export type Stage = { title: string; state: StageState; detail?: string; goTo?: string };
/**
 * The timeline as it stands: completed, ongoing and outstanding stages. The stage being worked
 * on is the first one not yet complete, together with any other that has been begun.
 */
export function stagesOf(t: Timeline, stateBySection: Record<string, SectionState>, allSent: boolean): Stage[] {
  const out: Stage[] = [{ title: 'Onboarding Started', state: t.startedAt ? 'completed' : 'ongoing' }];
  let reached = !t.startedAt;
  for (const s of STAGES) {
    const states = s.sections.map((k) => stateBySection[k] ?? 'not_started');
    const done = states.every(isComplete);
    const begun = states.some((x) => x !== 'not_started');
    const state: StageState = done ? 'completed' : !reached || begun ? 'ongoing' : 'outstanding';
    if (!done) reached = true;
    out.push({ title: s.title, state, goTo: s.sections.find((k) => !isComplete(stateBySection[k] ?? 'not_started')) ?? s.sections[0],
      detail: states.includes('changes') ? 'Changes requested' : undefined });
  }
  out.push({ title: 'Final Review and Submission', state: allSent ? 'completed' : reached ? 'outstanding' : 'ongoing', goTo: 'review' });
  out.push({ title: 'Onboarding Completed', state: t.submittedAt ? 'completed' : 'outstanding' });
  return out;
}
