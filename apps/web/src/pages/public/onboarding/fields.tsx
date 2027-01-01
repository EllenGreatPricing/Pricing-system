import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, List, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { api, ApiError, errorMessage } from '../../../lib/api';
import { isPeriod, periodAgo, plain, sym } from '../../../lib/format';
import { fileToCsv, IMPORT_ACCEPT } from '../../../lib/spreadsheet';
import { Banner, Button, Input, Modal, NumberInput, Select, Textarea, useToast } from '../../../components/ui';
import { Combobox, type Choice } from '../../../components/Pickers';
import {
  articleFor, asked, blank, cellOf, chosen, cleanRow, emptyRow, fewChoices, labelOf, linesOf, LOST, monthName, monthOptions, newId, OTHER,
  pluralOf, resolve, rowProblems, SOURCE, splitHint, str, UNLISTED,
  type Col, type Ctx, type FormField, type RefSource, type Row, type Values,
} from './model';

// ── The parts every field is made of ─────────────────────────────────────────

/** A field's name, with a star where an answer is needed. */
function Label({ text, required }: { text: string; required?: boolean }) {
  return (
    <span className="field-label">
      {text}
      {required && <><span className="req" aria-hidden="true"> *</span><span className="visually-hidden"> (required)</span></>}
    </span>
  );
}

/** The note that explains a field, with any example on a line of its own. */
export function Hint({ text }: { text?: string }) {
  if (!text) return null;
  const { main, example } = splitHint(text);
  return (
    <span className="hint">
      {main}
      {example && <span className="example"><b>Example:</b> {example}</span>}
    </span>
  );
}

/**
 * One field. A plain field is its label, the box, then a short note. A question (`ask`) is set
 * larger, with its explanation directly under it and the answer after that. `group` is for
 * controls that are not a single box (a searchable list, a set of choices).
 */
function Fld({ label, required, hint, error, ask, group, wide, children }: {
  label: string; required?: boolean; hint?: string; error?: string; ask?: boolean; group?: boolean; wide?: boolean; children: ReactNode;
}) {
  const Tag = group ? 'div' : 'label';
  return (
    <Tag className={['field', ask && 'ask', wide && 'span-2'].filter(Boolean).join(' ')}>
      <Label text={label} required={required} />
      {ask && <Hint text={hint} />}
      {children}
      {error ? <span className="error" role="alert">{error}</span> : !ask ? <Hint text={hint} /> : null}
    </Tag>
  );
}

/** A few fixed answers, shown as buttons: one may be picked, and picking it again clears it. */
function Choices({ label, options, value, onChange, disabled, invalid }: {
  label: string; options: Choice[]; value: string; onChange: (v: string) => void; disabled?: boolean; invalid?: boolean;
}) {
  const name = useId();
  return (
    <div className="choices" role="radiogroup" aria-label={label} aria-invalid={invalid || undefined}>
      {options.map((o) => (
        <label key={o.value} className="choice">
          <input type="radio" name={name} checked={value === o.value} disabled={disabled} aria-invalid={invalid || undefined}
            onChange={() => onChange(o.value)} onClick={() => { if (value === o.value) onChange(''); }} />
          {value === o.value && <Check aria-hidden />}
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}

/** Several answers may apply: each is a button that stays pressed. */
function MultiChoices({ label, options, value, onChange, disabled, invalid }: {
  label: string; options: Choice[]; value: string[]; onChange: (v: string[]) => void; disabled?: boolean; invalid?: boolean;
}) {
  return (
    <div className="choices" role="group" aria-label={label} aria-invalid={invalid || undefined}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <label key={o.value} className="choice">
            <input type="checkbox" checked={on} disabled={disabled} aria-invalid={invalid || undefined}
              onChange={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])} />
            {on && <Check aria-hidden />}
            <span>{o.label}</span>
          </label>
        );
      })}
    </div>
  );
}

// ── Fields that are answered once for the section ────────────────────────────

/** A tick box that answers a whole list: "we have none". It cannot be ticked while the list has entries. */
export function ConfirmField({ field, checked, onChange, blocked, error }: { field: FormField; checked: boolean; onChange: (on: boolean) => void; blocked: boolean; error?: string }) {
  return (
    <div className="confirm" data-on={checked || undefined}>
      <label className="check">
        <input type="checkbox" checked={checked} disabled={blocked} aria-invalid={error ? true : undefined} onChange={(e) => onChange(e.target.checked)} />
        <span>{field.label}</span>
      </label>
      {error ? <span className="error" role="alert">{error}</span>
        : <span className="hint">{blocked ? 'You have entries saved below. Delete them first if you have none after all.' : field.hint}</span>}
    </div>
  );
}

export function ScalarField({ field: f, values, set, ctx, locked, errors }: {
  field: FormField; values: Values; set: (key: string, v: string | string[]) => void; ctx: Ctx; locked: boolean; errors: Record<string, string>;
}) {
  const value = values[f.key];
  const error = errors[f.key];
  const otherKey = `${f.key}Other`;
  const otherLabel = `Other ${f.label.toLowerCase()}`;
  const other = (picked: boolean) => picked && (
    f.otherOptions ? (
      <Fld label={otherLabel} required hint="Search for the one you use." error={errors[otherKey]} group>
        <Combobox label={otherLabel} options={f.otherOptions} value={values[otherKey] as string} onChange={(v) => set(otherKey, v)} disabled={locked} invalid={!!errors[otherKey]} />
      </Fld>
    ) : (
      <Fld label={otherLabel} required hint="Tell us in your own words." error={errors[otherKey]}>
        <Input value={values[otherKey] as string} maxLength={100} aria-invalid={errors[otherKey] ? true : undefined} onChange={(e) => set(otherKey, e.target.value)} />
      </Fld>
    )
  );

  if (f.type === 'multiselect') {
    const picked = value as string[];
    return (
      <>
        <Fld label={f.label} required={f.required} hint={f.hint} error={error} ask group wide>
          <MultiChoices label={f.label} options={f.options ?? []} value={picked} onChange={(v) => set(f.key, v)} disabled={locked} invalid={!!error} />
        </Fld>
        {f.other && other(picked.includes(OTHER))}
      </>
    );
  }
  if (f.type === 'select') {
    return (
      <>
        {fewChoices(f) ? (
          <Fld label={f.label} required={f.required} hint={f.hint} error={error} ask group wide>
            <Choices label={f.label} options={f.options!} value={value as string} onChange={(v) => set(f.key, v)} disabled={locked} invalid={!!error} />
          </Fld>
        ) : f.searchable ? (
          <Fld label={f.label} required={f.required} hint={f.hint} error={error} group>
            <Combobox label={f.label} options={f.options ?? []} value={value as string} disabled={locked} invalid={!!error}
              onChange={(v) => {
                set(f.key, v);
                // A new country has different states and regions.
                if (f.key === 'country' && v !== value) set('region', '');
              }} />
          </Fld>
        ) : (
          <Fld label={f.label} required={f.required} hint={f.hint} error={error}>
            <Select value={value as string} aria-invalid={error ? true : undefined} onChange={(e) => set(f.key, e.target.value)}>
              <option value="">Select…</option>
              {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </Fld>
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
        <Fld label={f.label} required={f.required} hint="Pick the state or region from the list." error={error} group>
          <Combobox label={f.label} options={options} value={value as string} onChange={(v) => set(f.key, v)} disabled={locked} invalid={!!error} />
        </Fld>
      );
    }
    return (
      <Fld label={f.label} required={f.required} hint={country ? 'Type the state, region or province.' : 'Choose the country first.'} error={error}>
        <Input value={value as string} maxLength={100} aria-invalid={error ? true : undefined} onChange={(e) => set(f.key, e.target.value)} />
      </Fld>
    );
  }
  if (f.type === 'textarea') {
    // An answer in the client's own words: the question, what is wanted, then room to write.
    return (
      <Fld label={f.label} required={f.required} hint={f.hint} error={error} ask wide>
        <Textarea value={value as string} maxLength={500} rows={3} aria-invalid={error ? true : undefined} onChange={(e) => set(f.key, e.target.value)} />
      </Fld>
    );
  }
  return (
    <Fld label={f.label} required={f.required} hint={f.hint} error={error}>
      {f.type === 'number' ? (
        <NumberInput value={value as string} aria-invalid={error ? true : undefined} onChange={(v) => set(f.key, v)} />
      ) : (
        <Input value={value as string} maxLength={200} aria-invalid={error ? true : undefined} onChange={(e) => set(f.key, e.target.value)} />
      )}
    </Fld>
  );
}

// ── Fields of one entry in a list ────────────────────────────────────────────

/** One question of an entry, or of a line inside an entry, with its note or what is wrong with the answer. */
function Question({ c, row, patch, problems, at = '', ctx, notes = true, compact }: {
  c: Col; row: Row; patch: (changes: Row) => void; problems: Record<string, string>; at?: string; ctx: Ctx; notes?: boolean;
  /** Inside a line: every choice is a dropdown, so the line stays on one row. */
  compact?: boolean;
}) {
  const label = labelOf(c);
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
      // A product the client sells that is not in their recipe list: typed, and flagged for the consultant.
      return (
        <div className="stack-sm">
          <Fld label={label} required={c.required} hint={`Type the name of the ${what}. It is not in your list, so your consultant will check it before it is used.`} error={problem}>
            <Input value={value} maxLength={200} aria-invalid={invalid} onChange={(e) => patch({ [c.key]: e.target.value, [`${c.key}Id`]: UNLISTED })} />
          </Fld>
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
      <Fld label={label} required={c.required} hint={empty ?? hint} error={problem} group>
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
      </Fld>
    );
  }

  if (!compact && fewChoices(c)) {
    return (
      <Fld label={label} required={c.required} hint={hint} error={problem} ask group>
        <Choices label={c.label} options={c.options!} value={value} invalid={!!problem} onChange={(v) => patch({ [c.key]: v })} />
      </Fld>
    );
  }
  if (c.type === 'textarea') {
    return (
      <Fld label={label} required={c.required} hint={hint} error={problem} ask>
        <Textarea value={value} maxLength={1000} rows={3} onChange={(e) => patch({ [c.key]: e.target.value })} />
      </Fld>
    );
  }

  const options = c.type === 'ref' ? ctx.refs(c.from!).map((n) => ({ value: n, label: n })) : c.type === 'month' ? monthOptions(c.range, value) : [...(c.options ?? [])];
  if (c.type === 'ref' && value && !options.some((o) => o.value === value)) options.unshift({ value, label: value });
  const noneYet = c.type === 'ref' && options.length === 0
    ? `Add your ingredients in the ${ctx.forms.find((f) => f.section === c.from!.section)?.title ?? 'Ingredient Information'} section first, then come back here.` : undefined;
  return (
    <div className="stack">
      <Fld label={label} required={c.required} hint={noneYet ?? hint} error={problem}>
        {c.type === 'select' || c.type === 'ref' || c.type === 'month' ? (
          <Select value={value} aria-invalid={invalid} onChange={(e) => patch({ [c.key]: e.target.value })}>
            <option value="">Select…</option>
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        ) : c.type === 'number' ? (
          <NumberInput value={value} aria-invalid={invalid} onChange={(v) => patch({ [c.key]: v })} />
        ) : (
          <Input value={value} maxLength={200} aria-invalid={invalid} onChange={(e) => patch({ [c.key]: e.target.value })} />
        )}
      </Fld>
      {c.other && value === OTHER && (
        <Fld label={`Other ${c.label.toLowerCase()}`} required hint={notes ? 'Tell us in your own words.' : undefined} error={otherProblem}>
          <Input value={cellOf(row, `${c.key}Other`)} maxLength={100} aria-invalid={otherProblem ? true : undefined} onChange={(e) => patch({ [`${c.key}Other`]: e.target.value })} />
        </Fld>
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
    <div className="field ask span-2">
      <Label text={c.label} required={c.required} />
      <Hint text={c.hint} />
      {lines.map((line, i) => (
        <div key={i} className="line-row">
          {sub.filter((s) => asked(s, line)).map((s) => (
            <div key={s.key} className={s.source ? 'line-cell wide' : 'line-cell'}>
              {/* The note under each question is given once, on the first line. */}
              <Question c={s} row={line} at={`${c.key}.${i}.`} problems={problems} ctx={ctx} notes={i === 0} compact
                patch={(changes) => setLines(lines.map((l, j) => (j === i ? { ...l, ...changes } : l)))} />
            </div>
          ))}
          <Button variant="ghost" size="small" className="line-remove" aria-label={`Remove ${cellOf(line, sub[0]!.key) || `${name} ${i + 1}`}`}
            onClick={() => setLines(lines.filter((_, j) => j !== i))}>
            <Trash2 aria-hidden />Remove
          </Button>
        </div>
      ))}
      {problems[c.key] && <span className="error" role="alert">{problems[c.key]}</span>}
      <div className="row">
        <Button variant="secondary" size="small" onClick={() => setLines([...lines, emptyRow(sub)])}><Plus aria-hidden />Add {lines.length ? 'another' : articleFor(name)} {name}</Button>
        {ref && !ctx.staff && <Button variant="ghost" size="small" onClick={() => onAddMissing(ref)}>Not in your list? Add a new {SOURCE[ref.source!].what}</Button>}
      </div>
    </div>
  );
}

/** The questions of one entry, laid out two to a row, with lists and written answers across both. */
function EntryQuestions({ cols, draft, patch, problems, ctx, onAddMissing }: {
  cols: Col[]; draft: Row; patch: (changes: Row) => void; problems: Record<string, string>; ctx: Ctx; onAddMissing?: (lines: Col, ref: Col) => void;
}) {
  return (
    <div className="onb-form">
      {cols.filter((c) => asked(c, draft)).map((c) =>
        c.type === 'lines' ? (
          <LinesField key={c.key} c={c} row={draft} patch={patch} problems={problems} ctx={ctx} onAddMissing={(ref) => onAddMissing?.(c, ref)} />
        ) : (
          <div key={c.key} className={c.type === 'textarea' || fewChoices(c) ? 'span-2' : undefined}>
            <Question c={c} row={draft} patch={patch} problems={problems} ctx={ctx} />
          </div>
        ),
      )}
    </div>
  );
}

/**
 * Adds an ingredient or packaging item that turns out to be missing while a recipe is being
 * entered. It is saved in its own section (Ingredient Information, Packaging Information),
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
        <EntryQuestions cols={cols} draft={draft} problems={problems} ctx={ctx}
          patch={(changes) => {
            setDraft((d) => ({ ...d, ...changes }));
            setProblems((p) => Object.fromEntries(Object.entries(p).filter(([k]) => !(k in changes))));
          }} />
        {add.error && <Banner tone="error">{errorMessage(add.error)}</Banner>}
      </div>
    </Modal>
  );
}

/**
 * A list filled in one entry at a time. The entry form comes first; underneath it, every record
 * saved so far is listed with its details, and each can be edited or deleted. A record is saved
 * the moment it is added, so nothing is lost if the client stops there.
 */
export function ItemsField({ field, section, rows, onChange, onPending, onImported, ctx, locked, error }: {
  field: FormField; section: string; rows: Row[]; onChange: (rows: Row[]) => void; onPending: (what: string | null) => void;
  onImported: (rows: Record<string, unknown>[]) => void; ctx: Ctx; locked: boolean; error?: string;
}) {
  const cols = field.columns!;
  const item = field.itemName ?? 'entry';
  const plural = pluralOf(item);
  const article = articleFor(item);
  /** A new entry opens with one empty line wherever lines are required, so the first pick is in view. */
  const fresh = (): Row => ({ ...emptyRow(cols), ...Object.fromEntries(cols.filter((c) => c.type === 'lines' && c.required).map((c) => [c.key, [emptyRow(c.columns!)]])) });
  // The entry form is open from the start, except where most clients have nothing to add.
  const [editing, setEditing] = useState<number | 'new' | null>(locked || field.startClosed ? null : 'new');
  const [draft, setDraft] = useState<Row>(fresh);
  const [problems, setProblems] = useState<Record<string, string>>({});
  // The lines, and the pick within them, that a missing record is being added for.
  const [adding, setAdding] = useState<{ lines: Col; ref: Col } | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const started = editing !== null && (editing !== 'new' ? JSON.stringify(draft) !== JSON.stringify({ ...emptyRow(cols), ...rows[editing] }) : JSON.stringify(draft) !== JSON.stringify(fresh()));
  useEffect(() => {
    onPending(started ? `${article} ${item}` : null);
    return () => onPending(null);
  }, [started]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (locked) setEditing(null); }, [locked]);

  const open = (which: number | 'new', focus = true) => {
    setDraft(which === 'new' ? fresh() : { ...emptyRow(cols), ...rows[which] });
    setProblems({});
    setEditing(which);
    if (focus) {
      requestAnimationFrame(() => {
        editor.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        editor.current?.querySelector<HTMLElement>('input, select, textarea')?.focus({ preventScroll: true });
      });
    }
  };
  /** After an edit or a cancel: back to an empty form, or closed where the list starts closed. */
  const rest = () => (field.startClosed ? setEditing(null) : open('new', false));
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
      rest();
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

  // The first summary column names the record and the second sits under it; the rest are its details.
  const columns = (field.summary ?? cols.slice(0, 4).map((c) => c.key)).map((k) => cols.find((c) => c.key === k)).filter((c): c is Col => !!c);
  const title = columns[0];
  const cell = (c: Col, row: Row) => {
    if (c.type === 'lines') {
      const n = linesOf(row, c.key).length;
      return n ? `${n} ${n === 1 ? c.lineName ?? 'line' : pluralOf(c.lineName ?? 'line')}` : '';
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
    <section className="onb-card stack-lg">
      <div className="row-between">
        <h2>
          {field.label}
          {field.basis && <span className={`badge ${field.basis === 'projected' ? 'warn' : 'good'}`}>{field.basis === 'projected' ? 'Projected' : 'Actual'}</span>}
        </h2>
      </div>
      {field.hint && <p className="muted" style={{ maxWidth: '68ch', marginTop: -12 }}>{field.hint}</p>}

      {editing !== null ? (
        // Enter saves the entry; it must not move on to the next section.
        <div className="entry-form" ref={editor} data-editing={editing !== 'new' || undefined}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); e.stopPropagation(); commit(); } }}>
          <h3>{editing === 'new' ? `Add ${rows.length ? 'another' : article} ${item}` : `Edit ${nameOf(rows[editing] ?? draft)}`}</h3>
          <EntryQuestions cols={cols} draft={draft} patch={patch} problems={problems} ctx={ctx} onAddMissing={(lines, ref) => setAdding({ lines, ref })} />
          {Object.keys(problems).length > 0 && <Banner tone="error">Some answers above need attention before this {item} can be saved.</Banner>}
          <div className="row">
            <Button onClick={commit}>{editing === 'new' ? <><Plus aria-hidden />Save {item}</> : 'Save changes'}</Button>
            {(editing !== 'new' || started || field.startClosed) && (
              <Button variant="ghost" onClick={rest}>{editing === 'new' && !started ? 'Close' : editing === 'new' ? 'Clear' : 'Cancel'}</Button>
            )}
          </div>
          {adding && <AddMissing source={adding.ref.source!} ctx={ctx} onClose={() => setAdding(null)} onAdded={pickAdded} />}
        </div>
      ) : (
        !locked && <div><Button variant="secondary" onClick={() => open('new')}><Plus aria-hidden />Add {rows.length ? 'another' : article} {item}</Button></div>
      )}
      {error && <span className="error" role="alert">{error}</span>}
      {field.upload && !locked && !ctx.staff && <UploadEntries field={field} section={section} ctx={ctx} blocked={started} onImported={(added) => { rest(); onImported(added); }} />}

      {(rows.length > 0 || !field.startClosed) && (
        <div className="stack">
          <div className="records-bar">
            <List aria-hidden /><h3>{ctx.staff ? 'Saved' : 'Your Saved'} {plural.replace(/^./, (c) => c.toUpperCase())}</h3>
            <span className="badge">{rows.length}</span>
          </div>
          {rows.length === 0 ? (
            <p className="records-empty">
              {field.orNone ? `Nothing saved yet. Each ${item} you save appears here. If you have none, tick the box above.`
                : field.required ? `Nothing saved yet. Each ${item} you save appears here, where you can edit or delete it.`
                : `Nothing saved yet. Each ${item} you save appears here. This section may be left empty.`}
            </p>
          ) : (
            <div className="table-wrap records-table">
              <table className="table cards compact">
                <thead>
                  <tr>
                    {columns.map((c) => <th key={c.key} className={c.type === 'number' && !c.key.endsWith('Qty') ? 'num' : undefined}>{labelOf(c)}</th>)}
                    {!locked && <th className="num">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} data-editing={editing === i || undefined}>
                      {columns.map((c, j) => (
                        <td key={c.key} className={c.type === 'number' && !c.key.endsWith('Qty') ? 'num' : undefined} data-label={j ? c.label : undefined}>
                          {j ? cell(c, r) : <strong>{nameOf(r)}</strong>}
                        </td>
                      ))}
                      {!locked && (
                        <td className="num cell-actions">
                          <Button variant="ghost" size="small" className="edit-soft" aria-label={`Edit ${nameOf(r)}`} onClick={() => open(i)}><Pencil aria-hidden />Edit</Button>
                          <Button variant="ghost" size="small" className="delete-soft" aria-label={`Delete ${nameOf(r)}`} title="Delete"
                            onClick={() => {
                              if (!window.confirm(`Delete ${nameOf(r)} from ${ctx.staff ? 'the client’s' : 'your'} list?`)) return;
                              if (editing !== null && editing !== 'new') rest();
                              onChange(rows.filter((_, j) => j !== i));
                            }}>
                            <Trash2 aria-hidden />
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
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
    <div className="upload-entries">
      <h3>Or upload a spreadsheet</h3>
      <p className="muted small" style={{ maxWidth: '68ch' }}>
        An Excel (.xlsx) or CSV file with one row for each product and month, under the column names <code>{columns.join(', ')}</code>. The period is the month, written like {periodAgo(1)}.
        Rows are added to your saved records. If any row has a problem, nothing is added and you are told which.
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
        <Button variant="secondary" size="small" busy={run.isPending} disabled={blocked} onClick={() => fileRef.current?.click()}><Upload aria-hidden />Upload a spreadsheet</Button>
        <a className="btn ghost small" href={template} download="sales-template.csv">Download a template</a>
      </div>
      {blocked && <span className="muted small">Save or clear the record you have started before uploading a file.</span>}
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
