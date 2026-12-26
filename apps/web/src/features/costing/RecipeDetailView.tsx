import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, errorMessage } from '../../lib/api';
import { appPath, canEdit, type Scope } from '../../lib/scope';
import { currency, date, dateTime, naira, pct, pctToRate, plain, rateAsPct, shift, humanize, sym } from '../../lib/format';
import { useConfirm } from '../../components/Confirm';
import { useDocumentTitle } from '../../lib/title';
import { useUnsavedChanges } from '../../lib/unsaved';
import { BandDetail, Banner, Button, CalcErrors, Empty, ErrorBanner, Field, Figures, Input, Loading, Modal, NumberInput, Panel, Select, Status, Textarea, useToast } from '../../components/ui';
import { PriceBar } from '../../components/PriceBar';
import { MARGIN_STATUS, ReadOnlyNotice, isPositive, opt, trimZeros, useRecalc, useRetire, type Assessment, type Pricing, type Recalculated, type RecipeFull } from './shared';
import { RecipeEditor } from './RecipeEditor';

/** Spec 2.6.2 suggested target margins. */
const MARGIN_PRESETS = ['5', '10', '15', '20', '25', '30', '35', '40'];

const PRICE_LABEL: Record<string, string> = { current: 'Current price', proposed: 'Proposed price', suggested: 'Suggested price', rounded: 'Rounded price' };

const bare = (v: string | null | undefined) => (v === null || v === undefined ? '' : plain(v, 4).replace(/,/g, ''));

const plural = (unit: string, qty: string) => (qty.replace(/.0+$/, '') === '1' || unit.endsWith('s') ? unit : `${unit}s`);


export function RecipeDetailView({ scope, recipeId }: { scope: Scope; recipeId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { mark, cls } = useRecalc();
  const [editing, setEditing] = useState(false);
  const [scaling, setScaling] = useState(false);
  // Spec 2.3.4: approving a costing whose labour may also be in overhead needs a reason.
  const [labourConfirm, setLabourConfirm] = useState(false);
  const [labourNote, setLabourNote] = useState('');
  const navigate = useNavigate();
  const confirmStep = useConfirm();
  const staff = scope.kind === 'staff';
  const editable = canEdit(scope, 'recipes');

  const key = ['recipe', recipeId];
  const recipe = useQuery({ queryKey: key, queryFn: () => api<RecipeFull>(`/v1/recipes/${recipeId}`) });
  useDocumentTitle(recipe.data?.name);
  const versions = useQuery({
    queryKey: ['recipe-versions', recipeId],
    enabled: staff,
    queryFn: () => api<{ items: { id: string; version_no: number; engine_version: string; approved_at: string; snapshot: RecipeFull }[] }>(`/v1/recipes/${recipeId}/versions`),
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['recipes'] });
    qc.invalidateQueries({ queryKey: ['recipes'] });
    qc.invalidateQueries({ queryKey: ['recipe-versions', recipeId] });
  };

  const approve = useMutation({
    mutationFn: (labour?: { labourNote: string }) =>
      api(`/v1/recipes/${recipeId}/approve`, labour ? { body: { confirmLabourNotInOverhead: true, labourNote: labour.labourNote } } : { method: 'POST' }),
    onSuccess: () => {
      toast('Costing approved and saved as a version');
      setLabourConfirm(false);
      setLabourNote('');
      refresh();
    },
    onError: (e) => {
      // The check can turn up between loading the page and approving: show the reason form.
      if (e instanceof ApiError && e.code === 'LABOUR_DOUBLE_COUNT') { refresh(); setLabourConfirm(true); }
    },
  });

  // M8: a recipe no longer sold is retired, not deleted; it can be restored from the recipe list.
  const { retire } = useRetire('recipes', () => {
    qc.invalidateQueries({ queryKey: ['recipes'] });
    navigate(appPath(scope, 'recipes'));
  });
  const duplicate = useMutation({
    mutationFn: () => api<{ recipe: RecipeFull }>(`/v1/recipes/${recipeId}/duplicate`, { body: {} }),
    onSuccess: (res) => {
      toast(`Copied as “${res.recipe.name}”`);
      qc.invalidateQueries({ queryKey: ['recipes'] });
      navigate(appPath(scope, `recipes/${res.recipe.id}`));
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  if (recipe.error) {
    return recipe.error instanceof ApiError && recipe.error.status === 404 ? (
      <Empty title="Recipe not found" action={<Link to={appPath(scope, 'recipes')}>{scope.kind === 'client' ? 'Back to dishes' : 'Back to recipes'}</Link>}>It may have been removed, or it belongs to another business.</Empty>
    ) : (
      <ErrorBanner error={recipe.error} />
    );
  }
  if (!recipe.data) return <Loading />;
  const r = recipe.data;
  const p = r.pricing;
  // U2: approving keeps a permanent version, so it names what is being approved first.
  const askApprove = async () => {
    if (r.labourCheck?.status === 'warning') { approve.reset(); setLabourConfirm(true); return; }
    const ok = await confirmStep({
      title: r.status !== 'approved' ? 'Approve this costing?' : 'Approve the updated figures?',
      body: 'These figures are saved permanently as the next approved version. Reports use the approved costing.',
      details: [
        { label: 'Recipe', value: r.name },
        { label: 'Version', value: r.status === 'approved' ? r.version_no + 1 : r.version_no },
        { label: `Direct cost per ${r.output_unit}`, value: naira(r.direct_cost_per_unit) },
        ...(p?.evaluated_price ? [{ label: PRICE_LABEL[p.evaluated_price_type]!, value: naira(p.evaluated_price) }] : []),
      ],
      confirmLabel: 'Approve costing',
    });
    if (ok) approve.mutate();
  };

  return (
    <div className="stack">
      <BandDetail
        back={{ to: appPath(scope, 'recipes'), label: scope.kind === 'client' ? 'All dishes' : 'All recipes' }}
        title={r.name}
        badges={
          <>
            <Status value={r.status} label={`${r.status === 'approved' ? 'Approved' : 'Draft'}, version ${r.version_no}`} />
            {r.stale && <Status value="stale" label="Not up to date" />}
            {r.changed_since_approval && <Status value="stale" label="Figures changed since approval" />}
          </>
        }
        sub={<>{r.category ? `${r.category}. ` : ''}A batch makes {plain(r.expected_output)} {plural(r.output_unit, r.expected_output)}, of which {plain(r.expected_saleable_output)} can be sold{r.portion_size ? `. Portion: ${r.portion_size}` : ''}{r.batch_size ? `. Standard batch size: ${plain(r.batch_size)}` : ''}.</>}
        actions={
          <>
            <Button variant="secondary" onClick={() => setScaling(true)} disabled={r.lines.length === 0}>Scale batch</Button>
            {editable && <Button variant="secondary" onClick={() => setEditing(true)}>Edit recipe</Button>}
            {staff && <Button variant="secondary" busy={duplicate.isPending} onClick={() => duplicate.mutate()}>Duplicate</Button>}
            {staff && (
              <Button
                variant="ghost"
                busy={retire.isPending}
                onClick={async () => {
                  if (await confirmStep({ title: `Retire ${r.name}?`, body: 'It leaves the recipe list, new reports, analyses and counts. Approved versions and released reports keep it. It can be restored from the recipe list.', confirmLabel: 'Retire recipe', tone: 'danger' })) {
                    retire.mutate({ id: r.id, name: r.name });
                  }
                }}
              >
                Retire
              </Button>
            )}
            {staff && (
              <Button busy={approve.isPending} disabled={(r.status === 'approved' && !r.changed_since_approval) || r.stale || !!r.calc_errors} onClick={askApprove}>
                {r.status !== 'approved' ? 'Approve costing' : r.changed_since_approval ? 'Approve updated figures' : 'Costing approved'}
              </Button>
            )}
          </>
        }
        figures={
          p?.evaluated_price && !p.calc_errors && p.profit !== null
            ? [
                { label: `${PRICE_LABEL[p.evaluated_price_type]} per ${r.output_unit}`, value: naira(p.evaluated_price) },
                { label: 'Total cost', value: naira(p.total_cost) },
                p.profit.startsWith('-')
                  ? { label: 'Loss', value: naira(p.profit.slice(1)), tone: 'loss' as const }
                  : { label: 'Profit', value: naira(p.profit) },
                { label: 'Margin', value: pct(p.actual_margin_pct) },
              ]
            : undefined
        }
      />
      {r.description && <p style={{ maxWidth: '62ch' }}>{r.description}</p>}
      <ReadOnlyNotice scope={scope} />
      {staff && r.labourCheck && (
        <Modal
          open={labourConfirm}
          wide
          onClose={() => setLabourConfirm(false)}
          title="Is this labour also in overhead?"
          footer={
            <>
              <Button variant="secondary" onClick={() => setLabourConfirm(false)}>Cancel</Button>
              <Button busy={approve.isPending} disabled={labourNote.trim().length < 10} onClick={() => approve.mutate({ labourNote: labourNote.trim() })}>
                Confirm and approve
              </Button>
            </>
          }
        >
          <div className="stack">
            <p>
              The same wages must not be counted as a direct cost of this product and again as an overhead expense, or the price carries them twice.
              If they overlap, cancel and remove the labour from the recipe or from the overhead expenses.
            </p>
            <div className="row" style={{ alignItems: 'flex-start', gap: 'var(--space-6, 2rem)' }}>
              <div>
                <h4>Direct labour in this recipe</h4>
                <ul>{r.labourCheck.recipeLabour.map((l) => <li key={l.id}>{l.description}: {plain(l.qty)} × {naira(l.unitCost)}</li>)}</ul>
              </div>
              <div>
                <h4>Staff costs in overhead</h4>
                <ul>
                  {r.labourCheck.overheadLabour.map((e) => (
                    <li key={e.id}>{e.description}{e.category ? ` (${e.category})` : ''}, {e.period}{e.monthlyAmount ? `: ${naira(e.monthlyAmount)} a month` : ''}</li>
                  ))}
                </ul>
              </div>
            </div>
            <Field label="Why they are not the same cost" hint="For example: the batch cook is paid per batch and is not on the monthly payroll. Saved in the activity log.">
              <Textarea rows={3} value={labourNote} onChange={(e) => setLabourNote(e.target.value)} maxLength={1000} />
            </Field>
            {approve.error && !(approve.error instanceof ApiError && approve.error.code === 'LABOUR_DOUBLE_COUNT') && <ErrorBanner error={approve.error} />}
          </div>
        </Modal>
      )}
      {!labourConfirm && !(approve.error instanceof ApiError && approve.error.code === 'LABOUR_DOUBLE_COUNT') && <ErrorBanner error={approve.error} />}
      {staff && r.labourCheck?.status === 'warning' && (
        <Banner tone="warn">
          <strong>Labour may be counted twice.</strong> {r.labourCheck.message}{' '}
          <Button variant="secondary" size="small" onClick={() => { approve.reset(); setLabourConfirm(true); }}>Review labour</Button>
        </Banner>
      )}
      {staff && r.labourCheck?.status === 'confirmed' && r.labourCheck.confirmation && (
        <p className="small muted">
          Labour checked against overhead on {date(r.labourCheck.confirmation.at)}: {r.labourCheck.confirmation.note}
        </p>
      )}
      {r.changed_since_approval && (
        <Banner tone="warn">
          An ingredient price or the overhead rate changed after this costing was approved, so the figures below differ from version {r.version_no}.
          The approved version is kept under Approved versions. {staff ? 'Review the figures and approve them as the next version.' : 'Your consultant will review the new figures.'}
        </Banner>
      )}
      {r.overheadRate?.inputsChanged && (
        // M6: an expense or revenue month behind the approved rate changed after it was approved.
        <Banner tone="warn">
          An expense or a month’s revenue behind the approved overhead rate ({rateAsPct(r.overheadRate.rate)}) changed{r.overheadRate.inputsChangedAt ? ` on ${date(r.overheadRate.inputsChangedAt)}` : ''}, after the rate was approved.
          These prices still use the old rate. {staff ? 'Recalculate the rate on the Overhead tab and approve it again.' : 'Your consultant will update it.'}
        </Banner>
      )}
      <CalcErrors errors={r.calc_errors} />

      <PricingPanel scope={scope} recipe={r} pricing={p} cls={cls} onSaved={(rec) => { refresh(); mark(rec); }} />

      <Panel title="Direct cost">
        <div className="stack">
          <div className={cls(r.id)}>
            <Figures
              items={[
                { label: 'Ingredients per batch', value: naira(r.ingredient_cost) },
                { label: 'Packaging', value: naira(r.packaging_cost) },
                { label: 'Labour', value: naira(r.labour_cost) },
                { label: 'Other', value: naira(r.other_cost) },
                { label: 'Direct cost per batch', value: naira(r.batch_direct_cost) },
                { label: `Per saleable ${r.output_unit}`, value: naira(r.direct_cost_per_unit) },
                // M13: overhead and total cost for the whole batch (per unit × saleable output).
                ...(p?.overhead_per_batch ? [{ label: 'Overhead per batch', value: naira(p.overhead_per_batch) }] : []),
                ...(p?.total_cost_per_batch ? [{ label: 'Total cost per batch', value: naira(p.total_cost_per_batch) }] : []),
              ]}
            />
          </div>
          <div className="grid-2">
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Ingredient</th><th className="num">Quantity</th><th className="num">Line cost</th></tr></thead>
                <tbody>
                  {r.lines.length === 0 && <tr><td colSpan={3} className="muted">No ingredients</td></tr>}
                  {r.lines.map((l) => (
                    <tr key={l.id} className={cls(r.id)}>
                      <td>{l.ingredient_name}</td>
                      <td className="num">{plain(l.qty, 3)} {l.unit}</td>
                      <td className="num">{naira(l.line_cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Other cost</th><th className="num">Quantity</th><th className="num">Cost</th></tr></thead>
                <tbody>
                  {r.directCosts.length === 0 && <tr><td colSpan={3} className="muted">No packaging, labour or other costs</td></tr>}
                  {r.directCosts.map((d) => (
                    <tr key={d.id}>
                      <td>{d.description} <span className="muted small">{d.kind}{d.packaging_item_id ? ', from packaging list' : ''}</span></td>
                      <td className="num">{plain(d.qty, 3)}</td>
                      <td className="num">{naira(d.unit_cost)} each</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </Panel>

      {(r.preparation || r.notes) && (
        <Panel title="Preparation and notes">
          <div className="stack-sm">
            {r.preparation && <p style={{ whiteSpace: 'pre-wrap', maxWidth: '62ch' }}>{r.preparation}</p>}
            {r.notes && <p className="muted small" style={{ whiteSpace: 'pre-wrap', maxWidth: '62ch' }}>{r.notes}</p>}
          </div>
        </Panel>
      )}

      {staff && <CompetitorsPanel recipeId={r.id} />}

      {staff && (
        <Panel title="Approved versions" flush>
          {versions.data?.items.length ? (
            <table className="table">
              <thead><tr><th>Version</th><th>Approved</th><th className="num">Direct cost per unit</th><th className="num">Price</th><th>Engine</th></tr></thead>
              <tbody>
                {versions.data.items.map((v) => (
                  <tr key={v.id}>
                    <td>Version {v.version_no}</td>
                    <td>{dateTime(v.approved_at)}</td>
                    <td className="num">{naira(v.snapshot.direct_cost_per_unit)}</td>
                    <td className="num">{naira(v.snapshot.pricing?.evaluated_price)}</td>
                    <td className="small muted">{v.engine_version}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="panel-body muted">No approved versions yet. Approving a costing keeps a permanent copy of these figures.</div>
          )}
        </Panel>
      )}

      {editing && (
        <RecipeEditor
          scope={scope}
          recipe={r}
          onClose={() => setEditing(false)}
          onSaved={(res) => {
            toast('Recipe saved');
            setEditing(false);
            refresh();
            mark(res.recalculated);
          }}
        />
      )}
      {scaling && <ScaleModal recipe={r} canSave={staff} onSaved={(id) => { setScaling(false); navigate(appPath(scope, `recipes/${id}`)); }} onClose={() => setScaling(false)} />}
    </div>
  );
}

function PricingPanel({ scope, recipe, pricing, cls, onSaved }: {
  scope: Scope;
  recipe: RecipeFull;
  pricing: Pricing | null;
  cls: (...ids: (string | null | undefined)[]) => string | undefined;
  onSaved: (r: Recalculated) => void;
}) {
  const staff = scope.kind === 'staff';
  const editable = canEdit(scope, 'pricing');
  const toast = useToast();
  const p = pricing;
  // Spec 2.6.2: the default target margin is 20%.
  const [margin, setMargin] = useState(p ? trimZeros(shift(p.target_margin, 2)) : '20');
  const [customMargin, setCustomMargin] = useState(!MARGIN_PRESETS.includes(p ? trimZeros(shift(p.target_margin, 2)) : '20'));
  const [step, setStep] = useState(bare(p?.rounding_step));
  const [mode, setMode] = useState<Pricing['rounding_mode']>(p?.rounding_mode ?? 'up');
  const [current, setCurrent] = useState(bare(p?.current_price));
  const [proposed, setProposed] = useState(bare(p?.proposed_price));
  const [evaluated, setEvaluated] = useState<Pricing['evaluated_price_type']>(p?.evaluated_price_type ?? (staff ? 'rounded' : 'current'));

  // U6: unsaved price edits ask before the page is left.
  useUnsavedChanges(
    current !== bare(p?.current_price) || proposed !== bare(p?.proposed_price) ||
    (staff && (margin !== (p ? trimZeros(shift(p.target_margin, 2)) : '20') || step !== bare(p?.rounding_step) || mode !== (p?.rounding_mode ?? 'up') || evaluated !== (p?.evaluated_price_type ?? 'rounded'))),
  );
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { currentPrice: opt(current), proposedPrice: opt(proposed) };
      if (p) body.rowVersion = p.row_version;
      if (staff) Object.assign(body, { targetMargin: pctToRate(margin), roundingStep: opt(step), roundingMode: mode, evaluatedPriceType: evaluated });
      return api<{ pricing: Pricing; recalculated: Recalculated }>(`/v1/recipes/${recipe.id}/pricing`, { method: 'PUT', body });
    },
    onSuccess: (res) => {
      toast('Prices saved');
      onSaved(res.recalculated);
    },
  });

  const problem =
    staff && !(isPositive(margin) || /^0+(\.0+)?$/.test(margin.trim())) ? 'Enter a target margin'
    : staff && Number(margin) >= 100 ? 'Target margin must be below 100%'
    // Spec 2.6.3: overhead rate plus target margin must stay below 100%.
    : staff && p?.overhead_rate && Number(margin) + Number(shift(p.overhead_rate, 2)) >= 100 ? `Overhead (${rateAsPct(p.overhead_rate)}) plus this margin reaches 100% or more, so no price can cover both. Lower the margin.`
    : staff && step && !isPositive(step) ? 'Rounding step must be above 0'
    : current && !isPositive(current) ? 'Current price must be above 0'
    : proposed && !isPositive(proposed) ? 'Proposed price must be above 0'
    : null;

  const priceLabel = PRICE_LABEL;

  return (
    <Panel
      title="Pricing"
      actions={p && (
        <>
          <Status
            value={p.calc_errors ? 'stale' : p.profitability_status}
            label={p.calc_errors ? 'Not calculated' : p.profitability_status ? `${humanize(p.profitability_status)} at the ${priceLabel[p.evaluated_price_type]!.toLowerCase()}` : undefined}
          />
          {!p.calc_errors && p.margin_status && p.profitability_status === 'profit' && <Status value={p.margin_status} label={MARGIN_STATUS[p.margin_status]} />}
        </>
      )}
    >
      <div className="stack">
        {!p && <Banner tone="info">{staff ? 'Set a target margin and save to calculate a suggested price.' : 'Your consultant has not priced this recipe yet. You can record your current selling price below.'}</Banner>}
        <CalcErrors errors={p?.calc_errors} />
        {p?.evaluated_price && !p.calc_errors && (
          <div className={cls(p.id)}>
            <PriceBar
              price={p.evaluated_price}
              direct={recipe.direct_cost_per_unit}
              overhead={p.overhead_amount}
              profit={p.profit}
              hideTotal
              statement={{
                unit: recipe.output_unit,
                heading: `At the ${priceLabel[p.evaluated_price_type]!.toLowerCase()}`,
                overheadRate: p.overhead_rate ? rateAsPct(p.overhead_rate) : null,
                share: { direct: pct(p.direct_cost_pct), overhead: pct(p.overhead_pct), margin: pct(p.actual_margin_pct) },
                // Overhead is a share of the price, so today's price gets its own column, not a tick on the bar.
                compare: p.evaluated_price_type !== 'current' && p.current_price && p.current_overhead_amount && p.current_profit
                  ? { heading: 'At today’s price', price: p.current_price, overhead: p.current_overhead_amount, profit: p.current_profit }
                  : null,
              }}
            />
          </div>
        )}
        {p?.profitability_status === 'loss' && (
          <Banner tone="error">At this price each {recipe.output_unit} loses {naira(p.profit?.replace('-', ''))}. Raise the price or reduce the direct cost.</Banner>
        )}
        {p?.profitability_status === 'break_even' && <Banner tone="warn">This price only covers cost. There is no profit.</Banner>}
        {p && (
          <div className={cls(p.id)}>
            <Figures
              items={[
                // Every price except the one already headlined above, and only those that exist.
                ...([
                  ['suggested', 'Suggested price', p.suggested_price],
                  ['rounded', 'Rounded price', p.rounded_price],
                  ['proposed', 'Proposed price', p.proposed_price],
                ] as const)
                  .filter(([k, , v]) => k !== p.evaluated_price_type && v)
                  .map(([, label, v]) => ({ label, value: naira(v) })),
                { label: 'Target margin', value: rateAsPct(p.target_margin) },
                { label: 'Actual margin', value: pct(p.actual_margin_pct) },
              ]}
            />
            {/* Spec 2.8.6: each cost as a share of the evaluated price. */}
            <Figures
              items={[
                { label: 'Food cost', value: pct(p.food_cost_pct) },
                { label: 'Packaging cost', value: pct(p.packaging_cost_pct) },
                { label: 'Direct cost', value: pct(p.direct_cost_pct) },
                { label: 'Overhead', value: pct(p.overhead_pct) },
                { label: 'Total cost', value: pct(p.total_cost_pct) },
              ]}
            />
          </div>
        )}
        {p?.price_assessments && !p.calc_errors && <PriceComparison a={p.price_assessments} evaluated={p.evaluated_price_type} />}
        {p && <p className="small muted" style={{ maxWidth: '75ch' }}>Overhead is a share of the selling price ({rateAsPct(p.overhead_rate)} of it). It is shown as part of the price, not added on top. The percentages are each cost ÷ the {priceLabel[p.evaluated_price_type]!.toLowerCase()}; food cost % is for reference only, not a pricing target. Margin is profit as a share of the price, which is not the same as markup on cost.</p>}

        {editable && (
          <div className="stack-sm">
            <ErrorBanner error={save.error} />
            <div className="grid-form">
              {staff && (
                <>
                  <Field label="Target margin" hint="Profit as a share of the price">
                    <Select value={customMargin ? 'custom' : margin} onChange={(e) => { if (e.target.value === 'custom') setCustomMargin(true); else { setCustomMargin(false); setMargin(e.target.value); } }}>
                      {MARGIN_PRESETS.map((m) => <option key={m} value={m}>{m}%</option>)}
                      <option value="custom">Custom…</option>
                    </Select>
                  </Field>
                  {customMargin && <Field label="Custom margin (%)"><NumberInput value={margin} onChange={setMargin} autoFocus /></Field>}
                  <Field label={`Round to the nearest (${currency().symbol.trim()})`} hint="Leave blank to keep full precision"><NumberInput value={step} onChange={setStep} /></Field>
                  <Field label="Rounding">
                    <Select value={mode} onChange={(e) => setMode(e.target.value as Pricing['rounding_mode'])}>
                      <option value="up">Round up</option>
                      <option value="nearest">Round to nearest</option>
                      <option value="down">Round down</option>
                    </Select>
                  </Field>
                </>
              )}
              <Field label={`Current selling price (${currency().symbol.trim()})`}><NumberInput value={current} onChange={setCurrent} /></Field>
              <Field label={`Proposed price (${currency().symbol.trim()})`}><NumberInput value={proposed} onChange={setProposed} /></Field>
              {staff && (
                <Field label="Assess profit at" hint="The price the verdict uses">
                  <Select value={evaluated} onChange={(e) => setEvaluated(e.target.value as Pricing['evaluated_price_type'])}>
                    <option value="rounded">Rounded price</option>
                    <option value="suggested">Suggested price</option>
                    <option value="current">Current price</option>
                    <option value="proposed">Proposed price</option>
                  </Select>
                </Field>
              )}
              <div style={{ alignSelf: 'start', paddingTop: 22 }}>
                <Button busy={save.isPending} disabled={!!problem} onClick={() => save.mutate()}>Save prices</Button>
              </div>
            </div>
            {problem && <Banner tone="warn">{problem}</Banner>}
          </div>
        )}
      </div>
    </Panel>
  );
}

/** M5: every price this recipe has, each with its full breakdown, side by side. */
function PriceComparison({ a, evaluated }: { a: NonNullable<Pricing['price_assessments']>; evaluated: Pricing['evaluated_price_type'] }) {
  const cols = (['suggested', 'rounded', 'current', 'proposed'] as const).filter((k) => a[k]).map((k) => [k, a[k]!] as const);
  if (cols.length < 2) return null;
  const rows: [string, (x: Assessment) => React.ReactNode][] = [
    ['Price', (x) => <strong>{naira(x.price)}</strong>],
    ['Overhead', (x) => naira(x.overhead)],
    ['Total cost', (x) => naira(x.totalCost)],
    ['Profit', (x) => (x.profit.startsWith('-') ? <span style={{ color: 'var(--loss)' }}>−{naira(x.profit.slice(1))}</span> : naira(x.profit))],
    ['Margin', (x) => pct(x.marginPct)],
    ['Food cost', (x) => pct(x.foodCostPct)],
    ['Packaging cost', (x) => pct(x.packagingCostPct)],
    ['Direct cost', (x) => pct(x.directCostPct)],
    ['Overhead share', (x) => pct(x.overheadPct)],
    ['Total cost share', (x) => pct(x.totalCostPct)],
    ['Result', (x) => <Status value={x.status} />],
  ];
  return (
    <div className="table-wrap">
      <table className="table">
        <caption className="small muted" style={{ textAlign: 'left', captionSide: 'top', paddingBottom: 4 }}>Each price side by side. The assessed price is marked; the others are for comparison only.</caption>
        <thead>
          <tr><th />{cols.map(([k]) => <th key={k} className="num">{PRICE_LABEL[k]}{k === evaluated && <> <Status value="active" label="Assessed" /></>}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map(([label, f]) => (
            <tr key={label}><th scope="row" style={{ fontWeight: 500 }}>{label}</th>{cols.map(([k, x]) => <td key={k} className="num">{f(x)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Competitor = {
  id: string; product: string; competitor: string; price: string; portion_size: string | null; comparable: boolean;
  source: string | null; observed_on: string | null; include_in_average: boolean; exclusion_reason: string | null;
  location: string | null; notes: string | null; row_version: number;
};
type Comparison = { kind: 'current' | 'suggested' | 'proposed'; price: string | null; difference: string | null; differencePct: string | null; position: 'below' | 'at' | 'above' | null };
const blankCompetitor = { product: '', competitor: '', price: '', portionSize: '', location: '', source: '', observedOn: '', notes: '', comparable: true, include: true, reason: '' };
const OUR_PRICE = { current: 'Current price', suggested: 'Suggested price', proposed: 'Proposed price' } as const;

function CompetitorsPanel({ recipeId }: { recipeId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['competitors', recipeId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<{ items: Competitor[]; stats: { count: number; average: string | null; low: string | null; high: string | null } | null; comparison: Comparison[] }>(`/v1/recipes/${recipeId}/competitors`),
  });
  // null: closed. 'new': adding. Otherwise the record being edited.
  const [editing, setEditing] = useState<Competitor | 'new' | null>(null);
  const [f, setF] = useState(blankCompetitor);
  const open = (c: Competitor | 'new') => {
    setEditing(c);
    setF(c === 'new' ? blankCompetitor : {
      product: c.product, competitor: c.competitor, price: bare(c.price), portionSize: c.portion_size ?? '', location: c.location ?? '',
      source: c.source ?? '', observedOn: c.observed_on ?? '', notes: c.notes ?? '', comparable: c.comparable,
      include: c.include_in_average, reason: c.exclusion_reason ?? '',
    });
  };
  /** Excluding needs a reason, so it opens the form with the choice made instead of asking in a browser prompt. */
  const exclude = (c: Competitor) => {
    open(c);
    setF((prev) => ({ ...prev, include: false }));
  };

  const save = useMutation({
    mutationFn: () => {
      const body = {
        product: f.product.trim(), competitor: f.competitor.trim(), price: f.price, portionSize: opt(f.portionSize), location: opt(f.location),
        source: opt(f.source), observedOn: opt(f.observedOn), notes: opt(f.notes), comparable: f.comparable,
        includeInAverage: f.include, exclusionReason: f.include ? null : f.reason.trim(),
      };
      return editing && editing !== 'new'
        ? api(`/v1/competitors/${editing.id}`, { method: 'PATCH', body: { ...body, rowVersion: editing.row_version } })
        : api(`/v1/recipes/${recipeId}/competitors`, { body });
    },
    onSuccess: () => {
      toast(editing === 'new' ? 'Competitor price added' : 'Competitor price saved');
      qc.invalidateQueries({ queryKey: key });
      setEditing(null);
    },
  });
  const toggle = useMutation({
    // Only ever puts a price back into the average; excluding goes through the form, for the reason.
    mutationFn: (c: Competitor) => api(`/v1/competitors/${c.id}`, { method: 'PATCH', body: { rowVersion: c.row_version, includeInAverage: true, exclusionReason: null } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
    onError: () => qc.invalidateQueries({ queryKey: key }),
  });

  const s = q.data?.stats;
  const rows = (q.data?.comparison ?? []).filter((c) => c.price);
  return (
    <Panel title="Competitor prices" actions={<Button variant="secondary" onClick={() => open('new')}>Add competitor price</Button>} flush>
      <ErrorBanner error={q.error ?? toggle.error} />
      <div className="panel-body stack-sm">
        {s && s.count > 0 ? (
          <>
            <Figures
              items={[
                { label: 'Average comparable price', value: naira(s.average) },
                { label: 'Lowest', value: naira(s.low) },
                { label: 'Highest', value: naira(s.high) },
                { label: 'Prices in the average', value: String(s.count) },
              ]}
            />
            {rows.length > 0 && (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Our price</th><th className="num">Price</th><th className="num">Against the average</th><th>Position</th></tr></thead>
                  <tbody>
                    {rows.map((c) => (
                      <tr key={c.kind}>
                        <td>{OUR_PRICE[c.kind]}</td>
                        <td className="num">{naira(c.price)}</td>
                        <td className="num">{c.difference === null ? '—' : `${c.difference.startsWith('-') ? '' : '+'}${naira(c.difference)} (${c.differencePct!.startsWith('-') ? '' : '+'}${pct(c.differencePct)})`}</td>
                        <td>{c.position === null ? '—' : c.position === 'at' ? 'At the competitor average' : `${c.position === 'below' ? 'Below' : 'Above'} the competitor average`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="muted small">Competitor prices are a reference for your judgement. They never change the suggested price.</p>
          </>
        ) : (
          <p className="muted small">No comparable prices included yet, so there is no average.</p>
        )}
      </div>
      {q.data && q.data.items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Competitor</th><th>Product</th><th className="num">Price</th><th>Portion</th><th>Seen</th><th>In average</th><th /></tr></thead>
            <tbody>
              {q.data.items.map((c) => (
                <tr key={c.id}>
                  <td>{c.competitor}{(c.location || c.source) && <div className="small muted">{[c.location, c.source].filter(Boolean).join(' · ')}</div>}</td>
                  <td>{c.product}{!c.comparable && <div className="small muted">Not comparable</div>}{c.notes && <div className="small muted">{c.notes}</div>}</td>
                  <td className="num">{naira(c.price)}</td>
                  <td className="small">{c.portion_size ?? '—'}</td>
                  <td className="small">{date(c.observed_on)}</td>
                  <td>
                    {/* Audit: a price marked not comparable is left out of the average, so it must not read as Included. */}
                    <label className="check small">
                      <input
                        type="checkbox"
                        checked={c.include_in_average && c.comparable}
                        disabled={!c.comparable}
                        onChange={() => (c.include_in_average ? exclude(c) : toggle.mutate(c))}
                      />
                      {!c.include_in_average ? `Excluded: ${c.exclusion_reason ?? 'no reason given'}` : !c.comparable ? 'Excluded: not comparable' : 'Included'}
                    </label>
                  </td>
                  <td className="num"><Button variant="ghost" size="small" onClick={() => open(c)}>Edit</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Add competitor price' : 'Edit competitor price'}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
            <Button busy={save.isPending} disabled={!f.product.trim() || !f.competitor.trim() || !isPositive(f.price) || (!f.include && !f.reason.trim())} onClick={() => save.mutate()}>{editing === 'new' ? 'Add price' : 'Save price'}</Button>
          </>
        }
      >
        <div className="stack">
          <ErrorBanner error={save.error} />
          <div className="grid-form">
            <Field label="Competitor"><Input value={f.competitor} onChange={(e) => setF({ ...f, competitor: e.target.value })} /></Field>
            <Field label="Their product"><Input value={f.product} onChange={(e) => setF({ ...f, product: e.target.value })} /></Field>
            <Field label={`Price (${sym()})`}><NumberInput value={f.price} onChange={(v) => setF({ ...f, price: v })} /></Field>
            <Field label="Portion size"><Input value={f.portionSize} onChange={(e) => setF({ ...f, portionSize: e.target.value })} /></Field>
            <Field label="Location"><Input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Area or branch" /></Field>
            <Field label="Source"><Input value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} placeholder="Menu, delivery app, visit" /></Field>
            <Field label="Date seen"><Input type="date" value={f.observedOn} onChange={(e) => setF({ ...f, observedOn: e.target.value })} /></Field>
          </div>
          <Field label="Notes"><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
          <label className="check">
            <input type="checkbox" checked={f.comparable} onChange={(e) => setF({ ...f, comparable: e.target.checked })} />
            Comparable product and portion
          </label>
          <label className="check">
            <input type="checkbox" checked={f.include} onChange={(e) => setF({ ...f, include: e.target.checked })} />
            Include in the competitor average
          </label>
          {!f.comparable && f.include && <p className="small muted">A price that is not comparable is left out of the average whatever this says.</p>}
          {!f.include && (
            <Field label="Why is it excluded?" hint="Shown next to the price and in reports">
              <Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="For example: promotional price, different portion" />
            </Field>
          )}
        </div>
      </Modal>
    </Panel>
  );
}

type ScaleResult = {
  factor: string; newOutput: string; saleableOutput: string; outputUnit: string | null;
  lines: { ingredient: string; unit: string; qty: string; lineCost: string | null }[];
  directCosts: { kind: string; description: string; qty: string }[];
  ingredientCost: string | null; packagingCost: string | null; labourCost: string | null; otherCost: string | null;
  batchDirectCost: string | null; directCostPerUnit: string | null; incomplete: string | null;
};

/** Spec 2.2.6: quantities and the batch total at a new size; staff can keep it as a new recipe. */
function ScaleModal({ recipe, canSave, onSaved, onClose }: { recipe: RecipeFull; canSave: boolean; onSaved: (id: string) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [out, setOut] = useState('');
  const [name, setName] = useState('');
  const run = useMutation({
    mutationFn: (size: string) => api<ScaleResult>(`/v1/recipes/${recipe.id}/scale`, { body: { newOutput: size } }),
  });
  const save = useMutation({
    mutationFn: () => api<{ recipe: RecipeFull }>(`/v1/recipes/${recipe.id}/scale/save`, { body: { newOutput: run.data!.newOutput, ...(name.trim() ? { name: name.trim() } : {}) } }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['recipes'] });
      toast(`Saved as ${res.recipe.name}`);
      onSaved(res.recipe.id);
    },
  });
  const d = run.data;
  const shown = d && d.newOutput === out;
  return (
    <Modal
      open wide onClose={onClose} title={`Scale ${recipe.name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          {canSave && shown && <Button busy={save.isPending} onClick={() => save.mutate()}>Save as new recipe</Button>}
        </>
      }
    >
      <div className="stack">
        <p>The batch currently makes {plain(recipe.expected_output)} {recipe.output_unit}. Enter a new batch size to see the quantities and what the batch costs. The saved recipe does not change{canSave ? '; you can keep the new size as a separate recipe' : ''}.</p>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label={`New batch size (${recipe.output_unit})`}><NumberInput value={out} onChange={setOut} /></Field>
          <Button busy={run.isPending} disabled={!isPositive(out)} onClick={() => run.mutate(out)}>Show quantities</Button>
        </div>
        <ErrorBanner error={run.error} />
        {d && (
          <>
            {!shown && <Banner tone="info">The batch size has changed. Select Show quantities to update the figures.</Banner>}
            <table className="table">
              <thead><tr><th>Ingredient</th><th className="num">Quantity</th><th className="num">Cost</th></tr></thead>
              <tbody>
                {d.lines.map((l, i) => (
                  <tr key={i}><td>{l.ingredient}</td><td className="num">{plain(l.qty, 3)} {l.unit}</td><td className="num">{naira(l.lineCost)}</td></tr>
                ))}
                {d.directCosts.map((c, i) => (
                  <tr key={`d${i}`}><td>{c.description} <span className="muted small">({humanize(c.kind)})</span></td><td className="num">{plain(c.qty, 3)}</td><td className="num muted">—</td></tr>
                ))}
              </tbody>
            </table>
            {d.incomplete ? (
              <Banner tone="warn">{d.incomplete}</Banner>
            ) : (
              <Figures
                items={[
                  { label: 'Ingredients', value: naira(d.ingredientCost) },
                  ...(d.packagingCost && Number(d.packagingCost) ? [{ label: 'Packaging', value: naira(d.packagingCost) }] : []),
                  ...(d.labourCost && Number(d.labourCost) ? [{ label: 'Labour', value: naira(d.labourCost) }] : []),
                  ...(d.otherCost && Number(d.otherCost) ? [{ label: 'Other direct costs', value: naira(d.otherCost) }] : []),
                  { label: 'Batch total', value: <strong>{naira(d.batchDirectCost)}</strong> },
                  { label: `Makes (saleable)`, value: `${plain(d.saleableOutput, 3)} ${d.outputUnit ?? ''}` },
                  { label: 'Cost per saleable unit', value: naira(d.directCostPerUnit) },
                ]}
              />
            )}
            {canSave && shown && (
              <Field label="Name for the new recipe" hint="Leave empty to use the batch size in the name">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={`${recipe.name} (batch of ${plain(out)} ${recipe.output_unit ?? ''})`} />
              </Field>
            )}
            <ErrorBanner error={save.error} />
          </>
        )}
      </div>
    </Modal>
  );
}
