import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { basePath, type Scope } from '../../lib/scope';
import { naira, plain, sym } from '../../lib/format';
import { Banner, Button, ErrorBanner, Field, Input, Modal, NumberInput, Select, Textarea } from '../../components/ui';
import { isDecimal, isPositive, opt, UNITS, type Ingredient, type Recalculated, type RecipeFull } from './shared';
import { packagingKey, usePackagingItems } from './PackagingPanel';
import { useUnsavedChanges } from '../../lib/unsaved';

type Line = { ingredientId: string; qty: string; unit: string };
type Cost = { kind: 'packaging' | 'labour' | 'other'; description: string; qty: string; unitCost: string; purchaseQty: string; purchasePrice: string; packagingItemId: string };
/** Bought-in-bulk items give their own unit cost: price paid ÷ quantity bought (spec 2.3.3). */
const bulk = (c: Cost) => !c.packagingItemId && (!!c.purchaseQty || !!c.purchasePrice);
const bare = (v: string | null) => (v === null ? '' : plain(v, 6).replace(/,/g, ''));


type Preview = { lineCosts: (string | null)[]; directCosts: (string | null)[]; batchDirectCost: string | null; directCostPerUnit: string | null; errors: { message: string }[] | null };

/** The value once it has stopped changing for `ms`, so typing does not send a request per key. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/** Create (staff) or edit (staff and permitted clients) a recipe, including its lines and direct costs. */
export function RecipeEditor({ scope, recipe, onClose, onSaved }: {
  scope: Scope;
  recipe: RecipeFull | null;
  onClose: () => void;
  onSaved: (r: { recipe: RecipeFull; recalculated: Recalculated }) => void;
}) {
  const base = basePath(scope);
  const qc = useQueryClient();
  const ingredients = useQuery({ queryKey: ['ingredients', base], queryFn: () => api<{ items: Ingredient[] }>(`${base}/ingredients`) });
  const [name, setName] = useState(recipe?.name ?? '');
  const [category, setCategory] = useState(recipe?.category ?? '');
  const [expectedOutput, setExpected] = useState(recipe ? bare(recipe.expected_output) : '');
  const [saleable, setSaleable] = useState(recipe ? bare(recipe.expected_saleable_output) : '');
  const [outputUnit, setOutputUnit] = useState(recipe?.output_unit ?? 'portion');
  const [portionSize, setPortion] = useState(recipe?.portion_size ?? '');
  const [lines, setLines] = useState<Line[]>(recipe ? recipe.lines.map((l) => ({ ingredientId: l.ingredient_id, qty: bare(l.qty), unit: l.unit })) : []);
  const [costs, setCosts] = useState<Cost[]>(
    recipe ? recipe.directCosts.map((d) => ({ kind: d.kind, description: d.description, qty: bare(d.qty), unitCost: bare(d.unit_cost), purchaseQty: bare(d.purchase_qty), purchasePrice: bare(d.purchase_price), packagingItemId: d.packaging_item_id ?? '' })) : [],
  );
  const [description, setDescription] = useState(recipe?.description ?? '');
  const [preparation, setPreparation] = useState(recipe?.preparation ?? '');
  const [notes, setNotes] = useState(recipe?.notes ?? '');
  const [batchSize, setBatchSize] = useState(recipe?.batch_size ? bare(recipe.batch_size) : '');

  // M7: staff pick packaging from the business's list; its cost comes from the item's purchase.
  const packaging = usePackagingItems(scope.kind === 'staff' ? scope.businessId : null);
  const packs = packaging.data?.items ?? [];
  const byId = new Map((ingredients.data?.items ?? []).map((i) => [i.id, i]));
  // U6: leaving the page with an unsaved recipe asks first.
  const snapshot = JSON.stringify({ name, category, expectedOutput, saleable, outputUnit, portionSize, lines, costs, description, preparation, notes, batchSize });
  const initial = useRef(snapshot);
  const release = useUnsavedChanges(snapshot !== initial.current);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(), category: opt(category), expectedOutput, expectedSaleableOutput: saleable, outputUnit,
        portionSize: opt(portionSize), lines, description: opt(description), preparation: opt(preparation), notes: opt(notes), batchSize: opt(batchSize),
        directCosts: costs.map((c) =>
          c.packagingItemId && c.kind === 'packaging'
            ? { kind: c.kind, description: c.description, qty: c.qty || '1', packagingItemId: c.packagingItemId }
            : bulk(c)
              ? { kind: c.kind, description: c.description, qty: c.qty || '1', purchaseQty: c.purchaseQty, purchasePrice: c.purchasePrice }
              : { kind: c.kind, description: c.description, qty: c.qty || '1', unitCost: c.unitCost }),
      };
      return recipe
        ? api(`/v1/recipes/${recipe.id}`, { method: 'PATCH', body: { rowVersion: recipe.row_version, ...body } })
        : api(`${base}/recipes`, { body });
    },
    onSuccess: (r) => {
      release();
      // Audit: the packaging list counts the recipes using each item; it changes with this save.
      if (scope.kind === 'staff') qc.invalidateQueries({ queryKey: packagingKey(scope.businessId) });
      onSaved(r);
    },
  });
  const fe = save.error instanceof ApiError ? save.error.fields : undefined;
  const problem =
    !name.trim() ? 'Enter a recipe name'
    : !isPositive(expectedOutput) ? 'Enter how many the batch produces'
    : !isPositive(saleable) ? 'Enter how many of them can be sold'
    : Number(saleable) > Number(expectedOutput) ? 'Saleable units cannot be more than the batch produces'
    : batchSize && !isPositive(batchSize) ? 'Batch size must be above 0'
    : lines.some((l) => !l.ingredientId) ? 'Choose an ingredient on every line, or remove the empty line'
    : lines.some((l) => !isPositive(l.qty)) ? 'Every ingredient needs a quantity above 0'
    : costs.some((c) => !c.description.trim()) ? 'Describe every direct cost'
    : costs.some((c) => c.qty && !isDecimal(c.qty)) ? 'Direct cost quantities must be numbers'
    : costs.some((c) => !(c.packagingItemId && c.kind === 'packaging') && (bulk(c) ? !(isPositive(c.purchaseQty) && isDecimal(c.purchasePrice)) : !isDecimal(c.unitCost))) ? 'Each direct cost needs a cost each, or both the quantity bought and the price paid'
    : null;
  const valid = !problem;
  // Spec 2.2.5: line costs and the batch total while building. The API costs the draft exactly
  // as a save would and keeps nothing; the screen does no money arithmetic of its own.
  const draft = useSettled(JSON.stringify(valid ? {
    expectedOutput, expectedSaleableOutput: saleable, lines,
    directCosts: costs.map((c) =>
      c.packagingItemId && c.kind === 'packaging'
        ? { kind: c.kind, description: c.description, qty: c.qty || '1', packagingItemId: c.packagingItemId }
        : bulk(c)
          ? { kind: c.kind, description: c.description, qty: c.qty || '1', purchaseQty: c.purchaseQty, purchasePrice: c.purchasePrice }
          : { kind: c.kind, description: c.description, qty: c.qty || '1', unitCost: c.unitCost }),
  } : null), 400);
  const preview = useQuery({
    queryKey: ['recipe-preview', base, draft],
    queryFn: () => api<Preview>(`${base}/recipes/preview`, { body: JSON.parse(draft) }),
    enabled: draft !== 'null' && lines.length > 0,
    placeholderData: (prev) => prev,
    retry: false,
  });
  const shown = preview.data && draft !== 'null' ? preview.data : null;
  const lineCost = (i: number) => (shown && shown.lineCosts.length === lines.length ? shown.lineCosts[i] ?? null : null);
  const costAmount = (i: number) => (shown && shown.directCosts.length === costs.length ? shown.directCosts[i] ?? null : null);

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={recipe ? `Edit ${recipe.name}` : 'New recipe'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={save.isPending} disabled={!valid} onClick={() => save.mutate()}>{recipe ? 'Save recipe' : 'Create recipe'}</Button>
        </>
      }
    >
      <div className="stack">
        {save.error instanceof ApiError && save.error.code === 'STALE_VERSION' ? (
          <Banner tone="error">Someone else changed this recipe while you were editing. Close this window and open it again to see their changes.</Banner>
        ) : (
          <ErrorBanner error={save.error} />
        )}
        {recipe?.status === 'approved' && <Banner tone="info">This costing is approved. Saving changes starts version {recipe.version_no + 1}; the approved version is kept.</Banner>}
        <div className="grid-form">
          <Field label="Recipe name" error={fe?.name}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Category"><Input value={category} onChange={(e) => setCategory(e.target.value)} /></Field>
          <Field label="Batch produces" error={fe?.expectedOutput}><NumberInput value={expectedOutput} onChange={setExpected} /></Field>
          <Field label="Of which saleable" hint="Costs are spread over saleable units, not everything produced" error={fe?.expectedSaleableOutput}>
            <NumberInput value={saleable} onChange={setSaleable} />
          </Field>
          <Field label="Unit sold"><Input value={outputUnit} onChange={(e) => setOutputUnit(e.target.value)} /></Field>
          <Field label="Portion size"><Input value={portionSize} onChange={(e) => setPortion(e.target.value)} placeholder="e.g. 350 g plate" /></Field>
          <Field label="Standard batch size" hint="Optional. The size of batch this recipe is written for." error={fe?.batchSize}><NumberInput value={batchSize} onChange={setBatchSize} /></Field>
        </div>
        <Field label="Description"><Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label="Preparation instructions"><Textarea rows={4} value={preparation} onChange={(e) => setPreparation(e.target.value)} /></Field>
        <Field label="Notes"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>

        <div className="row-between">
          <h3 style={{ fontSize: 'var(--text-md)' }}>Ingredients</h3>
          <Button variant="secondary" size="small" onClick={() => setLines((l) => [...l, { ingredientId: '', qty: '', unit: 'g' }])}>Add ingredient line</Button>
        </div>
        {lines.length === 0 ? (
          <p className="muted small">No ingredients yet. Add a line for each ingredient used in one batch.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Ingredient</th><th className="num">Quantity</th><th>Unit</th><th className="num">Usable cost</th><th className="num">Line cost</th><th /></tr></thead>
              <tbody>
                {lines.map((l, i) => {
                  const ing = byId.get(l.ingredientId);
                  const update = (patch: Partial<Line>) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                  return (
                    <tr key={i}>
                      <td style={{ minWidth: 200 }}>
                        <Select
                          aria-label="Ingredient"
                          value={l.ingredientId}
                          onChange={(e) => update({ ingredientId: e.target.value, unit: byId.get(e.target.value)?.standard_unit ?? l.unit })}
                        >
                          <option value="">Choose an ingredient</option>
                          {(ingredients.data?.items ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </Select>
                      </td>
                      <td style={{ width: 120 }}><NumberInput aria-label="Quantity" value={l.qty} onChange={(v) => update({ qty: v })} /></td>
                      <td style={{ width: 100 }}>
                        <Select aria-label="Unit" value={l.unit} onChange={(e) => update({ unit: e.target.value })}>
                          {UNITS.map((u) => <option key={u}>{u}</option>)}
                          {/* H6: the ingredient's own pack unit can be used on a line too. */}
                          {ing?.custom_unit && !UNITS.includes(ing.custom_unit) && <option value={ing.custom_unit}>{ing.custom_unit}</option>}
                        </Select>
                      </td>
                      <td className="num small">{ing?.usable_unit_cost ? `${naira(ing.usable_unit_cost, 4)} / ${ing.standard_unit}` : ing ? <span className="badge warn">Not costed</span> : ''}</td>
                      <td className="num">{lineCost(i) ? naira(lineCost(i)) : '—'}</td>
                      <td className="num"><Button variant="ghost" size="small" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>Remove</Button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="row-between">
          <h3 style={{ fontSize: 'var(--text-md)' }}>Other direct costs per batch</h3>
          <Button variant="secondary" size="small" onClick={() => setCosts((c) => [...c, { kind: 'packaging', description: '', qty: '1', unitCost: '', purchaseQty: '', purchasePrice: '', packagingItemId: '' }])}>Add cost</Button>
        </div>
        <p className="muted small">Packaging, labour and other costs that belong to this recipe. Count each labour cost once; do not repeat it in overhead. For something bought in bulk, such as 100 containers for {naira(15000, 0)}, enter the quantity bought and the price paid and the cost each is worked out.</p>
        {costs.length > 0 && (
          <div className="table-wrap">
            <table className="table">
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
        {(lines.length > 0 || costs.length > 0) && (
          <div className="row-between" style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
            <span className="small muted">
              {!valid ? 'The total appears once every line is complete.'
                : preview.isFetching ? 'Working out…'
                : shown?.errors?.length ? shown.errors.map((e) => e.message).join('; ')
                : 'Worked out as a save would; nothing is saved until you choose Save.'}
            </span>
            {shown?.batchDirectCost && (
              <span>
                Batch total <strong>{naira(shown.batchDirectCost)}</strong>
                {shown.directCostPerUnit && <span className="muted"> · {naira(shown.directCostPerUnit)} per saleable {outputUnit || 'unit'}</span>}
              </span>
            )}
          </div>
        )}
        {problem && name.trim() && <p className="small" style={{ color: 'var(--warn)' }}>{problem}.</p>}
      </div>
    </Modal>
  );
}
