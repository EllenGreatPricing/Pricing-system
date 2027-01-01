import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../../lib/api';
import { appPath, basePath, canEdit, type Scope } from '../../lib/scope';
import { counted, naira, pct, plain, sym, unitCost, unitLabel } from '../../lib/format';
import { useDocumentTitle } from '../../lib/title';
import { useUnsavedChanges } from '../../lib/unsaved';
import { BandDetail, Banner, Button, Empty, ErrorBanner, Field, Figures, Input, Loading, NumberInput, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { Combobox } from '../../components/Pickers';
import { useConfirm } from '../../components/Confirm';
import { IngredientForm } from './IngredientForm';
import { costProblem, isPositive, opt, packUnits, ReadOnlyNotice, RECIPE_CATEGORIES, trimZeros, UNITS, useRecalc, useSettled, type CostingSheet, type Ingredient, type Recalculated, type RecipeFull } from './shared';

type Line = { key: number; ingredientId: string; qty: string; unit: string };
type Form = {
  name: string; category: string; categoryTyped: string; price: string; batchSize: string; batchUnit: string; newBatch: string;
  output: string; productionUnit: string; saleable: string; outputUnit: string; portionQty: string; portionUnit: string;
  description: string; preparation: string; notes: string; lines: Line[];
};
let nextKey = 1;
const PORTION_UNITS = ['g', 'kg', 'ml', 'l', 'pc'];
const ADD = '__add';
/** Units are kept in lower case; litres are written L on screen. */
const asUnit = (v: string) => v.trim().toLowerCase();

function initial(r: RecipeFull | null): Form {
  if (!r) {
    return { name: '', category: '', categoryTyped: '', price: '', batchSize: '', batchUnit: '', newBatch: '', output: '', productionUnit: 'portion', saleable: '', outputUnit: 'portion', portionQty: '', portionUnit: 'g',
      description: '', preparation: '', notes: '', lines: [] };
  }
  const listed = !r.category || RECIPE_CATEGORIES.includes(r.category);
  return {
    name: r.name, category: listed ? r.category ?? '' : 'Other', categoryTyped: listed ? '' : r.category!, price: trimZeros(r.pricing?.current_price),
    batchSize: trimZeros(r.batch_size), batchUnit: unitLabel(r.batch_unit), newBatch: trimZeros(r.production_batch_size),
    output: trimZeros(r.expected_output), productionUnit: unitLabel(r.production_unit), saleable: trimZeros(r.expected_saleable_output), outputUnit: unitLabel(r.output_unit),
    portionQty: trimZeros(r.portion_qty), portionUnit: r.portion_unit ?? 'g', description: r.description ?? '', preparation: r.preparation ?? '', notes: r.notes ?? '',
    lines: r.lines.map((l) => ({ key: nextKey++, ingredientId: l.ingredient_id, qty: trimZeros(l.qty), unit: l.unit })),
  };
}

/** What the API is sent, in parts, so an edit sends only the parts that changed and nothing else is touched. */
function parts(f: Form): Record<string, Record<string, unknown>> {
  return {
    name: { name: f.name.trim() },
    category: { category: f.category === 'Other' ? f.categoryTyped.trim() || 'Other' : opt(f.category) },
    price: { currentPrice: opt(f.price) },
    batchSize: { batchSize: f.batchSize }, batchUnit: { batchUnit: opt(asUnit(f.batchUnit)) }, newBatch: { productionBatchSize: opt(f.newBatch) },
    output: { expectedOutput: f.output }, productionUnit: { productionUnit: asUnit(f.productionUnit) },
    saleable: { expectedSaleableOutput: f.saleable }, outputUnit: { outputUnit: asUnit(f.outputUnit) },
    portion: { portionQty: opt(f.portionQty), portionUnit: f.portionQty.trim() ? f.portionUnit : null },
    description: { description: opt(f.description) }, preparation: { preparation: opt(f.preparation) }, notes: { notes: opt(f.notes) },
    lines: { lines: f.lines.map(({ ingredientId, qty, unit }) => ({ ingredientId, qty, unit })) },
  };
}

/** What is known so far. Lines still being typed are left out, and so is any output not yet given. */
function draftOf(f: Form, recipe: RecipeFull | null) {
  const when = (v: string) => (isPositive(v) ? v : undefined);
  return {
    batchSize: when(f.batchSize), batchUnit: opt(asUnit(f.batchUnit)), productionBatchSize: when(f.batchSize) && when(f.newBatch),
    expectedOutput: when(f.output), productionUnit: asUnit(f.productionUnit) || undefined, expectedSaleableOutput: when(f.saleable), outputUnit: asUnit(f.outputUnit) || undefined,
    ...(when(f.portionQty) ? { portionQty: f.portionQty, portionUnit: f.portionUnit } : {}), currentPrice: when(f.price),
    lines: f.lines.filter(ready).map(({ ingredientId, qty, unit }) => ({ ingredientId, qty, unit })),
    directCosts: (recipe?.directCosts ?? []).map((d) => ({
      kind: d.kind, description: d.description, qty: d.qty, unitCost: d.unit_cost,
      ...(d.packaging_item_id ? { packagingItemId: d.packaging_item_id } : d.purchase_qty && d.purchase_price ? { purchaseQty: d.purchase_qty, purchasePrice: d.purchase_price } : {}),
    })),
  };
}
const ready = (l: Line) => !!l.ingredientId && isPositive(l.qty);

/** Loads the recipe, then hands it to the workspace once: a later refetch must never replace what is being typed. */
export function RecipeCosting({ scope, recipeId }: { scope: Scope; recipeId: string | null }) {
  const q = useQuery({ queryKey: ['recipe', recipeId], enabled: !!recipeId, refetchOnMount: 'always', queryFn: () => api<RecipeFull>(`/v1/recipes/${recipeId}`) });
  const list = appPath(scope, 'recipes');
  if (recipeId && q.error) {
    return q.error instanceof ApiError && q.error.status === 404
      ? <Empty title="Recipe not found" action={<Link to={list}>Back to the list</Link>}>It may have been removed, or it belongs to another business.</Empty>
      : <ErrorBanner error={q.error} />;
  }
  if (recipeId && (!q.data || !q.isFetchedAfterMount)) return <Loading />;
  if (!recipeId && !canEdit(scope, 'recipes')) return <ReadOnlyNotice scope={scope} />;
  return <Workspace scope={scope} recipe={recipeId ? q.data! : null} />;
}

/** A quantity and the unit it is in, side by side under one label. */
function Measure({ label, hint, error, qty, unit, onQty, onUnit, units, fixed }: {
  label: string; hint?: ReactNode; error?: string; qty: string; unit: string; onQty: (v: string) => void; onUnit: (v: string) => void; units?: string[]; fixed?: boolean;
}) {
  return (
    <div className="field" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="measure">
        <NumberInput aria-label={label} value={qty} onChange={onQty} />
        {fixed
          ? <Select aria-label={`${label}: unit`} value={unit} onChange={(e) => onUnit(e.target.value)}>{units!.map((u) => <option key={u} value={u}>{u === 'pc' ? 'piece' : unitLabel(u)}</option>)}</Select>
          : <Input aria-label={`${label}: unit`} list="recipe-units" maxLength={30} placeholder="unit" value={unit} onChange={(e) => onUnit(e.target.value)} />}
      </div>
      {error ? <span className="error">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

function Workspace({ scope, recipe }: { scope: Scope; recipe: RecipeFull | null }) {
  const base = basePath(scope);
  const staff = scope.kind === 'staff';
  const editable = canEdit(scope, 'recipes') && !(recipe as { archived_at?: string | null } | null)?.archived_at;
  const priceable = editable && canEdit(scope, 'pricing');
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const confirmStep = useConfirm();
  const { mark } = useRecalc();
  const [saved, setSaved] = useState(recipe);
  const [start, setStart] = useState(() => initial(recipe));
  const [f, setF] = useState(start);
  const [adding, setAdding] = useState<{ line: number; name: string } | null>(null);
  const [more, setMore] = useState(!!(recipe?.description || recipe?.preparation || recipe?.notes));
  const set = (patch: Partial<Form>) => setF((s) => ({ ...s, ...patch }));
  const setLine = (key: number, patch: Partial<Line>) => setF((s) => ({ ...s, lines: s.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
  useDocumentTitle(saved?.name);

  const ingredients = useQuery({ queryKey: ['ingredients', base], queryFn: () => api<{ items: Ingredient[] }>(`${base}/ingredients`) });
  const byId = new Map((ingredients.data?.items ?? []).map((i) => [i.id, i]));
  const choices = (ingredients.data?.items ?? []).map((i) => ({ value: i.id, label: i.name }));
  // A line can still name an ingredient that has since been retired.
  const nameOf = (id: string) => byId.get(id)?.name ?? saved?.lines.find((l) => l.ingredient_id === id)?.ingredient_name;

  const now = parts(f), was = parts(start);
  const changed = Object.keys(now).filter((k) => !saved || JSON.stringify(now[k]) !== JSON.stringify(was[k]));
  const body = Object.assign({}, ...changed.map((k) => now[k]!)) as Record<string, unknown>;
  if (!priceable) delete body.currentPrice;
  if (!saved) for (const k of Object.keys(body)) if (body[k] === null) delete body[k];
  const dirty = editable && Object.keys(parts(f)).some((k) => JSON.stringify(now[k]) !== JSON.stringify(was[k]));
  const release = useUnsavedChanges(dirty);
  // Planning a batch or noting today's price does not reopen an approved costing.
  const reopens = saved?.status === 'approved' && changed.some((k) => k !== 'price' && k !== 'newBatch');

  const draft = useSettled(JSON.stringify(draftOf(f, saved)), 350);
  const preview = useQuery({
    queryKey: ['recipe-preview', base, draft],
    queryFn: () => api<{ sheet: CostingSheet }>(`${base}/recipes/preview`, { body: JSON.parse(draft) }),
    placeholderData: (p) => p, retry: false, gcTime: 0,
  });
  const sheet = preview.isError ? null : preview.data?.sheet ?? null;
  const settled = draft === JSON.stringify(draftOf(f, saved)) && !preview.isFetching;
  // The preview answers for the finished lines, in order. Match them up only when it answers for what is on screen.
  const costed = new Map<number, CostingSheet['ingredients'][number]>();
  const finished = f.lines.filter(ready);
  if (sheet && sheet.ingredients.length === finished.length) {
    finished.forEach((l, i) => { const c = sheet.ingredients[i]!; if (c.ingredientId === l.ingredientId && c.unit === l.unit) costed.set(l.key, c); });
  }
  const unfinished = f.lines.length - finished.length;
  const total = unfinished === 0 ? sheet?.ingredientCost.batch ?? null : null;
  const perUnit = unfinished === 0 ? sheet?.ingredientCost.perSaleableUnit ?? null : null;
  const soldAs = asUnit(f.outputUnit) || 'unit';
  const broken = [...costed.values()].filter((c) => c.error);

  const problem =
    !f.name.trim() ? 'Enter the product name'
    : f.price && !isPositive(f.price) ? 'The current selling price must be above 0'
    : f.lines.some((l) => !l.ingredientId) ? 'Choose an ingredient on every line, or remove the empty line'
    : f.lines.some((l) => !isPositive(l.qty)) ? `Enter a quantity above 0 for ${nameOf(f.lines.find((l) => !isPositive(l.qty))!.ingredientId)}`
    : !isPositive(f.batchSize) ? 'Enter the original recipe batch size'
    : !saved && !f.batchUnit.trim() ? 'Say what the batch size is measured in'
    : f.newBatch && !isPositive(f.newBatch) ? 'The new production batch size must be above 0'
    : !isPositive(f.output) ? 'Enter the expected production output'
    : !f.productionUnit.trim() ? 'Say what the production output is measured in'
    : f.portionQty && !isPositive(f.portionQty) ? 'The standard portion size must be above 0'
    : !isPositive(f.saleable) ? 'Enter the expected saleable output, above 0'
    : !f.outputUnit.trim() ? 'Say what the saleable output is counted in'
    : settled && sheet?.output.problem ? sheet.output.problem
    : null;

  const save = useMutation({
    mutationFn: () => saved
      ? api<{ recipe: RecipeFull; recalculated: Recalculated }>(`/v1/recipes/${saved.id}`, { method: 'PATCH', body: { rowVersion: saved.row_version, ...body } })
      : api<{ recipe: RecipeFull; recalculated: Recalculated }>(`${base}/recipes`, { body }),
    onSuccess: (r) => {
      release();
      toast(saved ? 'Recipe saved' : 'Recipe added');
      mark(r.recalculated);
      for (const key of [['recipes'], ['recipe', r.recipe.id], ['recipe-versions', r.recipe.id], ['ingredient']]) qc.invalidateQueries({ queryKey: key });
      if (!saved) { navigate(appPath(scope, `recipes/${r.recipe.id}/costing`), { replace: true }); return; }
      const next = initial(r.recipe);
      setSaved(r.recipe); setStart(next); setF(next);
    },
  });
  const separate = useMutation({
    mutationFn: () => api<{ recipe: RecipeFull }>(`/v1/recipes/${saved!.id}/scale/save`, { body: { newBatchSize: f.newBatch } }),
    onSuccess: (r) => { toast(`Saved as ${r.recipe.name}`); qc.invalidateQueries({ queryKey: ['recipes'] }); navigate(appPath(scope, `recipes/${r.recipe.id}/costing`)); },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const fe = save.error instanceof ApiError ? save.error.fields : undefined;

  // A new line takes the cursor to its ingredient, so a recipe can be typed in without the mouse.
  const linesRef = useRef<HTMLTableSectionElement>(null);
  const [focusLast, setFocusLast] = useState(0);
  useEffect(() => { if (!focusLast) return;
    const input = linesRef.current?.querySelector<HTMLInputElement>('tr:last-child input');
    // Mid-screen, so the list of ingredients has room to open above the save bar.
    input?.scrollIntoView({ block: 'center' });
    input?.focus({ preventScroll: true });
  }, [focusLast]);
  const addLine = () => { set({ lines: [...f.lines, { key: nextKey++, ingredientId: '', qty: '', unit: 'g' }] }); setFocusLast((n) => n + 1); };
  const pick = (key: number, id: string, i = byId.get(id)) => setLine(key, { ingredientId: id, ...(i ? { unit: i.standard_unit } : {}) });

  const back = saved ? { to: appPath(scope, `recipes/${saved.id}`), label: 'Costing sheet and pricing' } : { to: appPath(scope, 'recipes'), label: 'All recipes' };
  const theoretical = sheet?.output.theoreticalPortions ?? null;
  const scaled = isPositive(f.newBatch) && unfinished === 0 ? sheet?.scaled ?? null : null;
  const factor = sheet?.recipe.scalingFactor ?? null;

  return (
    <div className="stack recipe-costing">
      <BandDetail
        back={back}
        title={saved ? saved.name : 'New recipe'}
        sub={saved ? 'Recipe and batch costing' : 'Build the recipe from this business’s ingredient list.'}
        badges={saved && <Status value={saved.status} label={`${saved.status === 'approved' ? 'Approved' : 'Draft'}, version ${saved.version_no}`} />}
      />
      <ReadOnlyNotice scope={scope} />
      {reopens && <Banner tone="info">This costing is approved. Saving these changes starts version {saved!.version_no + 1}; the approved version is kept.</Banner>}
      {saved?.status === 'approved' && saved.changed_since_approval && !reopens && (
        <Banner tone="warn">Ingredient costs have moved since version {saved.version_no} was approved. The figures here are today’s; the approved ones are kept on the <Link to={back.to}>costing sheet</Link>.</Banner>
      )}
      <datalist id="recipe-units">{['kg', 'g', 'L', 'ml', 'portion', 'piece', 'plate', 'pot', 'tray', 'bottle', 'loaf'].map((u) => <option key={u} value={u} />)}</datalist>

      <fieldset className="plain" disabled={!editable}>
        <Panel title="Product information">
          <div className="stack">
            <div className="grid-form">
              <Field label="Product name" error={fe?.name}><Input value={f.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} /></Field>
              <Field label="Business"><Input disabled value={sheet?.product.business.name ?? ''} /></Field>
              <Field label="Category">
                <Select value={f.category} onChange={(e) => set({ category: e.target.value })}>
                  <option value="">Choose a category</option>
                  {RECIPE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                </Select>
              </Field>
              {f.category === 'Other' && <Field label="Which category" hint="Optional"><Input value={f.categoryTyped} maxLength={100} onChange={(e) => set({ categoryTyped: e.target.value })} /></Field>}
              <Field label={`Current selling price (${sym()})`} hint={`For one ${soldAs}. Kept for comparison; a suggested price never replaces it.`} error={fe?.currentPrice}>
                <NumberInput value={f.price} disabled={!priceable} onChange={(v) => set({ price: v })} />
              </Field>
              <Measure label="Original recipe batch size" hint="The batch the quantities below are for" error={fe?.batchSize} qty={f.batchSize} unit={f.batchUnit} onQty={(v) => set({ batchSize: v })} onUnit={(v) => set({ batchUnit: v })} />
            </div>
            {!more ? <div><button type="button" className="link small" onClick={() => setMore(true)}>Add a description, preparation or notes</button></div> : (
              <div className="grid-2">
                <Field label="Description"><Textarea rows={3} value={f.description} maxLength={2000} onChange={(e) => set({ description: e.target.value })} /></Field>
                <Field label="Preparation"><Textarea rows={3} value={f.preparation} maxLength={10000} onChange={(e) => set({ preparation: e.target.value })} /></Field>
                <Field label="Notes"><Textarea rows={3} value={f.notes} maxLength={2000} onChange={(e) => set({ notes: e.target.value })} /></Field>
              </div>
            )}
          </div>
        </Panel>
      </fieldset>

      <fieldset className="plain" disabled={!editable}>
        <Panel title="Recipe ingredients" actions={editable && <Button variant="secondary" onClick={addLine}>Add ingredient</Button>} flush>
          <ErrorBanner error={ingredients.error} />
          {f.lines.length === 0 ? (
            <Empty title="No ingredients yet" action={editable ? <Button onClick={addLine}>Add the first ingredient</Button> : undefined}>
              Choose each ingredient from the list and enter how much one batch uses. Its cost comes with it.
            </Empty>
          ) : (
            <div className="table-wrap roomy">
              <table className="table cards lines">
                <thead><tr><th>Ingredient</th><th className="num">Quantity</th><th>Unit</th><th className="num">Effective unit cost</th><th className="num">Total cost</th><th><span className="visually-hidden">Action</span></th></tr></thead>
                <tbody ref={linesRef}>
                  {f.lines.map((l) => {
                    const i = byId.get(l.ingredientId);
                    const c = costed.get(l.key);
                    const name = nameOf(l.ingredientId);
                    const uncosted = i ? costProblem(i) : null;
                    const own = [...new Set([...packUnits(i), ...(UNITS.includes(l.unit) ? [] : [l.unit.toLowerCase()])])];
                    return (
                      <tr key={l.key}>
                        <td className="pick">
                          <Combobox
                            label="Ingredient" placeholder="Search ingredients" invalid={!!c?.error} disabled={!editable}
                            options={name && !i ? [...choices, { value: l.ingredientId, label: `${name} (retired)` }] : choices}
                            value={l.ingredientId}
                            always={scope.kind === 'client' && canEdit(scope, 'ingredients') ? { value: ADD, label: 'Not in the list? Add it to the ingredients' } : undefined}
                            onChange={(v, typed) => (v === ADD ? setAdding({ line: l.key, name: typed }) : pick(l.key, v))}
                          />
                          {(c?.error || uncosted) && <div className="small line-problem">{c?.error ?? uncosted}</div>}
                        </td>
                        <td className="num" data-label="Quantity"><NumberInput aria-label={`Quantity of ${name ?? 'ingredient'}`} value={l.qty} onChange={(v) => setLine(l.key, { qty: v })} /></td>
                        <td data-label="Unit">
                          <Select aria-label={`Unit of ${name ?? 'ingredient'}`} value={UNITS.includes(l.unit) ? l.unit : l.unit.toLowerCase()} onChange={(e) => setLine(l.key, { unit: e.target.value })}>
                            {UNITS.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}
                            {own.map((u) => <option key={u} value={u}>{u}</option>)}
                          </Select>
                        </td>
                        <td className="num" data-label="Effective unit cost">
                          {i?.usable_unit_cost ? <>{unitCost(i.usable_unit_cost)} / {unitLabel(i.standard_unit)}</> : <span className="muted">—</span>}
                          {c?.costPerRecipeUnit && c.unit !== c.standardUnit && <div className="small muted">{unitCost(c.costPerRecipeUnit)} / {unitLabel(c.unit)}</div>}
                          {i && i.costing_method !== 'standard' && i.yield_pct && <div className="small muted">{plain(i.yield_pct, 1)}% yield{i.yield_method === 'estimated' ? ', estimated' : i.yield_method === 'measured' ? ', actual' : ''}</div>}
                        </td>
                        <td className="num" data-label="Total cost"><strong>{c?.cost ? naira(c.cost) : '—'}</strong></td>
                        <td className="num cell-actions">{editable && <Button variant="ghost" size="small" aria-label={`Remove ${name ?? 'this line'}`} onClick={() => set({ lines: f.lines.filter((x) => x.key !== l.key) })}>Remove</Button>}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot><tr className="grand"><td colSpan={4}>Total recipe ingredient cost</td><td className="num">{naira(total)}</td><td /></tr></tfoot>
              </table>
            </div>
          )}
          {broken.length > 0 && <div className="panel-body"><Banner tone="warn">There is no total until every line can be costed. Change the unit of the marked {broken.length === 1 ? 'line' : 'lines'}, or give the ingredient a conversion.</Banner></div>}
        </Panel>
      </fieldset>

      {/* Working out a different batch needs no editing right: it changes nothing until it is saved. */}
      <Panel title="Batch scaling" actions={staff && editable && saved && scaled && <Button variant="secondary" busy={separate.isPending} disabled={dirty && changed.some((k) => k !== 'newBatch')}
        onClick={async () => {
          if (await confirmStep({ title: 'Save this batch as a separate recipe?', body: `A new draft recipe is added at a batch of ${counted(f.newBatch, asUnit(f.batchUnit))}, with every quantity scaled. ${saved.name} stays as it is.`, confirmLabel: 'Save as a separate recipe' })) { release(); separate.mutate(); }
        }}>Save as a separate recipe</Button>}>
        <div className="stack">
          <div className="grid-form">
            <Field label="Original batch size"><Input className="num" disabled value={isPositive(f.batchSize) ? counted(f.batchSize, asUnit(f.batchUnit)) : ''} /></Field>
            <Field label={`New production batch size${f.batchUnit.trim() ? ` (${f.batchUnit.trim()})` : ''}`} hint="Leave empty to cost the original batch"><NumberInput value={f.newBatch} onChange={(v) => set({ newBatch: v })} /></Field>
            <Field label="Scaling factor" hint="New ÷ original"><Input className="num" disabled value={isPositive(f.newBatch) && factor ? `× ${plain(factor, 4)}` : ''} /></Field>
          </div>
          {scaled && sheet!.ingredients.length > 0 && (
            <>
              <div className="table-wrap">
                <table className="table cards">
                  <thead><tr><th>Ingredient</th><th className="num">Original quantity</th><th className="num">Scaled quantity</th><th className="num">Original cost</th><th className="num">Scaled cost</th></tr></thead>
                  <tbody>
                    {sheet!.ingredients.map((l) => (
                      <tr key={l.id}>
                        <td>{l.name}</td>
                        <td className="num" data-label="Original quantity">{plain(l.qty, 3)} {unitLabel(l.unit)}</td>
                        <td className="num" data-label="Scaled quantity"><strong>{plain(l.scaledQty, 3)} {unitLabel(l.unit)}</strong></td>
                        <td className="num" data-label="Original cost">{naira(l.cost)}</td>
                        <td className="num" data-label="Scaled cost"><strong>{naira(l.scaledCost)}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Figures items={[
                { label: 'Ingredient cost of this batch', value: naira(scaled.ingredientCost) },
                ...(scaled.production ? [{ label: 'It should produce', value: counted(scaled.production, asUnit(f.productionUnit)) }] : []),
                ...(scaled.saleable ? [{ label: 'Of which saleable', value: counted(scaled.saleable, soldAs, 2) }] : []),
                ...(Number(scaled.otherDirectCost) ? [{ label: 'Packaging, labour and other', value: naira(scaled.otherDirectCost) }] : []),
              ]} />
              <p className="small muted">Every quantity moves by the same factor, so the cost of one {soldAs} stays the same. The original recipe is not changed.</p>
            </>
          )}
        </div>
      </Panel>

      <fieldset className="plain" disabled={!editable}>
        <Panel title="Production output">
          <div className="grid-form wide">
            <Measure label="Expected production output" hint="What the original batch produces" error={fe?.expectedOutput} qty={f.output} unit={f.productionUnit} onQty={(v) => set({ output: v })} onUnit={(v) => set({ productionUnit: v })} />
            <Measure label="Standard portion size" fixed units={PORTION_UNITS} hint={theoretical ? `The batch gives ${plain(theoretical, 2)} in theory` : saved?.portion_size && !saved.portion_qty ? `Recorded as “${saved.portion_size}”` : 'Where it applies'} error={fe?.portionQty}
              qty={f.portionQty} unit={f.portionUnit} onQty={(v) => set({ portionQty: v })} onUnit={(v) => set({ portionUnit: v })} />
            <Measure label="Expected saleable output" qty={f.saleable} unit={f.outputUnit} onQty={(v) => set({ saleable: v })} onUnit={(v) => set({ outputUnit: v })}
              error={(settled && sheet?.output.problem) || fe?.expectedSaleableOutput}
              hint={theoretical && !f.saleable && editable
                ? <button type="button" className="link" onClick={() => set({ saleable: trimZeros(plain(theoretical, 0).replace(/,/g, '')) })}>Nothing is lost: use {plain(theoretical, 0)}</button>
                : 'What can be sold after losses. Costs are spread over this.'} />
          </div>
        </Panel>
      </fieldset>

      <Panel title="Cost summary">
        <div className="stack">
          <Figures items={[
            { label: 'Total batch ingredient cost', value: naira(total) },
            { label: 'Expected saleable output', value: isPositive(f.saleable) ? counted(f.saleable, soldAs) : '—' },
            { label: `Ingredient cost per ${soldAs}`, value: <strong>{naira(perUnit)}</strong> },
            ...(sheet?.ingredientCost.perPortion && perUnit && sheet.output.portion ? [{ label: `Per ${plain(sheet.output.portion.qty, 3)} ${unitLabel(sheet.output.portion.unit)} portion`, value: naira(sheet.ingredientCost.perPortion) }] : []),
            { label: 'Current selling price', value: isPositive(f.price) ? naira(f.price) : 'Not recorded' },
            ...(perUnit && sheet?.currentPriceCheck ? [{ label: 'Price left after ingredients', value: `${naira(sheet.currentPriceCheck.afterIngredients)}` }, { label: 'Ingredients as a share of the price', value: pct(sheet.currentPriceCheck.ingredientPct) }] : []),
          ]} />
          <p className="small muted">
            Ingredients only, not the full cost of the product. Packaging, labour, other direct costs and overhead are added on the {saved ? <Link to={back.to}>product costing sheet</Link> : 'product costing sheet'}.
          </p>
        </div>
      </Panel>

      {editable && (
        <div className="savebar">
          <div className="savebar-text">
            {save.error instanceof ApiError && save.error.code === 'STALE_VERSION'
              ? <span className="line-problem">This recipe changed while you were editing. Reload the page to see the latest version.</span>
              : save.error ? <span className="line-problem">{errorMessage(save.error)}</span>
              : preview.error ? <span className="line-problem">{errorMessage(preview.error)}</span>
              : (dirty || !saved) && problem ? <span className="small">{problem}.</span>
              : <span className="small muted">{dirty ? 'Changes not saved yet.' : saved ? 'All changes saved.' : ''}</span>}
          </div>
          <span className="savebar-cost"><span className="small muted">Ingredient cost per {soldAs}</span> <strong>{naira(perUnit)}</strong></span>
          {dirty && saved && <Button variant="secondary" onClick={() => { save.reset(); setF(start); }}>Discard</Button>}
          <Button busy={save.isPending} disabled={!!problem || !dirty} onClick={() => save.mutate()}>{saved ? 'Save recipe' : 'Add recipe'}</Button>
        </div>
      )}

      {adding && (
        <IngredientForm
          scope={scope} ingredient={null} name={adding.name}
          onClose={() => setAdding(null)}
          onSaved={(r) => {
            qc.setQueryData<{ items: Ingredient[] }>(['ingredients', base], (d) => (d ? { ...d, items: [...d.items, r.ingredient].sort((a, b) => a.name.localeCompare(b.name)) } : d));
            qc.invalidateQueries({ queryKey: ['ingredients', base] });
            pick(adding.line, r.ingredient.id, r.ingredient);
            toast(`${r.ingredient.name} added to the ingredients`);
            setAdding(null);
          }}
        />
      )}
    </div>
  );
}
