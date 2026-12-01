import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { appPath, canEdit, type Scope } from '../../lib/scope';
import { date, dateTime, naira, pct, pctToRate, plain, rateAsPct, shift , minus , humanize } from '../../lib/format';
import { Banner, Button, CalcErrors, Empty, ErrorBanner, Field, Figures, Input, Loading, Modal, NumberInput, Panel, Select, Status, useToast } from '../../components/ui';
import { MiniBar, PriceBar } from '../../components/PriceBar';
import { ReadOnlyNotice, opt, trimZeros, useRecalc, type Pricing, type Recalculated, type RecipeFull } from './shared';
import { RecipeEditor } from './RecipeEditor';

const bare = (v: string | null | undefined) => (v === null || v === undefined ? '' : plain(v, 4).replace(/,/g, ''));

const plural = (unit: string, qty: string) => (qty.replace(/.0+$/, '') === '1' || unit.endsWith('s') ? unit : `${unit}s`);

const deltaText = (d: string | null) => (d === null ? '' : d.startsWith('-') ? `${naira(d.slice(1))} below` : /^0(.0+)?$/.test(d) ? 'same as' : `${naira(d)} above`);

export function RecipeDetailView({ scope, recipeId }: { scope: Scope; recipeId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { mark, cls } = useRecalc();
  const [editing, setEditing] = useState(false);
  const [scaling, setScaling] = useState(false);
  const staff = scope.kind === 'staff';
  const editable = canEdit(scope);

  const key = ['recipe', recipeId];
  const recipe = useQuery({ queryKey: key, queryFn: () => api<RecipeFull>(`/v1/recipes/${recipeId}`) });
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
    mutationFn: () => api(`/v1/recipes/${recipeId}/approve`, { method: 'POST' }),
    onSuccess: () => {
      toast('Costing approved and saved as a version');
      refresh();
    },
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

  return (
    <div className="stack">
      <div className="row-between">
        <div className="stack-sm">
          <Link to={appPath(scope, 'recipes')} className="small">{scope.kind === 'client' ? 'Back to dishes' : 'Back to recipes'}</Link>
          <div className="row">
            <h2>{r.name}</h2>
            <Status value={r.status} label={`${r.status === 'approved' ? 'Approved' : 'Draft'}, version ${r.version_no}`} />
            {r.stale && <Status value="stale" label="Not up to date" />}
          </div>
          <p className="muted small">
            {r.category ? `${r.category}. ` : ''}A batch makes {plain(r.expected_output)} {plural(r.output_unit, r.expected_output)}, of which {plain(r.expected_saleable_output)} can be sold{r.portion_size ? `. Portion: ${r.portion_size}` : ''}.
          </p>
        </div>
        <div className="row">
          <Button variant="secondary" onClick={() => setScaling(true)} disabled={r.lines.length === 0}>Scale batch</Button>
          {editable && <Button variant="secondary" onClick={() => setEditing(true)}>Edit recipe</Button>}
          {staff && (
            <Button busy={approve.isPending} disabled={r.status === 'approved' || r.stale || !!r.calc_errors} onClick={() => approve.mutate()}>
              {r.status === 'approved' ? 'Costing approved' : 'Approve costing'}
            </Button>
          )}
        </div>
      </div>
      <ReadOnlyNotice scope={scope} />
      <ErrorBanner error={approve.error} />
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
                { label: 'Batch total', value: naira(r.batch_direct_cost) },
                { label: `Per saleable ${r.output_unit}`, value: naira(r.direct_cost_per_unit) },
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
                      <td>{d.description} <span className="muted small">{d.kind}</span></td>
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

      {staff && <CompetitorsPanel recipeId={r.id} price={p?.evaluated_price ?? null} />}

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
      {scaling && <ScaleModal recipe={r} onClose={() => setScaling(false)} />}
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
  const editable = canEdit(scope);
  const toast = useToast();
  const p = pricing;
  const [margin, setMargin] = useState(p ? trimZeros(shift(p.target_margin, 2)) : '20');
  const [step, setStep] = useState(bare(p?.rounding_step));
  const [mode, setMode] = useState<Pricing['rounding_mode']>(p?.rounding_mode ?? 'up');
  const [current, setCurrent] = useState(bare(p?.current_price));
  const [proposed, setProposed] = useState(bare(p?.proposed_price));
  const [evaluated, setEvaluated] = useState<Pricing['evaluated_price_type']>(p?.evaluated_price_type ?? (staff ? 'rounded' : 'current'));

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

  const priceLabel: Record<string, string> = { current: 'Current price', proposed: 'Proposed price', suggested: 'Suggested price', rounded: 'Rounded price' };

  return (
    <Panel
      title="Pricing"
      actions={p && (
        <Status
          value={p.calc_errors ? 'stale' : p.profitability_status}
          label={p.calc_errors ? 'Not calculated' : p.profitability_status ? `${humanize(p.profitability_status)} at the ${priceLabel[p.evaluated_price_type]!.toLowerCase()}` : undefined}
        />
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
              margin={p.actual_margin_pct}
              label={`${priceLabel[p.evaluated_price_type]} per ${recipe.output_unit}`}
            />
          </div>
        )}
        {p?.profitability_status === 'loss' && (
          <Banner tone="error">At this price each {recipe.output_unit} loses {naira(p.profit?.replace('-', ''))}. Raise the price or reduce the direct cost.</Banner>
        )}
        {p?.profitability_status === 'break_even' && <Banner tone="warn">This price only covers cost. There is no profit.</Banner>}
        {p && p.evaluated_price_type !== 'current' && p.current_price && p.current_profit && (
          <Banner tone={p.current_profit.startsWith('-') ? 'error' : 'ok'}>
            At today’s price of {naira(p.current_price)}, each {recipe.output_unit}{' '}
            {p.current_profit.startsWith('-') ? `loses ${naira(p.current_profit.slice(1))}` : `earns ${naira(p.current_profit)}`}
            {p.current_margin_pct ? ` (${pct(p.current_margin_pct)} margin)` : ''}. Overhead is a share of price, so it is smaller at the lower price.
            {/* Built at today's price: overhead moves with the price, so it needs its own bar, not a tick on the bar above. */}
            <span style={{ display: 'block', marginTop: 10 }}><MiniBar wide price={p.current_price} direct={recipe.direct_cost_per_unit} overhead={p.current_overhead_amount ?? null} profit={p.current_profit} /></span>
          </Banner>
        )}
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
                ...(p.current_price && p.evaluated_price_type !== 'current'
                  ? [{ label: 'Today’s price', value: <><>{naira(p.current_price)}<span className="small muted" style={{ display: 'block', fontWeight: 500, letterSpacing: 0 }}>{deltaText(minus(p.current_price, p.evaluated_price))} the assessed price</span></></> }]
                  : []),
                { label: `Total cost at ${naira(p.evaluated_price, 0)}`, value: naira(p.total_cost) },
                ...(p.current_total_cost && p.evaluated_price_type !== 'current' ? [{ label: `Total cost at ${naira(p.current_price, 0)}`, value: naira(p.current_total_cost) }] : []),
                { label: 'Overhead rate', value: rateAsPct(p.overhead_rate) },
                { label: 'Food cost', value: pct(p.food_cost_pct) },
              ]}
            />
          </div>
        )}
        {p && <p className="small muted">Overhead is a share of the selling price ({rateAsPct(p.overhead_rate)} of it). It is shown as part of the price, not added on top. Food cost % is ingredient cost ÷ price, for reference only.</p>}

        {editable && (
          <div className="stack-sm">
            <ErrorBanner error={save.error} />
            <div className="grid-form">
              {staff && (
                <>
                  <Field label="Target margin (%)" hint="Profit as a share of the price"><NumberInput value={margin} onChange={setMargin} /></Field>
                  <Field label="Round to the nearest (₦)" hint="Leave blank for kobo precision"><NumberInput value={step} onChange={setStep} /></Field>
                  <Field label="Rounding">
                    <Select value={mode} onChange={(e) => setMode(e.target.value as Pricing['rounding_mode'])}>
                      <option value="up">Round up</option>
                      <option value="nearest">Round to nearest</option>
                      <option value="down">Round down</option>
                    </Select>
                  </Field>
                </>
              )}
              <Field label="Current selling price (₦)"><NumberInput value={current} onChange={setCurrent} /></Field>
              <Field label="Proposed price (₦)"><NumberInput value={proposed} onChange={setProposed} /></Field>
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
                <Button busy={save.isPending} onClick={() => save.mutate()}>Save prices</Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}

type Competitor = {
  id: string; product: string; competitor: string; price: string; portion_size: string | null; comparable: boolean;
  source: string | null; observed_on: string | null; include_in_average: boolean; exclusion_reason: string | null; row_version: number;
};

function CompetitorsPanel({ recipeId, price }: { recipeId: string; price: string | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['competitors', recipeId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<{ items: Competitor[]; stats: { count: number; average: string | null; low: string | null; high: string | null } | null }>(`/v1/recipes/${recipeId}/competitors`),
  });
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ product: '', competitor: '', price: '', portionSize: '', source: '', observedOn: '', comparable: true });

  const add = useMutation({
    mutationFn: () => api(`/v1/recipes/${recipeId}/competitors`, {
      body: { product: f.product, competitor: f.competitor, price: f.price, portionSize: opt(f.portionSize), source: opt(f.source), observedOn: opt(f.observedOn), comparable: f.comparable, includeInAverage: true },
    }),
    onSuccess: () => {
      toast('Competitor price added');
      qc.invalidateQueries({ queryKey: key });
      setAdding(false);
      setF({ product: '', competitor: '', price: '', portionSize: '', source: '', observedOn: '', comparable: true });
    },
  });
  const toggle = useMutation({
    mutationFn: (c: Competitor) => {
      const include = !c.include_in_average;
      const reason = include ? null : window.prompt('Why exclude this price from the average?');
      if (!include && !reason) return Promise.resolve(null);
      return api(`/v1/competitors/${c.id}`, { method: 'PATCH', body: { rowVersion: c.row_version, includeInAverage: include, exclusionReason: reason } });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  const s = q.data?.stats;
  return (
    <Panel title="Competitor prices" actions={<Button variant="secondary" onClick={() => setAdding(true)}>Add competitor price</Button>} flush>
      <ErrorBanner error={q.error ?? toggle.error} />
      <div className="panel-body stack-sm">
        {s && s.count > 0 ? (
          <Figures
            items={[
              { label: 'Average of included', value: naira(s.average) },
              { label: 'Lowest', value: naira(s.low) },
              { label: 'Highest', value: naira(s.high) },
              { label: 'Our price', value: naira(price) },
            ]}
          />
        ) : (
          <p className="muted small">No comparable prices included yet, so there is no average.</p>
        )}
      </div>
      {q.data && q.data.items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Competitor</th><th>Product</th><th className="num">Price</th><th>Portion</th><th>Seen</th><th>In average</th></tr></thead>
            <tbody>
              {q.data.items.map((c) => (
                <tr key={c.id}>
                  <td>{c.competitor}{c.source && <div className="small muted">{c.source}</div>}</td>
                  <td>{c.product}{!c.comparable && <div className="small muted">Not comparable</div>}</td>
                  <td className="num">{naira(c.price)}</td>
                  <td className="small">{c.portion_size ?? '—'}</td>
                  <td className="small">{date(c.observed_on)}</td>
                  <td>
                    <label className="check small">
                      <input type="checkbox" checked={c.include_in_average} onChange={() => toggle.mutate(c)} />
                      {c.include_in_average ? 'Included' : `Excluded: ${c.exclusion_reason}`}
                    </label>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title="Add competitor price"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button>
            <Button busy={add.isPending} disabled={!f.product || !f.competitor || !f.price} onClick={() => add.mutate()}>Add price</Button>
          </>
        }
      >
        <div className="stack">
          <ErrorBanner error={add.error} />
          <div className="grid-form">
            <Field label="Competitor"><Input value={f.competitor} onChange={(e) => setF({ ...f, competitor: e.target.value })} /></Field>
            <Field label="Their product"><Input value={f.product} onChange={(e) => setF({ ...f, product: e.target.value })} /></Field>
            <Field label="Price (₦)"><NumberInput value={f.price} onChange={(v) => setF({ ...f, price: v })} /></Field>
            <Field label="Portion size"><Input value={f.portionSize} onChange={(e) => setF({ ...f, portionSize: e.target.value })} /></Field>
            <Field label="Where seen"><Input value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} placeholder="Menu, delivery app, visit" /></Field>
            <Field label="Date seen"><Input type="date" value={f.observedOn} onChange={(e) => setF({ ...f, observedOn: e.target.value })} /></Field>
          </div>
          <label className="check">
            <input type="checkbox" checked={f.comparable} onChange={(e) => setF({ ...f, comparable: e.target.checked })} />
            Comparable product and portion
          </label>
        </div>
      </Modal>
    </Panel>
  );
}

function ScaleModal({ recipe, onClose }: { recipe: RecipeFull; onClose: () => void }) {
  const [out, setOut] = useState('');
  const run = useMutation({
    mutationFn: () =>
      api<{ factor: string; lines: { ingredient: string; unit: string; qty: string; lineCost: string | null }[] }>(`/v1/recipes/${recipe.id}/scale`, { body: { newOutput: out } }),
  });
  return (
    <Modal open wide onClose={onClose} title={`Scale ${recipe.name}`} footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      <div className="stack">
        <p>The batch currently makes {plain(recipe.expected_output)} {recipe.output_unit}. Enter a new batch size to see the quantities. The saved recipe does not change.</p>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label={`New batch size (${recipe.output_unit})`}><NumberInput value={out} onChange={setOut} /></Field>
          <Button busy={run.isPending} disabled={!out} onClick={() => run.mutate()}>Show quantities</Button>
        </div>
        <ErrorBanner error={run.error} />
        {run.data && (
          <table className="table">
            <thead><tr><th>Ingredient</th><th className="num">Quantity</th><th className="num">Cost</th></tr></thead>
            <tbody>
              {run.data.lines.map((l, i) => (
                <tr key={i}><td>{l.ingredient}</td><td className="num">{plain(l.qty, 3)} {l.unit}</td><td className="num">{naira(l.lineCost)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}
