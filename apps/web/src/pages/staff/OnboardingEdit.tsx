import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage, isStale } from '../../lib/api';
import { useUnsavedChanges } from '../../lib/unsaved';
import { Banner, Button, useToast } from '../../components/ui';
import { ConfirmField, ItemsField, ScalarField } from '../public/onboarding/fields';
import { toPayload, toValues, type Ctx, type Form, type Row, type Values } from '../public/onboarding/model';

export type SyncResult = {
  sections: string[]; created: Record<string, number>; changes: { added: string[]; updated: string[]; removed: string[] };
  skipped: { section: string; item: string; reason: string }[]; affected: { id: string; name: string; status: string; changedSinceApproval: boolean }[]; failed?: string;
};
/** What a save did to the costing records, in a sentence. */
export function syncSummary(r: SyncResult | undefined): string {
  if (!r) return '';
  if (r.failed) return r.failed;
  const n = (list: string[], word: string) => (list.length ? `${list.length} ${word}` : '');
  const did = [n(r.changes.added, 'added'), n(r.changes.updated, 'updated'), n(r.changes.removed, 'taken out')].filter(Boolean).join(', ');
  if (!did) return '';
  const approved = r.affected.filter((a) => a.changedSinceApproval).length;
  return `Costing records: ${did}.${r.affected.length ? ` ${r.affected.length} costing${r.affected.length === 1 ? '' : 's'} recalculated${approved ? `; ${approved} approved version${approved === 1 ? ' is' : 's are'} kept and marked as changed` : ''}.` : ''}`;
}

export type EditableSubmission = { payload: Record<string, unknown>; status: string; row_version: number };

/**
 * A section's answers, open for the team to change for the client. It is the client's own
 * form: the same questions, choices and checks. Nothing is saved until Save changes, and the
 * whole section is then saved in one step, which the activity log records.
 */
export function SectionEditor({ businessId, form, submission, prefill, ctx, onDone, onDirty }: {
  businessId: string; form: Form; submission?: EditableSubmission; prefill?: Record<string, unknown>; ctx: Ctx; onDone: () => void;
  /** Told whether anything here would be lost by leaving. */
  onDirty?: (dirty: boolean) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const old = submission?.payload ?? {};
  // An entry that is not touched is saved back exactly as the client gave it, with anything an earlier form asked for.
  const given = useRef(new WeakMap<Row, unknown>());
  const [values, setValues] = useState<Values>(() => {
    const v = toValues(form, submission?.payload ?? prefill);
    for (const f of form.fields) {
      if (f.type !== 'list' || !Array.isArray(old[f.key])) continue;
      (v[f.key] as Row[]).forEach((row, i) => given.current.set(row, (old[f.key] as unknown[])[i]));
    }
    return v;
  });
  const [saved] = useState(() => JSON.stringify(values));
  // The copy this edit started from. A save is refused if the client or a colleague has saved since.
  const [version] = useState(submission?.row_version ?? 0);
  const [pendingBy, setPendingBy] = useState<Record<string, string | null>>({});
  const pending = Object.values(pendingBy).find(Boolean) ?? null;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const dirty = JSON.stringify(values) !== saved;
  useUnsavedChanges(dirty || !!pending);
  useEffect(() => {
    onDirty?.(dirty || !!pending);
    return () => onDirty?.(false);
  }, [dirty, pending]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: () => {
      const next = toPayload(form, values);
      for (const f of form.fields) {
        if (f.type === 'list') next[f.key] = (next[f.key] as Row[]).map((row) => given.current.get(row) ?? row);
      }
      // Answers kept from an earlier version of the form stay with the section.
      const kept = Object.fromEntries(Object.entries(old).filter(([k]) => !(k in next)));
      return api<{ sync?: Parameters<typeof syncSummary>[0] }>(`/v1/businesses/${businessId}/submissions/${form.section}`, { method: 'PUT', body: { payload: { ...kept, ...next }, rowVersion: version } });
    },
    onSuccess: (r) => {
      // The costing modules read what was just saved, so everything on screen is read again.
      toast([`${form.title} saved.`, syncSummary(r.sync)].filter(Boolean).join(' '));
      qc.invalidateQueries();
      onDone();
    },
    onError: (e) => {
      // The server names the answers a submitted or validated section still needs.
      if (e instanceof ApiError && e.fields) setErrors(e.fields);
    },
  });

  const set = (key: string, v: string | string[] | Row[]) => {
    setValues((prev) => ({ ...prev, [key]: v }));
    setErrors((e) => (key in e ? Object.fromEntries(Object.entries(e).filter(([k]) => k !== key)) : e));
  };
  const plain = form.fields.filter((f) => f.type !== 'list' && f.type !== 'confirm');
  const cancel = () => {
    if ((dirty || pending) && !window.confirm('Discard the changes you have made to this section?')) return;
    onDone();
  };

  return (
    <div className="onb-edit stack-lg">
      <Banner tone="info">
        You are adding to or changing this section for the client. What you save goes straight to the costing modules, and the client sees it in their onboarding portal.
        {submission?.status === 'submitted' || submission?.status === 'validated' ? ` The section stays ${submission.status}, so it must still be complete when you save.` : ''}
      </Banner>
      {plain.length > 0 && (
        <div className="onb-form">
          {plain.map((f) => <ScalarField key={f.key} field={f} values={values} set={set} ctx={ctx} locked={false} errors={errors} />)}
        </div>
      )}
      {form.fields.map((f) =>
        f.type === 'list' && f.orNone && values[f.orNone] === 'yes' ? null
        : f.type === 'confirm' ? (
          <ConfirmField key={f.key} field={f} checked={values[f.key] === 'yes'} onChange={(on) => set(f.key, on ? 'yes' : '')} error={errors[f.key]}
            blocked={form.fields.some((l) => l.orNone === f.key && (values[l.key] as Row[]).length > 0)} />
        ) : f.type === 'list' && f.layout === 'items' ? (
          <ItemsField key={f.key} field={f} section={form.section} rows={values[f.key] as Row[]} onChange={(rows) => set(f.key, rows)} error={errors[f.key]}
            onPending={(what) => setPendingBy((p) => ({ ...p, [f.key]: what }))} onImported={() => undefined} ctx={ctx} locked={false} />
        ) : null,
      )}
      {save.error && (
        <Banner tone="error">
          {errorMessage(save.error)}
          {isStale(save.error) && ' Choose Cancel, then Edit again, to start from the latest answers.'}
        </Banner>
      )}
      {pending && <Banner tone="warn">You have started {pending} that is not in the list yet. Save it, or clear it, before saving the section.</Banner>}
      <div className="row onb-edit-actions">
        <Button busy={save.isPending} disabled={!dirty || !!pending} onClick={() => save.mutate()}>Save changes</Button>
        <Button variant="secondary" onClick={cancel}>Cancel</Button>
        {dirty && !pending && <span className="muted small">Changes are not saved until you choose Save changes.</span>}
      </div>
    </div>
  );
}
