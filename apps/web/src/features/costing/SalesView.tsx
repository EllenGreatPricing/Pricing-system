import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../../lib/api';
import { basePath, canEdit, type Scope } from '../../lib/scope';
import { currentPeriod, monthLabel, naira, plain } from '../../lib/format';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, Modal, NumberInput, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { ReadOnlyNotice, type Recipe } from './shared';

type Sale = {
  id: string; product_id: string | null; product_name: string; period: string; qty_sold: string; revenue: string;
  matched: boolean; reviewed: boolean; row_version: number;
};

export function SalesView({ scope }: { scope: Scope }) {
  const base = basePath(scope);
  const qc = useQueryClient();
  const toast = useToast();
  const staff = scope.kind === 'staff';
  const editable = canEdit(scope);
  const [period, setPeriod] = useState('');
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);

  const sales = useQuery({
    queryKey: ['sales', base, period],
    queryFn: () => api<{ items: Sale[] }>(`${base}/sales${period ? `?period=${period}` : ''}`),
  });
  const recipes = useQuery({ queryKey: ['recipes', base], queryFn: () => api<{ items: Recipe[] }>(`${base}/recipes`), enabled: staff });
  const refresh = () => qc.invalidateQueries({ queryKey: ['sales', base] });

  const review = useMutation({
    mutationFn: (v: { sale: Sale; productId?: string | null; reviewed?: boolean }) =>
      api(`/v1/sales/${v.sale.id}`, { method: 'PATCH', body: { rowVersion: v.sale.row_version, productId: v.productId, reviewed: v.reviewed } }),
    onSuccess: refresh,
  });

  const items = sales.data?.items ?? [];
  const unmatched = items.filter((s) => !s.matched).length;
  const unreviewed = items.filter((s) => s.matched && !s.reviewed).length;

  return (
    <div className="stack">
      <ReadOnlyNotice scope={scope} />
      {unmatched > 0 && (
        <Banner tone="warn">
          {unmatched} sales line{unmatched === 1 ? '' : 's'} could not be matched to a recipe and {unmatched === 1 ? 'is' : 'are'} left out of the analysis.
          {staff ? ' Choose the matching recipe in the table below.' : ' Your consultant will match them.'}
        </Banner>
      )}
      {staff && unreviewed > 0 && (
        <Banner tone="info">{unreviewed} matched line{unreviewed === 1 ? ' has' : 's have'} not been reviewed. Menu engineering skips unreviewed sales.</Banner>
      )}
      <Panel
        title="Sales by product"
        actions={
          <>
            <Field label="Month">
              <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Filter by month" />
            </Field>
            {period && <Button variant="ghost" size="small" onClick={() => setPeriod('')}>All months</Button>}
            {editable && <Button variant="secondary" onClick={() => setImporting(true)}>Import CSV</Button>}
            {editable && <Button onClick={() => setAdding(true)}>Add sales line</Button>}
          </>
        }
        flush
      >
        <ErrorBanner error={sales.error ?? review.error} />
        {sales.isLoading ? (
          <div className="panel-body"><Loading /></div>
        ) : items.length === 0 ? (
          <Empty title={period ? `No sales for ${monthLabel(period)}` : 'No sales recorded'}>
            Record units sold and revenue per product each month. These drive contribution, break-even and menu engineering.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Month</th>
                  <th>Product</th>
                  <th className="num">Units sold</th>
                  <th className="num">Revenue</th>
                  <th>Matched recipe</th>
                  <th>{staff ? 'Reviewed' : 'Status'}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id} style={!s.matched ? { background: 'var(--warn-wash)' } : undefined}>
                    <td>{monthLabel(s.period)}</td>
                    <td>{s.product_name}</td>
                    <td className="num">{plain(s.qty_sold)}</td>
                    <td className="num">{naira(s.revenue)}</td>
                    <td style={{ minWidth: 180 }}>
                      {staff ? (
                        <Select
                          aria-label={`Recipe for ${s.product_name}`}
                          value={s.product_id ?? ''}
                          onChange={(e) => review.mutate({ sale: s, productId: e.target.value || null })}
                        >
                          <option value="">Not matched</option>
                          {(recipes.data?.items ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                        </Select>
                      ) : s.matched ? 'Matched' : <Status value="pending" label="Not matched" />}
                    </td>
                    <td>
                      {staff ? (
                        <label className="check small">
                          <input type="checkbox" checked={s.reviewed} disabled={!s.matched} onChange={(e) => review.mutate({ sale: s, reviewed: e.target.checked })} />
                          {s.reviewed ? 'Reviewed' : 'Not reviewed'}
                        </label>
                      ) : (
                        <Status value={s.reviewed ? 'validated' : 'review'} label={s.reviewed ? 'Reviewed' : 'Awaiting review'} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {adding && (
        <AddSaleModal
          base={base}
          onClose={() => setAdding(false)}
          onSaved={(s) => {
            toast(s.matched ? 'Sales line added' : 'Sales line added, but it did not match a recipe');
            setAdding(false);
            refresh();
          }}
        />
      )}
      {importing && (
        <ImportSalesModal
          base={base}
          onClose={() => setImporting(false)}
          onDone={(r) => {
            toast(`Imported ${r.imported} lines; ${r.unmatched} not matched`);
            setImporting(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function AddSaleModal({ base, onClose, onSaved }: { base: string; onClose: () => void; onSaved: (s: Sale) => void }) {
  const [f, setF] = useState({ period: currentPeriod(), productName: '', qtySold: '', revenue: '' });
  const save = useMutation({ mutationFn: () => api<Sale>(`${base}/sales`, { body: f }), onSuccess: onSaved });
  return (
    <Modal
      open
      onClose={onClose}
      title="Add sales line"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={save.isPending} disabled={!f.productName || !f.qtySold || !f.revenue} onClick={() => save.mutate()}>Add sales line</Button>
        </>
      }
    >
      <div className="stack">
        <ErrorBanner error={save.error} />
        <div className="grid-form">
          <Field label="Month"><Input type="month" value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} /></Field>
          <Field label="Product" hint="Use the recipe name so it matches"><Input value={f.productName} onChange={(e) => setF({ ...f, productName: e.target.value })} /></Field>
          <Field label="Units sold"><NumberInput value={f.qtySold} onChange={(v) => setF({ ...f, qtySold: v })} /></Field>
          <Field label="Revenue (₦)"><NumberInput value={f.revenue} onChange={(v) => setF({ ...f, revenue: v })} /></Field>
        </div>
      </div>
    </Modal>
  );
}

function ImportSalesModal({ base, onClose, onDone }: { base: string; onClose: () => void; onDone: (r: { imported: number; unmatched: number }) => void }) {
  const [csv, setCsv] = useState('');
  const run = useMutation({ mutationFn: () => api<{ imported: number; matched: number; unmatched: number }>(`${base}/sales/import`, { csv }), onSuccess: onDone });
  const rows: { row: number; fields: Record<string, string> }[] | undefined = run.error instanceof ApiError ? run.error.body?.rows : undefined;
  return (
    <Modal
      open
      wide
      onClose={onClose}
      title="Import sales"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={run.isPending} disabled={!csv.trim()} onClick={() => run.mutate()}>Import sales</Button>
        </>
      }
    >
      <div className="stack">
        <p>Use a CSV file with the columns <code>period</code> (YYYY-MM), <code>product</code>, <code>qty_sold</code> and <code>revenue</code>. Products are matched to recipes by name.</p>
        <p className="muted small">If any row has a problem, nothing is imported.</p>
        <Field label="CSV file">
          <input type="file" accept=".csv,text/csv" onChange={async (e) => { const file = e.target.files?.[0]; if (file) setCsv(await file.text()); }} />
        </Field>
        <Field label="Or paste the CSV">
          <Textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={8} placeholder={'period,product,qty_sold,revenue\n2026-11,Jollof rice,320,960000'} />
        </Field>
        {run.error && !rows && <ErrorBanner error={run.error} />}
        {rows && (
          <Banner tone="error">
            {errorMessage(run.error)}
            <ul>
              {rows.slice(0, 20).map((r) => <li key={r.row}>Row {r.row}: {Object.entries(r.fields).map(([k, v]) => `${k} — ${v}`).join('; ')}</li>)}
            </ul>
          </Banner>
        )}
      </div>
    </Modal>
  );
}
