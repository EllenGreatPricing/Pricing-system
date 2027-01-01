import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { Link } from 'react-router';
import { basePath, type Scope } from '../../lib/scope';
import { naira, plain, sym, unitCost, unitLabel } from '../../lib/format';
import { Banner, Button, ErrorBanner, Field, Input, Modal, NumberInput, Select, Textarea } from '../../components/ui';
import {
  costProblem, dimensionOf, INGREDIENT_CATEGORIES, isDecimal, isPositive, measured, onboardingPath, opt, trimZeros, unitName, UNITS, useSettled,
  type Ingredient, type PackLevel, type Recalculated,
} from './shared';
import { useUnsavedChanges } from '../../lib/unsaved';

/** The measured units an ingredient is bought in, and the packs it comes in. */
const MEASURES: [string, string][] = [['kg', 'Kilogram (kg)'], ['g', 'Gram (g)'], ['l', 'Litre (L)'], ['ml', 'Millilitre (ml)'], ['pc', 'Piece']];
const PACKS = ['pack', 'sachet', 'bottle', 'carton', 'bag', 'tin'];
const OTHER = 'other';
const BASE_UNIT = { weight: 'g', volume: 'ml', count: 'pc' } as const;
const WEIGHT_VOLUME = UNITS.filter((u) => dimensionOf(u) !== 'count');
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A unit as picked from a list, or typed in under "Other". */
type Unit = { pick: string; typed: string };
type Level = { qty: string; unit: Unit };
const unitOf = (u: Unit) => (u.pick === OTHER ? u.typed.trim().toLowerCase() : u.pick);
const asUnit = (u: string, picks: string[]): Unit => (picks.includes(u) ? { pick: u, typed: '' } : { pick: OTHER, typed: u });
const BUY = [...MEASURES.map(([v]) => v), ...PACKS];
const HOLD = [...BUY, 'container'];
const emptyLevel = (): Level => ({ qty: '', unit: { pick: 'kg', typed: '' } });

type Form = {
  name: string; category: string; categoryTyped: string; supplier: string; notes: string;
  qty: string; unit: Unit; levels: Level[]; price: string; priceDate: string;
  standardUnit: string; pieceQty: string; pieceUnit: string; density: string; ownName: string; ownQty: string; ownUnit: string;
  hasYield: boolean; yieldMethod: 'measured' | 'estimated' | ''; original: string; usable: string; yieldUnit: string; yieldPct: string;
};

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function initial(i: Ingredient | null): Form {
  if (!i) {
    return {
      name: '', category: '', categoryTyped: '', supplier: '', notes: '', qty: '1', unit: { pick: 'kg', typed: '' }, levels: [emptyLevel()], price: '', priceDate: today(),
      standardUnit: 'g', pieceQty: '', pieceUnit: 'g', density: '', ownName: '', ownQty: '', ownUnit: 'g',
      hasYield: false, yieldMethod: 'measured', original: '', usable: '', yieldUnit: 'kg', yieldPct: '',
    };
  }
  const listed = !i.category || INGREDIENT_CATEGORIES.includes(i.category);
  const levels = (i.pack_levels ?? []).map((l) => ({ qty: trimZeros(l.qty), unit: asUnit(l.unit, HOLD) }));
  const hasYield = i.costing_method !== 'standard';
  // A usable quantity recorded the earlier way was out of the whole purchase, in the standard unit.
  const weighed = i.yield_original_qty
    ? { original: trimZeros(i.yield_original_qty), usable: trimZeros(i.yield_usable_qty), yieldUnit: i.yield_unit! }
    : i.costing_method === 'direct_usable' && i.usable_qty
      ? { original: trimZeros(i.purchased_std_qty), usable: trimZeros(i.usable_qty), yieldUnit: i.standard_unit }
      : { original: '', usable: '', yieldUnit: levels.length ? unitOf(levels[levels.length - 1]!.unit) : i.bought_unit ?? i.standard_unit };
  // The pack's own name is part of the purchase; only a separate one is shown as an extra unit.
  const own = i.custom_unit && !levels.length ? i : null;
  return {
    name: i.name, category: listed ? i.category ?? '' : 'Other', categoryTyped: listed ? '' : i.category!, supplier: i.supplier ?? '', notes: i.notes ?? '',
    qty: trimZeros(i.purchase_qty), unit: asUnit(i.bought_unit ?? i.purchase_unit, BUY), levels: levels.length ? levels : [emptyLevel()],
    price: trimZeros(i.price), priceDate: (i.price_date ?? '').slice(0, 10), standardUnit: i.standard_unit,
    pieceQty: trimZeros(i.piece_qty), pieceUnit: i.piece_unit ?? 'g', density: trimZeros(i.density_g_per_ml),
    ownName: own?.custom_unit ?? '', ownQty: trimZeros(own?.custom_unit_qty), ownUnit: own?.custom_unit_content ?? 'g',
    hasYield, yieldMethod: (i.yield_method as Form['yieldMethod']) ?? '', ...weighed, yieldPct: hasYield && !weighed.original ? trimZeros(i.yield_pct) : '',
  };
}

/** The steps still in play: each pack asks what it holds, until a step is a measured unit. */
function liveLevels(f: Form): Level[] {
  if (dimensionOf(unitOf(f.unit))) return [];
  const end = f.levels.findIndex((l) => dimensionOf(unitOf(l.unit)) !== null);
  return end < 0 ? f.levels : f.levels.slice(0, end + 1);
}

/** What the API is sent, in parts, so an edit sends only the parts that changed. */
function parts(f: Form) {
  const levels = liveLevels(f);
  const weighed = f.hasYield && !!f.original && !!f.usable;
  return {
    name: { name: f.name.trim() },
    category: { category: f.category === 'Other' ? f.categoryTyped.trim() || 'Other' : opt(f.category) },
    supplier: { supplier: opt(f.supplier) },
    notes: { notes: opt(f.notes) },
    purchase: { purchase: { qty: f.qty, unit: unitOf(f.unit), contains: levels.map((l): PackLevel => ({ qty: l.qty, unit: unitOf(l.unit) })) } },
    price: { price: f.price },
    priceDate: { priceDate: opt(f.priceDate) },
    standardUnit: { standardUnit: f.standardUnit },
    density: { densityGPerMl: opt(f.density) },
    piece: { pieceQty: opt(f.pieceQty), pieceUnit: f.pieceQty.trim() ? f.pieceUnit : null },
    ...(levels.length ? {} : { own: { customUnit: opt(f.ownName), customUnitQty: f.ownName.trim() ? opt(f.ownQty) : null, customUnitContent: f.ownName.trim() ? f.ownUnit : null } }),
    yield: !f.hasYield
      ? { yieldTest: null, usableQty: null, yieldPct: null, yieldMethod: null }
      : weighed
        ? { yieldTest: { originalQty: f.original, usableQty: f.usable, unit: f.yieldUnit }, yieldMethod: f.yieldMethod || null }
        : { yieldTest: null, usableQty: null, yieldPct: opt(f.yieldPct), yieldMethod: f.yieldMethod || null },
  } as Record<string, Record<string, unknown>>;
}

type Preview = {
  ingredient: Pick<Ingredient, 'purchased_std_qty' | 'standard_unit' | 'cost_per_standard_unit' | 'usable_std_qty' | 'yield_pct' | 'loss_pct' | 'usable_unit_cost' | 'calc_errors'>;
  recipes: { id: string; name: string; status: string; outputUnit: string; before: string | null; after: string | null }[];
};

/**
 * Adds an ingredient, edits one, or (`priceOnly`) records a new purchase of one. A client may
 * only do the last to an ingredient that is already there. The figures are the API's: it costs
 * the entry as a save would and keeps nothing.
 */
export function IngredientForm({ scope, ingredient, name, priceOnly: asked, onClose, onSaved }: {
  scope: Scope; ingredient: Ingredient | null; /** A name already typed elsewhere, for a new one. */ name?: string; priceOnly?: boolean; onClose: () => void;
  onSaved: (r: { ingredient: Ingredient; recalculated: Recalculated }) => void;
}) {
  const client = scope.kind === 'client';
  const priceOnly = !!ingredient && (!!asked || client);
  // For the team, what the client's onboarding holds (name, category, purchase, price) is changed there, so it is kept once.
  const sourced = scope.kind === 'staff' && !!ingredient?.from_onboarding;
  const base = basePath(scope);
  const [start] = useState(() => initial(ingredient));
  const [f, setF] = useState<Form>(() => (priceOnly ? { ...start, priceDate: today() } : name ? { ...start, name } : start));
  const [dated, setDated] = useState(false);
  const [unitChosen, setUnitChosen] = useState(!!ingredient);
  const [extra, setExtra] = useState(!!(start.ownName || start.density || start.pieceQty));
  const set = (patch: Partial<Form>) => setF((s) => ({ ...s, ...patch }));
  /** A new price or purchase is dated today unless a date is given. */
  const buy = (patch: Partial<Form>) => setF((s) => {
    const next = { ...s, ...patch, ...(dated ? {} : { priceDate: today() }) };
    const levels = liveLevels(next);
    const measure = levels.length ? unitOf(levels[levels.length - 1]!.unit) : unitOf(next.unit);
    const dim = dimensionOf(measure);
    // Until someone chooses, the standard unit follows what is bought: kilograms are used in grams.
    return dim && !unitChosen ? { ...next, standardUnit: BASE_UNIT[dim], ...(next.original || next.usable ? {} : { yieldUnit: measure }) } : next;
  });
  const setLevel = (k: number, patch: Partial<Level>) => {
    const next = f.levels.map((l, j) => (j === k ? { ...l, ...patch } : l));
    if (k === next.length - 1 && patch.unit && dimensionOf(unitOf(patch.unit)) === null && next.length < 5) next.push(emptyLevel());
    buy({ levels: next });
  };

  const levels = liveLevels(f);
  const names = [unitOf(f.unit), ...levels.slice(0, -1).map((l) => unitOf(l.unit))];
  const measure = levels.length ? unitOf(levels[levels.length - 1]!.unit) : unitOf(f.unit);
  const from = dimensionOf(measure), to = dimensionOf(f.standardUnit);
  // Weight, volume and count are only ever converted through a figure given for this ingredient.
  const needsPiece = !!from && !!to && from !== to && (from === 'count' || to === 'count');
  const reached = needsPiece ? dimensionOf(f.pieceUnit) : from === 'count' ? to : from;
  const needsDensity = !!from && !!to && from !== to && (needsPiece ? reached !== (from === 'count' ? to : from) : true);

  const now = parts(f), was = parts(start);
  const changed = Object.fromEntries(Object.keys(now).filter((k) => !ingredient || JSON.stringify(now[k]) !== JSON.stringify(was[k])).map((k) => [k, now[k]!]));
  if (priceOnly) for (const k of Object.keys(changed)) if (!['purchase', 'price', 'priceDate', 'supplier'].includes(k)) delete changed[k];
  const body = Object.assign({}, ...Object.values(changed)) as Record<string, unknown>;
  const dirty = JSON.stringify(f) !== JSON.stringify(start) && Object.keys(changed).some((k) => k !== 'priceDate' || !priceOnly);
  const release = useUnsavedChanges(dirty);

  const costingProblem =
    !isPositive(f.qty) ? 'Enter the purchase quantity'
    : !unitOf(f.unit) ? 'Name the purchase unit'
    : levels.some((l) => !unitOf(l.unit)) ? 'Name each pack in the packaging'
    : levels.some((l) => !isPositive(l.qty)) ? `Say how much one ${names[levels.findIndex((l) => !isPositive(l.qty))]} holds`
    : !from ? `Say what one ${measure} holds`
    : !isDecimal(f.price) ? 'Enter the purchase price'
    : f.density && !isPositive(f.density) ? 'Density must be above 0'
    : f.pieceQty && !isPositive(f.pieceQty) ? 'What one piece weighs or holds must be above 0'
    : f.ownName.trim() && !levels.length && !isPositive(f.ownQty) ? `Say how much one ${f.ownName.trim()} holds`
    : f.hasYield && (!!f.original !== !!f.usable) ? 'Enter both the original and the usable quantity'
    : f.hasYield && f.original && !(isPositive(f.original) && isPositive(f.usable)) ? 'Yield quantities must be above 0'
    : f.hasYield && f.original && Number(f.usable) > Number(f.original) ? 'The usable quantity cannot be more than the original quantity'
    : f.hasYield && !f.original && !(isPositive(f.yieldPct) && Number(f.yieldPct) <= 100) ? 'Enter the usable quantity, or a yield above 0 and up to 100%'
    : f.hasYield && !f.yieldMethod ? 'Say whether the yield is actual or estimated'
    : null;
  const problem = !f.name.trim() ? 'Enter the ingredient name' : costingProblem;

  const draft = useSettled(JSON.stringify(costingProblem ? null : { ...body, name: undefined, ...(ingredient ? { id: ingredient.id } : {}) }), 350);
  const preview = useQuery({
    queryKey: ['ingredient-preview', base, ingredient?.row_version ?? 0, draft],
    queryFn: () => api<Preview>(`${base}/ingredients/preview`, { body: JSON.parse(draft) }),
    enabled: draft !== 'null', placeholderData: (p) => p, retry: false, gcTime: 0,
  });
  const shown = !costingProblem && preview.data ? preview.data : null;

  const save = useMutation({
    mutationFn: () => ingredient
      ? api<{ ingredient: Ingredient; recalculated: Recalculated }>(`/v1/ingredients/${ingredient.id}`, { method: 'PATCH', body: { rowVersion: ingredient.row_version, ...body } })
      : api<{ ingredient: Ingredient; recalculated: Recalculated }>(`${base}/ingredients`, { body }),
    onSuccess: (r) => { release(); onSaved(r); },
  });
  // Onboarding left the yield open; the team can settle it as "no adjustment needed" without entering one.
  const noYield = useMutation({
    mutationFn: () => api<{ ingredient: Ingredient; recalculated: Recalculated }>(`/v1/ingredients/${ingredient!.id}`, { method: 'PATCH', body: { rowVersion: ingredient!.row_version, yieldReview: null } }),
    onSuccess: (r) => { release(); onSaved(r); },
  });
  const fe = save.error instanceof ApiError ? save.error.fields : undefined;
  const moved = shown?.recipes.filter((r) => r.before !== r.after) ?? [];
  const pack = !dimensionOf(unitOf(f.unit));

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={!ingredient ? 'Add ingredient' : priceOnly ? `Update price: ${ingredient.name}` : `Edit ${ingredient.name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button busy={save.isPending} onClick={() => save.mutate()} disabled={!!problem || (!!ingredient && !dirty)}>
            {!ingredient ? 'Add ingredient' : priceOnly ? 'Save new price' : 'Save ingredient'}
          </Button>
        </>
      }
    >
      <div className="stack form-parts">
        {save.error instanceof ApiError && save.error.code === 'STALE_VERSION'
          ? <Banner tone="error">Someone else changed this ingredient while you were editing. Close this window and open it again to see their changes.</Banner>
          : <ErrorBanner error={save.error} />}
        {!client && !priceOnly && ingredient?.yield_review === 'needed' && (
          <Banner tone="warn">
            The client had no yield figures for this ingredient at onboarding. Decide whether to measure it or use an estimate, then enter it under Yield; saving clears this flag.{' '}
            <button type="button" className="link" disabled={noYield.isPending} onClick={() => noYield.mutate()}>No yield adjustment is needed</button>
            {noYield.error && <div>{noYield.error instanceof Error ? noYield.error.message : 'Could not save'}</div>}
          </Banner>
        )}
        {client && ingredient && <Banner tone="info">Record your latest purchase here. Ask your consultant to change anything else.</Banner>}
        {sourced && scope.kind === 'staff' && (
          <Banner tone="info">
            The name, category, purchase and price of this ingredient come from the client’s onboarding and are changed there.{' '}
            <Link to={onboardingPath(scope.businessId, 'ingredients')}>Edit Ingredient Information</Link>. The costing details below are set here.
          </Banner>
        )}

        {!priceOnly && (
          <section>
            <h4>Ingredient</h4>
            <div className="grid-form">
              <Field label="Ingredient name" error={fe?.name}><Input value={f.name} disabled={sourced} onChange={(e) => set({ name: e.target.value })} autoFocus={!ingredient} /></Field>
              <Field label="Category" error={fe?.category}>
                <Select value={f.category} disabled={sourced} onChange={(e) => set({ category: e.target.value })}>
                  <option value="">Choose a category</option>
                  {INGREDIENT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                </Select>
              </Field>
              {f.category === 'Other' && <Field label="Which category" hint="Optional"><Input value={f.categoryTyped} maxLength={100} disabled={sourced} onChange={(e) => set({ categoryTyped: e.target.value })} /></Field>}
              <Field label="Supplier" hint="Optional"><Input value={f.supplier} onChange={(e) => set({ supplier: e.target.value })} /></Field>
            </div>
          </section>
        )}

        <section>
          <h4>Purchase</h4>
          <div className="grid-form">
            <Field label="Purchase quantity"><NumberInput value={f.qty} disabled={sourced} onChange={(v) => buy({ qty: v })} /></Field>
            <Field label="Purchase unit" hint={pack ? undefined : 'How it is sold to you'}>
              <Select value={f.unit.pick} disabled={priceOnly || sourced} onChange={(e) => buy({ unit: { pick: e.target.value, typed: '' } })}>
                {MEASURES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                {PACKS.map((p) => <option key={p} value={p}>{capital(p)}</option>)}
                <option value={OTHER}>Other</option>
              </Select>
            </Field>
            {f.unit.pick === OTHER && <Field label="Name of the unit"><Input value={f.unit.typed} maxLength={20} disabled={priceOnly || sourced} placeholder="e.g. crate" onChange={(e) => buy({ unit: { pick: OTHER, typed: e.target.value } })} /></Field>}
            <Field label={`Purchase price (${sym()})`} hint="For the whole purchase" error={fe?.price}><NumberInput value={f.price} autoFocus={priceOnly && !sourced} disabled={sourced} onChange={(v) => buy({ price: v })} /></Field>
            <Field label="Date of purchase" error={fe?.priceDate}><Input type="date" value={f.priceDate} max={today()} onChange={(e) => { setDated(true); set({ priceDate: e.target.value }); }} /></Field>
            {priceOnly && <Field label="Supplier" hint="Optional"><Input value={f.supplier} onChange={(e) => set({ supplier: e.target.value })} /></Field>}
          </div>
          {levels.map((l, k) => (
            <div className="pack-step" key={k}>
              <span>One <strong>{names[k] || 'unit'}</strong> holds</span>
              <NumberInput aria-label={`Quantity one ${names[k]} holds`} value={l.qty} disabled={sourced} onChange={(v) => setLevel(k, { qty: v })} />
              <Select aria-label={`Unit one ${names[k]} holds`} value={l.unit.pick} disabled={priceOnly || sourced} onChange={(e) => setLevel(k, { unit: { pick: e.target.value, typed: '' } })}>
                {MEASURES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                {['container', ...PACKS].filter((p) => !names.slice(0, k + 1).includes(p)).map((p) => <option key={p} value={p}>{capital(p)}</option>)}
                <option value={OTHER}>Other</option>
              </Select>
              {l.unit.pick === OTHER && <Input aria-label="Name of the unit" value={l.unit.typed} maxLength={20} disabled={priceOnly || sourced} placeholder="e.g. tub" onChange={(e) => setLevel(k, { unit: { pick: OTHER, typed: e.target.value } })} />}
            </div>
          ))}
        </section>

        {!priceOnly && (
          <section>
            <h4>Unit conversion</h4>
            <div className="grid-form">
              <Field label="Standard measurement unit" hint="What recipes are costed in">
                <Select value={f.standardUnit} onChange={(e) => { setUnitChosen(true); set({ standardUnit: e.target.value }); }}>
                  {UNITS.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}
                </Select>
              </Field>
              {(needsPiece || extra) && (
                <>
                  <Field label="One piece weighs or holds" hint={needsPiece ? 'Needed to turn pieces into this unit' : 'If recipes count it in pieces'} error={fe?.pieceQty}><NumberInput value={f.pieceQty} onChange={(v) => set({ pieceQty: v })} /></Field>
                  <Field label="Of"><Select value={f.pieceUnit} onChange={(e) => set({ pieceUnit: e.target.value })}>{WEIGHT_VOLUME.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}</Select></Field>
                </>
              )}
              {(needsDensity || extra) && (
                <Field label="Density (g per ml)" hint={needsDensity ? 'Needed between weight and volume. Water is 1, cooking oil about 0.92' : 'If recipes switch between weight and volume'} error={fe?.densityGPerMl}><NumberInput value={f.density} onChange={(v) => set({ density: v })} /></Field>
              )}
              {extra && !levels.length && (
                <>
                  <Field label="A unit of its own" hint="Optional, such as a wrap or a cube" error={fe?.customUnit}><Input value={f.ownName} maxLength={20} onChange={(e) => set({ ownName: e.target.value })} /></Field>
                  {f.ownName.trim() && (
                    <>
                      <Field label={`One ${f.ownName.trim()} holds`} error={fe?.customUnitQty}><NumberInput value={f.ownQty} onChange={(v) => set({ ownQty: v })} /></Field>
                      <Field label="Of"><Select value={f.ownUnit} onChange={(e) => set({ ownUnit: e.target.value })}>{UNITS.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}</Select></Field>
                    </>
                  )}
                </>
              )}
            </div>
            {!extra && <button type="button" className="link small" onClick={() => setExtra(true)}>Recipes also measure it another way</button>}
          </section>
        )}

        {!priceOnly && (
          <section>
            <h4>Yield</h4>
            <label className="check"><input type="checkbox" checked={f.hasYield} onChange={(e) => set({ hasYield: e.target.checked, yieldMethod: f.yieldMethod || 'measured' })} /> Cleaning, trimming or preparation leaves less to use</label>
            {f.hasYield && (
              <div className="stack" style={{ marginTop: 12 }}>
                <div className="segmented" role="group" aria-label="Kind of yield" style={{ maxWidth: 360 }}>
                  <button type="button" aria-pressed={f.yieldMethod === 'measured'} onClick={() => set({ yieldMethod: 'measured' })}>Actual, measured</button>
                  <button type="button" aria-pressed={f.yieldMethod === 'estimated'} onClick={() => set({ yieldMethod: 'estimated' })}>Estimated</button>
                </div>
                <div className="grid-form">
                  <Field label="Original quantity" hint="Before preparation"><NumberInput value={f.original} onChange={(v) => set({ original: v })} /></Field>
                  <Field label="Usable quantity" hint="After preparation" error={fe?.['yieldTest.usableQty']}><NumberInput value={f.usable} onChange={(v) => set({ usable: v })} /></Field>
                  <Field label="Measured in"><Select value={f.yieldUnit} onChange={(e) => set({ yieldUnit: e.target.value })}>{UNITS.map((u) => <option key={u} value={u}>{unitLabel(u)}</option>)}</Select></Field>
                  {f.original || f.usable
                    ? <Field label="Yield %" hint="Usable ÷ original × 100"><Input className="num" disabled value={shown?.ingredient.yield_pct ? plain(shown.ingredient.yield_pct, 2) : ''} /></Field>
                    : <Field label="Or yield %" hint="If you know only the percentage" error={fe?.yieldPct}><NumberInput value={f.yieldPct} onChange={(v) => set({ yieldPct: v })} /></Field>}
                </div>
              </div>
            )}
          </section>
        )}

        {!priceOnly && <Field label="Notes" hint="Optional"><Textarea rows={2} value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>}

        <section className="cost-result" aria-live="polite">
          <h4>{priceOnly ? 'New cost' : 'Cost'}</h4>
          {costingProblem ? <p className="muted">{costingProblem} to see the cost.</p>
            : preview.error ? <p className="loss-text">{preview.error instanceof Error ? preview.error.message : 'The cost could not be worked out'}</p>
            : !shown ? <p className="muted">Working out…</p>
            : costProblem(shown.ingredient) ? <p className="loss-text">{costProblem(shown.ingredient)}</p>
            : (
              <>
                <p className="cost-headline"><strong>{unitCost(shown.ingredient.usable_unit_cost)}</strong> per {f.hasYield && !priceOnly ? 'usable ' : ''}{unitName(shown.ingredient.standard_unit)}</p>
                <p className="small muted">
                  {naira(f.price)} for {measured(shown.ingredient.purchased_std_qty, shown.ingredient.standard_unit)}
                  {shown.ingredient.usable_std_qty && <>, of which {measured(shown.ingredient.usable_std_qty, shown.ingredient.standard_unit)} usable ({plain(shown.ingredient.yield_pct, 2)}% yield)</>}
                  {ingredient?.usable_unit_cost && ingredient.usable_unit_cost !== shown.ingredient.usable_unit_cost && <>. Now {unitCost(ingredient.usable_unit_cost)} per {unitName(ingredient.standard_unit)}</>}
                </p>
                {moved.length > 0 && (
                  <div className="table-wrap">
                    <table className="table compact">
                      <thead><tr><th>Recipes this recalculates</th><th className="num">Direct cost now</th><th className="num">After saving</th></tr></thead>
                      <tbody>
                        {moved.map((r) => (
                          <tr key={r.id}>
                            <td>{r.name}{r.status === 'approved' && <div className="small muted">Approved. The approved version is kept</div>}</td>
                            <td className="num">{naira(r.before)}</td>
                            <td className="num">{r.after ? <>{naira(r.after)} <span className="small muted">per {r.outputUnit}</span></> : <span className="badge warn">Cannot be costed</span>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
        </section>
        {!costingProblem && problem && <p className="small muted">{problem} to save.</p>}
      </div>
    </Modal>
  );
}
