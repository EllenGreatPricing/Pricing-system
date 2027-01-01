import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../../lib/api';
import { basePath, canEdit, type Scope } from '../../lib/scope';
import { currentPeriod, isPeriod, monthLabel, naira, plain, sym } from '../../lib/format';
import { fileToCsv, IMPORT_ACCEPT } from '../../lib/spreadsheet';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, Modal, NumberInput, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { FromOnboarding, onboardingPath, ReadOnlyNotice, isDecimal, trimZeros, type Recipe } from './shared';

type Sale = {
  id: string; product_id: string | null; product_name: string; period: string; qty_sold: string; revenue: string;
  matched: boolean; reviewed: boolean; row_version: number;
  /** Tied to a record of the client's onboarding (Product Sales Information), which is where its figures are changed. */
  from_onboarding?: boolean;
};
type Projections = { figures: { id: string; period: string; monthly_revenue: string; monthly_expenses: string; assumptions: string | null }[] };

export function SalesView({ scope }: { scope: Scope }) {
  const base = basePath(scope);
  const qc = useQueryClient();
  const toast = useToast();
  const staff = scope.kind === 'staff';
  const editable = canEdit(scope, 'sales');
  const [period, setPeriod] = useState('');
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState<Sale | null>(null);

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
    onError: refresh,
  });
  const remove = useMutation({
    mutationFn: (s: Sale) => api(`/v1/sales/${s.id}/void`, { method: 'POST' }),
    onSuccess: () => { toast('Sales line removed. It stays in the activity log.'); refresh(); },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  const items = sales.data?.items ?? [];
  const unmatched = items.filter((s) => !s.matched).length;
  const unreviewed = items.filter((s) => s.matched && !s.reviewed).length;

  return (
    <div className="stack">
      <ReadOnlyNotice scope={scope} />
      {unmatched > 0 && (
        <Banner tone="warn">
          {unmatched} sales line{unmatched === 1 ? '' : 's'} could not be matched to a recipe and {unmatched === 1 ? 'is' : 'are'} left out of the product analysis. {unmatched === 1 ? 'It still counts' : 'They still count'} in the totals for all sales.
          {staff ? ' Choose the matching recipe in the table below.' : ' Your consultant will match them.'}
        </Banner>
      )}
      {staff && unreviewed > 0 && (
        <Banner tone="info">{unreviewed} matched line{unreviewed === 1 ? ' has' : 's have'} not been reviewed. Menu engineering skips unreviewed sales.</Banner>
      )}
      <Panel
        title={staff ? <div className="row"><h3>Sales by product</h3><Status value="active" label="Actual" /></div> : 'Sales by product'}
        actions={
          <>
            <Field label="Month">
              <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Filter by month" />
            </Field>
            {period && <Button variant="ghost" size="small" onClick={() => setPeriod('')}>All months</Button>}
            {editable && <Button variant="secondary" onClick={() => setImporting(true)}>Import file</Button>}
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
                  {staff && <th />}
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id} style={!s.matched ? { background: 'var(--warn-wash)' } : undefined}>
                    <td>{monthLabel(s.period)}</td>
                    <td>{s.product_name}{staff && s.from_onboarding && <> <FromOnboarding /></>}</td>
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
                    {staff && (
                      <td className="num">
                        {scope.kind === 'staff' && s.from_onboarding
                          ? <Link className="btn ghost small" to={onboardingPath(scope.businessId, 'sales_history')}>Edit in onboarding</Link>
                          : <Button variant="ghost" size="small" onClick={() => setEditing(s)}>Correct</Button>}
                        <Button variant="ghost" size="small" onClick={() => { if (confirm(`Remove the ${monthLabel(s.period)} sales line for ${s.product_name}? Use this for a line entered by mistake.`)) remove.mutate(s); }}>Remove</Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {scope.kind === 'staff' && <ProjectedSales base={base} businessId={scope.businessId} />}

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
            toast(`Imported ${r.imported} line${r.imported === 1 ? '' : 's'}${r.replaced ? `, replacing ${r.replaced}` : ''}${r.skipped ? `, skipped ${r.skipped} already recorded` : ''}; ${r.unmatched} not matched`);
            setImporting(false);
            refresh();
          }}
        />
      )}
      {editing && (
        <EditSaleModal
          sale={editing}
          onClose={() => setEditing(null)}
          onSaved={() => { toast('Sales line corrected. Review it again before it is used in menu engineering.'); setEditing(null); refresh(); }}
        />
      )}
    </div>
  );
}

/** Sales already exist for this product and month: the user chooses what happens, nothing is double counted. */
function DuplicateChoice({ error, busy, onChoose }: { error: unknown; busy: boolean; onChoose: (mode: 'replace' | 'skip') => void }) {
  if (!(error instanceof ApiError) || error.code !== 'DUPLICATE_SALES') return null;
  return (
    <Banner tone="warn">
      Sales are already recorded for {error.fields?.duplicates ?? 'some of these products and months'}. Adding them again would count those sales twice.
      <div className="row" style={{ marginTop: 8 }}>
        <Button size="small" variant="secondary" busy={busy} onClick={() => onChoose('replace')}>Replace the earlier figures</Button>
        <Button size="small" variant="secondary" busy={busy} onClick={() => onChoose('skip')}>Keep the earlier figures</Button>
      </div>
    </Banner>
  );
}

function EditSaleModal({ sale, onClose, onSaved }: { sale: Sale; onClose: () => void; onSaved: () => void }) {
  const [qty, setQty] = useState(trimZeros(sale.qty_sold));
  const [revenue, setRevenue] = useState(trimZeros(sale.revenue));
  const save = useMutation({
    mutationFn: () => api(`/v1/sales/${sale.id}`, { method: 'PATCH', body: { rowVersion: sale.row_version, qtySold: qty, revenue } }),
    onSuccess: onSaved,
  });
  return (
    <Modal open onClose={onClose} title={`Correct ${sale.product_name}, ${monthLabel(sale.period)}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button busy={save.isPending} disabled={!isDecimal(qty) || !isDecimal(revenue)} onClick={() => save.mutate()}>Save correction</Button></>}>
      <div className="stack">
        <ErrorBanner error={save.error} />
        <p className="muted small">The earlier figures stay in the activity log.</p>
        <div className="grid-form">
          <Field label="Units sold"><NumberInput value={qty} onChange={setQty} /></Field>
          <Field label={`Revenue (${sym()})`}><NumberInput value={revenue} onChange={setRevenue} /></Field>
        </div>
      </div>
    </Modal>
  );
}

function AddSaleModal({ base, onClose, onSaved }: { base: string; onClose: () => void; onSaved: (s: Sale) => void }) {
  const [f, setF] = useState({ period: currentPeriod(), productName: '', qtySold: '', revenue: '' });
  const save = useMutation({ mutationFn: (mode?: 'replace' | 'skip') => api<Sale>(`${base}/sales${mode ? `?onDuplicate=${mode}` : ''}`, { body: f }), onSuccess: onSaved });
  const duplicate = save.error instanceof ApiError && save.error.code === 'DUPLICATE_SALES';
  return (
    <Modal
      open
      onClose={onClose}
      title="Add sales line"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={save.isPending} disabled={!f.productName.trim() || !isDecimal(f.qtySold) || !isDecimal(f.revenue) || !isPeriod(f.period)} onClick={() => save.mutate(undefined)}>Add sales line</Button>
        </>
      }
    >
      <div className="stack">
        {duplicate ? <DuplicateChoice error={save.error} busy={save.isPending} onChoose={(m) => (m === 'skip' ? onClose() : save.mutate(m))} /> : <ErrorBanner error={save.error} />}
        <div className="grid-form">
          <Field label="Month"><Input type="month" value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} /></Field>
          <Field label="Product" hint="Use the recipe name so it matches"><Input value={f.productName} onChange={(e) => setF({ ...f, productName: e.target.value })} /></Field>
          <Field label="Units sold"><NumberInput value={f.qtySold} onChange={(v) => setF({ ...f, qtySold: v })} /></Field>
          <Field label={`Revenue (${sym()})`}><NumberInput value={f.revenue} onChange={(v) => setF({ ...f, revenue: v })} /></Field>
        </div>
      </div>
    </Modal>
  );
}

type ImportResult = { imported: number; matched: number; unmatched: number; replaced: number; skipped: number };

function ImportSalesModal({ base, onClose, onDone }: { base: string; onClose: () => void; onDone: (r: ImportResult) => void }) {
  const [csv, setCsv] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const run = useMutation({ mutationFn: (mode?: 'replace' | 'skip') => api<ImportResult>(`${base}/sales/import${mode ? `?onDuplicate=${mode}` : ''}`, { csv }), onSuccess: onDone });
  const duplicate = run.error instanceof ApiError && run.error.code === 'DUPLICATE_SALES';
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
          <Button busy={run.isPending} disabled={!csv.trim()} onClick={() => run.mutate(undefined)}>Import sales</Button>
        </>
      }
    >
      <div className="stack">
        <p>Use an Excel (.xlsx) or CSV file with the columns <code>period</code> (YYYY-MM), <code>product</code>, <code>qty_sold</code> and <code>revenue</code>. Products are matched to recipes by name.</p>
        <p className="muted small">If any row has a problem, nothing is imported.</p>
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
          <Textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={8} placeholder={'period,product,qty_sold,revenue\n2026-11,Jollof rice,320,960000'} />
        </Field>
        {duplicate && <DuplicateChoice error={run.error} busy={run.isPending} onChoose={(m) => run.mutate(m)} />}
        {run.error && !rows && !duplicate && <ErrorBanner error={run.error} />}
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

/**
 * What the client expects to sell, from Projected Sales in their onboarding. Shown apart from the
 * actual sales above and never added to them: no analysis of what was sold reads a projection.
 */
function ProjectedSales({ base, businessId }: { base: string; businessId: string }) {
  const q = useQuery({ queryKey: ['projections', base], queryFn: () => api<Projections>(`${base}/projections`) });
  const rows = q.data?.figures ?? [];
  if (rows.length === 0) return null;
  return (
    <Panel
      title={<div className="row"><h3>Projected sales</h3><Status value="pending" label="Projected" /></div>}
      actions={<Link className="btn secondary small" to={onboardingPath(businessId, 'projected_figures')}>Edit in onboarding</Link>}
      flush
    >
      <div className="panel-body"><p className="muted small" style={{ maxWidth: '70ch' }}>The client’s own expectation, given at onboarding. These are not sales: they are kept apart from the actual figures above and are used only for a projected overhead rate.</p></div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Month</th><th className="num">Projected sales revenue</th><th>Notes or assumptions</th></tr></thead>
          <tbody>
            {rows.map((f) => (
              <tr key={f.id}>
                <td>{monthLabel(f.period)}</td>
                <td className="num">{naira(f.monthly_revenue)}</td>
                <td className="small">{f.assumptions ?? <span className="muted">None given</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
