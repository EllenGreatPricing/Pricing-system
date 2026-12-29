import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { basePath, type Scope } from '../../lib/scope';
import { naira, plain, sym } from '../../lib/format';
import { Banner, Button, ErrorBanner, Input, Modal, NumberInput, Select } from '../../components/ui';
import { isDecimal, isPositive, useSettled, type Recalculated, type RecipeFull } from './shared';
import { packagingKey, usePackagingItems } from './PackagingPanel';
import { useUnsavedChanges } from '../../lib/unsaved';

type Cost = { kind: 'packaging' | 'labour' | 'other'; description: string; qty: string; unitCost: string; purchaseQty: string; purchasePrice: string; packagingItemId: string };
/** Bought-in-bulk items give their own unit cost: price paid ÷ quantity bought (spec 2.3.3). */
const bulk = (c: Cost) => !c.packagingItemId && (!!c.purchaseQty || !!c.purchasePrice);
const bare = (v: string | null) => (v === null ? '' : plain(v, 6).replace(/,/g, ''));
type Preview = { directCosts: (string | null)[]; batchDirectCost: string | null; directCostPerUnit: string | null; errors: { message: string }[] | null };

/** The packaging, labour and other direct costs of one batch: everything on the costing sheet that is not an ingredient. */
export function DirectCostsEditor({ scope, recipe, onClose, onSaved }: {
  scope: Scope; recipe: RecipeFull; onClose: () => void; onSaved: (r: { recipe: RecipeFull; recalculated: Recalculated }) => void;
}) {
  const base = basePath(scope);
  const qc = useQueryClient();
  const [costs, setCosts] = useState<Cost[]>(() =>
    recipe.directCosts.map((d) => ({ kind: d.kind, description: d.description, qty: bare(d.qty), unitCost: bare(d.unit_cost), purchaseQty: bare(d.purchase_qty), purchasePrice: bare(d.purchase_price), packagingItemId: d.packaging_item_id ?? '' })));
  // M7: staff pick packaging from the business's list; its cost comes from the item's purchase.
  const packaging = usePackagingItems(scope.kind === 'staff' ? scope.businessId : null);
  const packs = packaging.data?.items ?? [];
  const now = JSON.stringify(costs);
  const initial = useRef(now);
  const release = useUnsavedChanges(now !== initial.current);
  const directCosts = costs.map((c) => ({
    kind: c.kind, description: c.description, qty: c.qty || '1',
    ...(c.packagingItemId && c.kind === 'packaging' ? { packagingItemId: c.packagingItemId } : bulk(c) ? { purchaseQty: c.purchaseQty, purchasePrice: c.purchasePrice } : { unitCost: c.unitCost }),
  }));
  const save = useMutation({
    mutationFn: () => api<{ recipe: RecipeFull; recalculated: Recalculated }>(`/v1/recipes/${recipe.id}`, { method: 'PATCH', body: { rowVersion: recipe.row_version, directCosts } }),
    onSuccess: (r) => {
      release();
      // Audit: the packaging list counts the recipes using each item; it changes with this save.
      if (scope.kind === 'staff') qc.invalidateQueries({ queryKey: packagingKey(scope.businessId) });
      onSaved(r);
    },
  });
  const problem =
    costs.some((c) => !c.description.trim()) ? 'Describe every direct cost'
    : costs.some((c) => c.qty && !isDecimal(c.qty)) ? 'Quantities must be numbers'
    : costs.some((c) => !(c.packagingItemId && c.kind === 'packaging') && (bulk(c) ? !(isPositive(c.purchaseQty) && isDecimal(c.purchasePrice)) : !isDecimal(c.unitCost))) ? 'Each cost needs a cost each, or both the quantity bought and the price paid'
    : null;
  // The API costs the draft exactly as a save would and keeps nothing; the screen does no money arithmetic of its own.
  const draft = useSettled(JSON.stringify(problem ? null : {
    expectedOutput: recipe.expected_output, productionUnit: recipe.production_unit, expectedSaleableOutput: recipe.expected_saleable_output, outputUnit: recipe.output_unit,
    lines: recipe.lines.map((l) => ({ ingredientId: l.ingredient_id, qty: l.qty, unit: l.unit })), directCosts,
  }), 400);
  const preview = useQuery({
    queryKey: ['recipe-preview', base, draft],
    queryFn: () => api<Preview>(`${base}/recipes/preview`, { body: JSON.parse(draft) }),
    enabled: draft !== 'null', placeholderData: (prev) => prev, retry: false, gcTime: 0,
  });
  const shown = preview.data && !problem ? preview.data : null;
  const costAmount = (i: number) => (shown && shown.directCosts.length === costs.length ? shown.directCosts[i] ?? null : null);

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={`Other direct costs: ${recipe.name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={save.isPending} disabled={!!problem || now === initial.current} onClick={() => save.mutate()}>Save costs</Button>
        </>
      }
    >
      <div className="stack">
        {save.error instanceof ApiError && save.error.code === 'STALE_VERSION'
          ? <Banner tone="error">Someone else changed this recipe while you were editing. Close this window and open it again to see their changes.</Banner>
          : <ErrorBanner error={save.error} />}
        {recipe.status === 'approved' && <Banner tone="info">This costing is approved. Saving changes starts version {recipe.version_no + 1}; the approved version is kept.</Banner>}
        <div className="row-between">
          <h3 style={{ fontSize: 'var(--text-md)' }}>Costs per batch</h3>
          <Button variant="secondary" size="small" onClick={() => setCosts((c) => [...c, { kind: 'packaging', description: '', qty: '1', unitCost: '', purchaseQty: '', purchasePrice: '', packagingItemId: '' }])}>Add cost</Button>
        </div>
        <p className="muted small">Packaging, labour and other costs that belong to this recipe. Count each labour cost once; do not repeat it in overhead. For something bought in bulk, such as 100 containers for {naira(15000, 0)}, enter the quantity bought and the price paid and the cost each is worked out.</p>
        {costs.length > 0 && (
          <div className="table-wrap">
            <table className="table direct-costs">
              <thead><tr><th>Type</th><th>Description</th><th className="num">Quantity used</th><th className="num">Cost each ({sym()})</th><th className="num">Or: quantity bought</th><th className="num">Price paid ({sym()})</th><th className="num">Cost</th><th /></tr></thead>
              <tbody>
                {costs.map((c, i) => {
                  const update = (patch: Partial<Cost>) => setCosts((cs) => cs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                  const pack = c.kind === 'packaging' && c.packagingItemId ? packs.find((k) => k.id === c.packagingItemId) : undefined;
                  const linked = c.kind === 'packaging' && !!c.packagingItemId;
                  return (
                    <tr key={i}>
                      <td style={{ width: 140 }}>
                        <Select aria-label="Type" value={c.kind} onChange={(e) => update({ kind: e.target.value as Cost['kind'], packagingItemId: e.target.value === 'packaging' ? c.packagingItemId : '' })}>
                          <option value="packaging">Packaging</option>
                          <option value="labour">Labour</option>
                          <option value="other">Other</option>
                        </Select>
                      </td>
                      <td>
                        {c.kind === 'packaging' && packs.length > 0 && (
                          <Select
                            aria-label="Packaging item"
                            value={c.packagingItemId}
                            onChange={(e) => {
                              const k = packs.find((x) => x.id === e.target.value);
                              update({ packagingItemId: e.target.value, description: k ? k.name : c.description });
                            }}
                            style={{ marginBottom: 4 }}
                          >
                            <option value="">Typed in for this recipe</option>
                            {packs.map((k) => <option key={k.id} value={k.id}>{k.name} ({naira(k.cost_per_unit, 2)} each)</option>)}
                          </Select>
                        )}
                        {/* A line linked to a packaging item takes the item's name; only a typed-in line needs its own description. */}
                        {!linked && <Input aria-label="Description" value={c.description} onChange={(e) => update({ description: e.target.value })} />}
                      </td>
                      <td style={{ width: 110 }}><NumberInput aria-label="Quantity" value={c.qty} onChange={(v) => update({ qty: v })} /></td>
                      <td style={{ width: 130 }}>
                        {linked
                          ? <span className="small">{pack ? naira(pack.cost_per_unit, 4) : naira(c.unitCost, 4)}<div className="muted">from the packaging list</div></span>
                          : <NumberInput aria-label="Cost each" value={bulk(c) ? '' : c.unitCost} placeholder={bulk(c) ? 'Worked out' : undefined} disabled={bulk(c)} onChange={(v) => update({ unitCost: v })} />}
                      </td>
                      <td style={{ width: 120 }}>{!linked && <NumberInput aria-label="Quantity bought" value={c.purchaseQty} onChange={(v) => update({ purchaseQty: v })} />}</td>
                      <td style={{ width: 130 }}>{!linked && <NumberInput aria-label="Price paid" value={c.purchasePrice} onChange={(v) => update({ purchasePrice: v })} />}</td>
                      <td className="num">{costAmount(i) ? naira(costAmount(i)) : '—'}</td>
                      <td className="num"><Button variant="ghost" size="small" onClick={() => setCosts((cs) => cs.filter((_, j) => j !== i))}>Remove</Button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="row-between" style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
          <span className="small muted">
            {problem ? `${problem}.` : preview.isFetching ? 'Working out…' : shown?.errors?.length ? shown.errors.map((e) => e.message).join('; ') : 'Nothing is saved until you choose Save costs.'}
          </span>
          {shown?.batchDirectCost && (
            <span>
              Direct cost of the batch, ingredients included <strong>{naira(shown.batchDirectCost)}</strong>
              {shown.directCostPerUnit && <span className="muted"> · {naira(shown.directCostPerUnit)} per {recipe.output_unit}</span>}
            </span>
          )}
        </div>
      </div>
    </Modal>
  );
}
