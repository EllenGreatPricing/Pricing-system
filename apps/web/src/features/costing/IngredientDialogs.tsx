import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../../lib/api';
import { unitLabel } from '../../lib/format';
import { Banner, Button, ErrorBanner, Field, Modal, Select, Textarea } from '../../components/ui';
import { fileToCsv, IMPORT_ACCEPT } from '../../lib/spreadsheet';
import type { Ingredient, Recalculated } from './shared';

export function ImportModal({ base, onClose, onDone }: { base: string; onClose: () => void; onDone: (r: { imported: number; recalculated: Recalculated }) => void }) {
  const [csv, setCsv] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const run = useMutation({ mutationFn: () => api<{ imported: number; recalculated: Recalculated }>(`${base}/ingredients/import`, { csv }), onSuccess: onDone });
  const rows: { row: number; fields: Record<string, string> }[] | undefined = run.error instanceof ApiError ? run.error.body?.rows : undefined;

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title="Import ingredients"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={run.isPending} disabled={!csv.trim()} onClick={() => run.mutate()}>Import ingredients</Button>
        </>
      }
    >
      <div className="stack">
        <p>
          Use an Excel (.xlsx) or CSV file with a header row. Required columns: <code>name</code>, <code>purchase_unit</code>, <code>qty_per_pack</code>, <code>standard_unit</code>, <code>price</code>.
          Optional: <code>category</code>, <code>pack_count</code>, <code>usable_qty</code>, <code>yield_pct</code>, <code>yield_method</code>, <code>costing_method</code>, <code>density_g_per_ml</code>, <code>price_date</code> (YYYY-MM-DD), <code>supplier</code>, <code>notes</code>.
        </p>
        <p className="muted small">If any row has a problem, nothing is imported, so you can fix the file and try again. From an Excel workbook, the first sheet is read.</p>
        <Field label="Excel or CSV file" error={fileError ?? undefined}>
          <input
            type="file"
            accept={IMPORT_ACCEPT}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setFileError(null);
              try {
                setCsv(await fileToCsv(file));
              } catch (err) {
                setFileError(errorMessage(err));
              }
            }}
          />
        </Field>
        <Field label="Or paste the CSV">
          <Textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={8} placeholder={'name,purchase_unit,qty_per_pack,standard_unit,price\nRice,kg,50,g,90000'} />
        </Field>
        {run.error && !rows && <ErrorBanner error={run.error} />}
        {rows && (
          <Banner tone="error">
            {errorMessage(run.error)}
            <ul>
              {rows.slice(0, 20).map((r) => (
                <li key={r.row}>Row {r.row}: {Object.entries(r.fields).map(([k, v]) => `${k} — ${v}`).join('; ')}</li>
              ))}
              {rows.length > 20 && <li>and {rows.length - 20} more</li>}
            </ul>
          </Banner>
        )}
      </div>
    </Modal>
  );
}

/** U4: fold a duplicate into the ingredient that is kept. Recipe lines move over; the duplicate is retired. */
export function MergeModal({ source, options, onClose, onDone }: {
  source: Ingredient; options: Ingredient[]; onClose: () => void;
  onDone: (r: { kept: Ingredient; linesMoved: number; recalculated: Recalculated }) => void;
}) {
  const norm = (n: string) => n.trim().toLowerCase().replace(/\s+/g, ' ');
  // A same-named ingredient is the likely choice, so it comes first.
  const sorted = [...options].sort((a, b) => Number(norm(b.name) === norm(source.name)) - Number(norm(a.name) === norm(source.name)) || a.name.localeCompare(b.name));
  const [target, setTarget] = useState(sorted[0]?.id ?? '');
  const merge = useMutation({
    mutationFn: () => api<{ kept: Ingredient; linesMoved: number; recalculated: Recalculated }>(`/v1/ingredients/${source.id}/merge-into`, { body: { targetId: target } }),
    onSuccess: onDone,
  });
  const kept = options.find((o) => o.id === target);
  return (
    <Modal open onClose={onClose} title={`Merge ${source.name} into another ingredient`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!target} busy={merge.isPending} onClick={() => merge.mutate()}>Merge</Button></>}>
      <div className="stack">
        <Field label="Keep this ingredient">
          <Select value={target} onChange={(e) => setTarget(e.target.value)} autoFocus>
            {sorted.map((o) => <option key={o.id} value={o.id}>{o.name}{o.supplier ? ` (${o.supplier})` : ''}</option>)}
          </Select>
        </Field>
        <p>
          Every recipe that uses <strong>{source.name}</strong> will use <strong>{kept?.name ?? 'the kept ingredient'}</strong> and its price instead, and is recalculated.
          {' '}{source.name} is then retired; it can be restored, but its recipe lines stay with {kept?.name ?? 'the kept ingredient'}.
        </p>
        {kept && kept.standard_unit !== source.standard_unit && (
          <Banner tone="warn">The two are measured in different units ({unitLabel(source.standard_unit)} and {unitLabel(kept.standard_unit)}). Check the recipe quantities after merging.</Banner>
        )}
        {merge.error && <ErrorBanner error={merge.error} />}
      </div>
    </Modal>
  );
}
