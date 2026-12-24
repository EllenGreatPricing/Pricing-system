import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../../lib/api';
import { basePath, canEdit, type Scope } from '../../lib/scope';
import { date, naira, plain, unitLabel, sym } from '../../lib/format';
import { BandFigures, Banner, Button, Empty, ErrorBanner, Field, Input, Loading, Modal, NumberInput, Panel, Select, Textarea, useToast } from '../../components/ui';
import { COSTING_METHODS, costingMethodLabel, isDecimal, isPositive, opt, ReadOnlyNotice, UNITS, useRecalc, useRetire, type Ingredient, type Recalculated } from './shared';
import { useConfirm } from '../../components/Confirm';
import { useUnsavedChanges } from '../../lib/unsaved';
import { fileToCsv, IMPORT_ACCEPT } from '../../lib/spreadsheet';

const CLIENT_FIELDS = new Set(['price', 'priceDate', 'supplier', 'packCount', 'qtyPerPack', 'purchaseQty']);

type Form = {
  name: string; category: string; purchaseUnit: string; packCount: string; qtyPerPack: string; standardUnit: string;
  price: string; usableQty: string; yieldPct: string; yieldMethod: string; densityGPerMl: string; priceDate: string; supplier: string;
  costingMethod: string; notes: string; customUnit: string; customUnitQty: string; customUnitContent: string;
};

const blank: Form = {
  name: '', category: '', purchaseUnit: 'kg', packCount: '1', qtyPerPack: '', standardUnit: 'g', price: '',
  usableQty: '', yieldPct: '', yieldMethod: '', densityGPerMl: '', priceDate: '', supplier: '',
  costingMethod: 'standard', notes: '', customUnit: '', customUnitQty: '', customUnitContent: 'g',
};

const fromRow = (i: Ingredient): Form => ({
  name: i.name, category: i.category ?? '', purchaseUnit: i.purchase_unit, packCount: plain(i.pack_count, 6).replace(/,/g, ''),
  qtyPerPack: plain(i.qty_per_pack, 6).replace(/,/g, ''), standardUnit: i.standard_unit, price: plain(i.price, 4).replace(/,/g, ''),
  usableQty: i.usable_qty ? plain(i.usable_qty, 6).replace(/,/g, '') : '', yieldPct: i.yield_pct ? plain(i.yield_pct, 6).replace(/,/g, '') : '',
  yieldMethod: i.yield_method ?? '', densityGPerMl: i.density_g_per_ml ? plain(i.density_g_per_ml, 6).replace(/,/g, '') : '',
  priceDate: i.price_date ?? '', supplier: i.supplier ?? '', costingMethod: i.costing_method ?? 'standard', notes: i.notes ?? '',
  customUnit: i.custom_unit ?? '', customUnitQty: i.custom_unit_qty ? plain(i.custom_unit_qty, 6).replace(/,/g, '') : '', customUnitContent: i.custom_unit_content ?? 'g',
});

/** Why a row has no cost, in words a person can act on. */
function costProblem(i: Ingredient): string | null {
  if (i.usable_unit_cost !== null && !i.stale) return null;
  // The engine's own reason, when it gave one (for example a usable quantity above what was bought).
  if (i.calc_errors?.[0]?.message) return i.calc_errors[0].message;
  const weight = ['g', 'kg', 'mg', 'oz', 'lb'];
  const volume = ['ml', 'l', 'cl', 'tsp', 'tbsp', 'cup'];
  const dim = (u: string) => (weight.includes(u.toLowerCase()) ? 'w' : volume.includes(u.toLowerCase()) ? 'v' : 'c');
  const a = dim(i.purchase_unit), b = dim(i.standard_unit);
  if (a !== b && (a === 'c' || b === 'c')) return 'Purchase and recipe units cannot be converted';
  if (a !== b && !i.density_g_per_ml) return 'Needs a density to convert';
  return 'Not calculated yet';
}

export function IngredientsView({ scope }: { scope: Scope }) {
  const base = basePath(scope);
  const qc = useQueryClient();
  const toast = useToast();
  const { mark, cls } = useRecalc();
  const editable = canEdit(scope, 'ingredients');
  const [editing, setEditing] = useState<Ingredient | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [history, setHistory] = useState<Ingredient | null>(null);
  const [search, setSearch] = useState('');
  const [merging, setMerging] = useState<Ingredient | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const confirmStep = useConfirm();
  const staff = scope.kind === 'staff';

  const list = useQuery({ queryKey: ['ingredients', base], queryFn: () => api<{ items: Ingredient[] }>(`${base}/ingredients`) });
  const retiredList = useQuery({ queryKey: ['ingredients', base, 'retired'], enabled: staff && showRetired, queryFn: () => api<{ items: Ingredient[] }>(`${base}/ingredients?retired=true`) });
  const dups = useQuery({ queryKey: ['ingredient-dups', base], queryFn: () => api<{ groups: { normalized: string; ids: string[]; names: string[] }[] }>(`${base}/ingredients/duplicates`) });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['ingredients', base] });
    qc.invalidateQueries({ queryKey: ['ingredient-dups', base] });
    qc.invalidateQueries({ queryKey: ['recipes'] });
    qc.invalidateQueries({ queryKey: ['recipe'] });
  };
  const { retire, restore } = useRetire('ingredients', refresh);
  const askRetire = async (i: Ingredient) => {
    const ok = await confirmStep({
      title: `Retire ${i.name}?`,
      body: 'It leaves the ingredient list and new reports. Its price history is kept and it can be restored. An ingredient still used in a recipe cannot be retired: merge it into another instead.',
      confirmLabel: 'Retire',
      tone: 'danger',
    });
    if (ok) retire.mutate({ id: i.id, name: i.name });
  };
  const onSaved = (r: { recalculated: Recalculated }) => {
    refresh();
    mark(r.recalculated);
    setEditing(null);
  };

  const all = list.data?.items ?? [];
  const items = all.filter((i) => !search || i.name.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="stack">
      <ReadOnlyNotice scope={scope} />
      {dups.data && dups.data.groups.length > 0 && (
        <Banner tone="warn">
          <div className="stack-sm">
            <span>Some ingredients look like duplicates. Keep one of each so recipes use a single price{staff ? ': merge the extra one into the one to keep.' : '. Your consultant can merge them.'}</span>
            <ul>
              {dups.data.groups.map((g) => (
                <li key={g.normalized}>
                  {g.names.join(' / ')}
                  {staff && editable && g.ids.map((id, n) => {
                    const ing = all.find((x) => x.id === id);
                    return ing ? <Button key={id} variant="ghost" size="small" onClick={() => setMerging(ing)}>Merge “{g.names[n]}” into…</Button> : null;
                  })}
                </li>
              ))}
            </ul>
          </div>
        </Banner>
      )}
      {all.length > 0 && (
        <BandFigures
          figures={[
            { label: 'Ingredients', value: all.length },
            { label: 'Yield measured', value: all.filter((i) => i.yield_method === 'measured').length },
            { label: 'Yield estimated', value: all.filter((i) => i.yield_method === 'estimated').length },
            ...(all.some((i) => i.yield_review === 'needed') ? [{ label: 'Yield to decide', value: all.filter((i) => i.yield_review === 'needed').length }] : []),
          ]}
        />
      )}
      <Panel
        title={scope.kind === 'staff' ? 'Ingredients' : undefined}
        actions={
          <>
            <Input type="search" placeholder="Search ingredients" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search ingredients" style={{ width: 200 }} />
            {staff && <label className="check small"><input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired</label>}
            {editable && <Button variant="secondary" onClick={() => setImporting(true)}>Import CSV</Button>}
            {editable && <Button onClick={() => setEditing('new')}>Add ingredient</Button>}
          </>
        }
        flush
      >
        <ErrorBanner error={list.error} />
        {list.isLoading ? (
          <div className="panel-body"><Loading /></div>
        ) : items.length === 0 ? (
          <Empty title={search ? 'No ingredients match' : 'No ingredients yet'} action={editable && !search ? <Button onClick={() => setEditing('new')}>Add the first ingredient</Button> : undefined}>
            {!search && 'Add ingredients with the pack size and price from the latest purchase. Recipes are costed from these.'}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table cards">
              <thead>
                <tr>
                  <th>Ingredient</th>
                  <th>Pack</th>
                  <th className="num">Price</th>
                  <th className="num">Cost per unit</th>
                  <th className="num">Usable cost per unit</th>
                  <th>Yield and loss</th>
                  <th>Costing method</th>
                  <th>Supplier</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const problem = costProblem(i);
                  return (
                    <tr key={i.id} className={cls(i.id)}>
                      <td>
                        <strong>{i.name}</strong>
                        {i.category && <div className="small muted">{i.category}</div>}
                      </td>
                      <td className="small" data-label="Pack">{plain(i.pack_count, 3) === '1' ? '' : `${plain(i.pack_count, 3)} × `}{plain(i.qty_per_pack, 3)} {unitLabel(i.purchase_unit)}</td>
                      <td className="num" data-label="Price">{naira(i.price)}{i.price_date && <div className="small muted">{date(i.price_date)}</div>}</td>
                      <td className="num" data-label="Cost per unit">
                        {i.cost_per_standard_unit ? `${naira(i.cost_per_standard_unit, 4)} / ${unitLabel(i.standard_unit)}` : '—'}
                        {i.purchased_std_qty && <div className="small muted">{plain(i.purchased_std_qty, 3)} {unitLabel(i.standard_unit)} bought</div>}
                      </td>
                      <td className="num" data-label="Usable cost per unit">
                        {problem ? <span className="badge warn">{problem}</span> : `${naira(i.usable_unit_cost, 4)} / ${unitLabel(i.standard_unit)}`}
                      </td>
                      <td className="small" data-label="Yield and loss">
                        {i.yield_pct ? <>{plain(i.yield_pct, 1)}% yield, {plain(i.loss_pct, 1)}% loss</> : <span className="muted">No loss recorded</span>}
                        {i.usable_qty && <div className="muted">{plain(i.usable_qty)} {unitLabel(i.standard_unit)} usable</div>}
                        {/* Spec 2.1.7: an estimate is always labelled as one. */}
                        {i.yield_method && <div><span className={i.yield_method === 'estimated' ? 'badge warn' : 'badge'}>{i.yield_method === 'estimated' ? 'Estimated' : 'Measured'}</span></div>}
                        {/* Onboarding: the client has no yield figures for this one. */}
                        {staff && i.yield_review === 'needed' && <div><span className="badge warn" title="The client could not give a yield. Decide whether to measure it or use an estimate.">Yield to decide</span></div>}
                      </td>
                      <td className="small" data-label="Costing method">{costingMethodLabel(i.costing_method)}</td>
                      <td className="small" data-label="Supplier">{i.supplier ?? <span className="muted">—</span>}</td>
                      <td className="num cell-actions">
                        <Button variant="ghost" size="small" onClick={() => setHistory(i)}>Price history</Button>
                        {editable && <Button variant="ghost" size="small" onClick={() => setEditing(i)}>Edit</Button>}
                        {staff && editable && all.length > 1 && <Button variant="ghost" size="small" onClick={() => setMerging(i)}>Merge into…</Button>}
                        {staff && editable && <Button variant="ghost" size="small" onClick={() => askRetire(i)}>Retire</Button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {staff && showRetired && (
        <Panel title="Retired ingredients" flush>
          {retiredList.error ? <div className="panel-body"><ErrorBanner error={retiredList.error} /></div> : !retiredList.data ? <div className="panel-body"><Loading /></div> : retiredList.data.items.length === 0 ? (
            <Empty title="No retired ingredients" />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Ingredient</th><th>Retired</th><th>Note</th><th /></tr></thead>
                <tbody>
                  {retiredList.data.items.map((i) => {
                    const into = (i as Ingredient & { merged_into_id?: string | null }).merged_into_id;
                    return (
                      <tr key={i.id}>
                        <td>{i.name}</td>
                        <td className="muted small">{date((i as Ingredient & { archived_at?: string | null }).archived_at)}</td>
                        <td className="small">{into ? `Merged into ${all.find((x) => x.id === into)?.name ?? 'another ingredient'}` : ''}</td>
                        <td className="num">{editable && <Button variant="ghost" size="small" busy={restore.isPending && restore.variables?.id === i.id} onClick={() => restore.mutate({ id: i.id, name: i.name })}>Restore</Button>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {merging && (
        <MergeModal
          source={merging}
          options={all.filter((x) => x.id !== merging.id)}
          onClose={() => setMerging(null)}
          onDone={(r) => {
            toast(`${merging.name} merged. ${r.linesMoved} recipe line${r.linesMoved === 1 ? '' : 's'} now use ${r.kept.name}.`);
            refresh();
            mark(r.recalculated);
            setMerging(null);
          }}
        />
      )}

      {editing && (
        <IngredientModal
          key={editing === 'new' ? 'new' : editing.id}
          scope={scope}
          ingredient={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(r) => {
            toast(editing === 'new' ? 'Ingredient added' : 'Ingredient saved');
            onSaved(r);
          }}
        />
      )}
      {importing && (
        <ImportModal
          base={base}
          onClose={() => setImporting(false)}
          onDone={(r) => {
            toast(`Imported ${r.imported} ingredients`);
            refresh();
            mark(r.recalculated);
            setImporting(false);
          }}
        />
      )}
      {history && <HistoryModal ingredient={history} onClose={() => setHistory(null)} />}
    </div>
  );
}

function IngredientModal({ scope, ingredient, onClose, onSaved }: { scope: Scope; ingredient: Ingredient | null; onClose: () => void; onSaved: (r: { recalculated: Recalculated }) => void }) {
  const [f, setF] = useState<Form>(ingredient ? fromRow(ingredient) : blank);
  // U6: typed work is not lost to a stray click on another tab.
  const release = useUnsavedChanges(JSON.stringify(f) !== JSON.stringify(ingredient ? fromRow(ingredient) : blank));
  const set = (k: keyof Form) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const client = scope.kind === 'client';
  const locked = (k: keyof Form) => client && !!ingredient && !CLIENT_FIELDS.has(k);
  const base = basePath(scope);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim(), category: opt(f.category), purchaseUnit: f.purchaseUnit, packCount: f.packCount || '1',
        qtyPerPack: f.qtyPerPack, standardUnit: f.standardUnit, price: f.price, usableQty: opt(f.usableQty),
        // With a usable quantity the API works the yield out from it, so a stale stored yield is not sent back.
        yieldPct: f.costingMethod === 'yield_adjusted' && isPositive(f.usableQty) ? null : opt(f.yieldPct),
        yieldMethod: opt(f.yieldMethod), densityGPerMl: opt(f.densityGPerMl), priceDate: opt(f.priceDate), supplier: opt(f.supplier),
        costingMethod: f.costingMethod, notes: opt(f.notes),
        customUnit: opt(f.customUnit), customUnitQty: f.customUnit.trim() ? f.customUnitQty : null, customUnitContent: f.customUnit.trim() ? f.customUnitContent : null,
      } as Record<string, unknown>;
      if (!ingredient) return api<{ recalculated: Recalculated }>(`${base}/ingredients`, { body });
      const changes: Record<string, unknown> = { rowVersion: ingredient.row_version };
      for (const [k, v] of Object.entries(body)) if (!client || CLIENT_FIELDS.has(k)) changes[k] = v;
      if (client) for (const k of ['priceDate', 'supplier']) if (changes[k] === null) delete changes[k];
      return api<{ recalculated: Recalculated }>(`/v1/ingredients/${ingredient.id}`, { method: 'PATCH', body: changes });
    },
    onSuccess: (r) => { release(); onSaved(r); },
  });
  // Onboarding left the yield open; the team can settle it as "no adjustment needed" without entering one.
  const noYield = useMutation({
    mutationFn: () => api<{ recalculated: Recalculated }>(`/v1/ingredients/${ingredient!.id}`, { method: 'PATCH', body: { rowVersion: ingredient!.row_version, yieldReview: null } }),
    onSuccess: (r) => { release(); onSaved(r); },
  });
  const fe = save.error instanceof ApiError ? save.error.fields : undefined;
  // What still stops this from being saved, in the order the form is filled in.
  const problem =
    !f.name.trim() ? 'Enter a name'
    : !isPositive(f.packCount || '1') ? 'Number of packs must be above 0'
    : !isPositive(f.qtyPerPack) ? 'Quantity per pack must be above 0'
    : !isDecimal(f.price) ? 'Enter the price paid'
    : f.costingMethod === 'direct_usable' && !isPositive(f.usableQty) ? 'Direct usable costing needs the usable quantity'
    : f.costingMethod === 'yield_adjusted' && !isPositive(f.usableQty) && !(isPositive(f.yieldPct) && Number(f.yieldPct) <= 100) ? 'Yield-adjusted costing needs the usable quantity or a yield between 0 and 100%'
    : f.usableQty && !isPositive(f.usableQty) ? 'Usable quantity must be above 0'
    : f.yieldPct && !(isPositive(f.yieldPct) && Number(f.yieldPct) <= 100) ? 'Yield must be above 0 and no more than 100%'
    : f.densityGPerMl && !isPositive(f.densityGPerMl) ? 'Density must be above 0'
    : f.customUnit.trim() && !isPositive(f.customUnitQty) ? `Say how much one ${f.customUnit.trim()} holds`
    : null;
  const method = COSTING_METHODS.find((m) => m.value === f.costingMethod);

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={ingredient ? `Edit ${ingredient.name}` : 'Add ingredient'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={save.isPending} onClick={() => save.mutate()} disabled={!!problem}>
            {ingredient ? 'Save ingredient' : 'Add ingredient'}
          </Button>
        </>
      }
    >
      <div className="stack">
        {save.error && !(save.error instanceof ApiError && save.error.code === 'STALE_VERSION') && <ErrorBanner error={save.error} />}
        {save.error instanceof ApiError && save.error.code === 'STALE_VERSION' && (
          <Banner tone="error">Someone else changed this ingredient while you were editing. Close this window and open it again to see their changes.</Banner>
        )}
        {!client && ingredient?.yield_review === 'needed' && (
          <Banner tone="warn">
            The client had no yield figures for this ingredient at onboarding. Decide whether to measure it or use an estimate, then enter the usable quantity or yield below; saving clears this flag.{' '}
            <button type="button" className="link" disabled={noYield.isPending} onClick={() => noYield.mutate()}>No yield adjustment is needed</button>
            {noYield.error && <div>{noYield.error instanceof Error ? noYield.error.message : 'Could not save'}</div>}
          </Banner>
        )}
        {client && ingredient && <Banner tone="info">You can update the price, pack size, supplier and price date. Ask your consultant to change anything else.</Banner>}
        <div className="grid-form">
          <Field label="Name" error={fe?.name}><Input value={f.name} onChange={(e) => set('name')(e.target.value)} disabled={locked('name')} /></Field>
          <Field label="Category"><Input value={f.category} onChange={(e) => set('category')(e.target.value)} disabled={locked('category')} /></Field>
          <Field label="Supplier"><Input value={f.supplier} onChange={(e) => set('supplier')(e.target.value)} /></Field>
        </div>
        <h3 style={{ fontSize: 'var(--text-md)' }}>What you buy</h3>
        <div className="grid-form">
          <Field label="Number of packs" error={fe?.packCount}><NumberInput value={f.packCount} onChange={set('packCount')} /></Field>
          <Field label="Quantity per pack" error={fe?.qtyPerPack}><NumberInput value={f.qtyPerPack} onChange={set('qtyPerPack')} /></Field>
          <Field label="Pack unit" error={fe?.purchaseUnit}>
            <Select value={f.purchaseUnit} onChange={(e) => set('purchaseUnit')(e.target.value)} disabled={locked('purchaseUnit')}>
              {UNITS.map((u) => <option key={u}>{u}</option>)}
              {f.customUnit.trim() && !UNITS.includes(f.customUnit.trim()) && <option value={f.customUnit.trim()}>{f.customUnit.trim()}</option>}
            </Select>
          </Field>
          <Field label={`Price paid (${sym()})`} error={fe?.price} hint="Total for all packs"><NumberInput value={f.price} onChange={set('price')} /></Field>
          <Field label="Price date"><Input type="date" value={f.priceDate} onChange={(e) => set('priceDate')(e.target.value)} /></Field>
        </div>
        <details open={!!f.customUnit}>
          <summary className="small">Its own unit, such as a tin, bag or carton</summary>
          <div className="grid-form" style={{ marginTop: 8 }}>
            <Field label="Unit name" hint="Then buy and use it by this name" error={fe?.customUnit}><Input value={f.customUnit} onChange={(e) => set('customUnit')(e.target.value)} placeholder="e.g. tin" disabled={locked('customUnit')} /></Field>
            <Field label={`One ${f.customUnit.trim() || 'unit'} holds`} error={fe?.customUnitQty}><NumberInput value={f.customUnitQty} onChange={set('customUnitQty')} disabled={locked('customUnitQty') || !f.customUnit.trim()} /></Field>
            <Field label="Of" error={fe?.customUnitContent}>
              <Select value={f.customUnitContent} onChange={(e) => set('customUnitContent')(e.target.value)} disabled={locked('customUnitContent') || !f.customUnit.trim()}>
                {UNITS.map((u) => <option key={u}>{u}</option>)}
              </Select>
            </Field>
          </div>
        </details>
        <h3 style={{ fontSize: 'var(--text-md)' }}>How recipes use it</h3>
        <div className="grid-form">
          <Field label="Costing method" hint={method?.hint}>
            <Select value={f.costingMethod} onChange={(e) => set('costingMethod')(e.target.value)} disabled={locked('costingMethod')}>
              {COSTING_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </Select>
          </Field>
          <Field label="Recipe unit" hint="Recipes are costed per this unit">
            <Select value={f.standardUnit} onChange={(e) => set('standardUnit')(e.target.value)} disabled={locked('standardUnit')}>
              {UNITS.map((u) => <option key={u}>{u}</option>)}
            </Select>
          </Field>
          <Field label="Usable quantity" hint={`In ${f.standardUnit}, after trimming. Yield and loss are worked out from it.`} error={fe?.usableQty}>
            <NumberInput
              value={f.usableQty}
              // Spec 2.1.6: under yield-adjusted costing a weighed usable quantity replaces a typed yield;
              // the yield is then worked out from it on saving.
              onChange={(v) => setF((s) => ({ ...s, usableQty: v, yieldPct: v && s.costingMethod === 'yield_adjusted' ? '' : s.yieldPct, costingMethod: v && s.costingMethod === 'standard' ? 'direct_usable' : s.costingMethod }))}
              disabled={locked('usableQty')}
            />
          </Field>
          <Field label="Yield %" hint={f.usableQty && f.costingMethod !== 'standard' ? 'Worked out from the usable quantity' : 'Use when you estimate rather than weigh'} error={fe?.yieldPct}>
            <NumberInput value={f.yieldPct} onChange={(v) => setF((s) => ({ ...s, yieldPct: v, costingMethod: v && s.costingMethod === 'standard' ? 'yield_adjusted' : s.costingMethod }))} disabled={locked('yieldPct') || (f.costingMethod !== 'standard' && !!f.usableQty)} />
          </Field>
          <Field label="Yield method">
            <Select value={f.yieldMethod} onChange={(e) => set('yieldMethod')(e.target.value)} disabled={locked('yieldMethod')}>
              <option value="">Not recorded</option>
              <option value="measured">Measured</option>
              <option value="estimated">Estimated</option>
            </Select>
          </Field>
          <Field label="Density (g per ml)" hint="Only needed to convert between weight and volume" error={fe?.densityGPerMl}>
            <NumberInput value={f.densityGPerMl} onChange={set('densityGPerMl')} disabled={locked('densityGPerMl')} />
          </Field>
        </div>
        <Field label="Reference or notes">
          <Textarea rows={2} value={f.notes} onChange={(e) => set('notes')(e.target.value)} disabled={locked('notes')} />
        </Field>
        {problem && f.name.trim() && <p className="small" style={{ color: 'var(--warn)' }}>{problem}.</p>}
      </div>
    </Modal>
  );
}

function ImportModal({ base, onClose, onDone }: { base: string; onClose: () => void; onDone: (r: { imported: number; recalculated: Recalculated }) => void }) {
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

function HistoryModal({ ingredient, onClose }: { ingredient: Ingredient; onClose: () => void }) {
  const q = useQuery({ queryKey: ['ingredient-prices', ingredient.id], queryFn: () => api<{ items: { price: string; effective_from: string; created_at: string }[] }>(`/v1/ingredients/${ingredient.id}/prices`) });
  return (
    <Modal open onClose={onClose} title={`Price history: ${ingredient.name}`}>
      <ErrorBanner error={q.error} />
      {q.isLoading ? <Loading /> : (
        <table className="table">
          <thead><tr><th>Effective from</th><th className="num">Price</th><th>Recorded</th></tr></thead>
          <tbody>
            {q.data?.items.map((p, i) => (
              <tr key={i}><td>{date(p.effective_from)}</td><td className="num">{naira(p.price)}</td><td className="small muted">{date(p.created_at)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}

/** U4: fold a duplicate into the ingredient that is kept. Recipe lines move over; the duplicate is retired. */
function MergeModal({ source, options, onClose, onDone }: {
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
