import { Fragment, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { api } from '../../lib/api';
import { appPath, basePath, canEdit, type Scope } from '../../lib/scope';
import { counted, date, naira, pct, plain, rateAsPct } from '../../lib/format';
import { BandFigures, Banner, Button, Empty, ErrorBanner, Input, Loading, Panel, Select, Status } from '../../components/ui';
import { MiniBar } from '../../components/PriceBar';
import { FromOnboarding, inCategory, onboardingPath, OnboardingSource, ReadOnlyNotice, RECIPE_CATEGORIES, RecordDetails, unitName, useRetire, type Pricing, type RateInUse, type Recipe, type RecipeFull } from './shared';
import { PackagingPanel } from './PackagingPanel';

type Row = Recipe & { pricing: Pricing | null; business_name: string; ingredient_count: number };

/** Where the costing of a recipe stands, in the words a consultant would use to decide what to open next. */
function costingState(r: Row): { value: string; label: string } {
  if (r.ingredient_count === 0) return { value: 'none', label: 'No ingredients' };
  if (r.calc_errors || r.stale) return { value: 'stale', label: 'Needs attention' };
  if (r.status !== 'approved') return { value: 'info', label: 'Costed, draft' };
  return r.changed_since_approval ? { value: 'stale', label: 'Costs changed since approval' } : { value: 'approved', label: `Approved, version ${r.version_no}` };
}

export function RecipesView({ scope }: { scope: Scope }) {
  const base = basePath(scope);
  const nav = useNavigate();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [view, setView] = useState<'costing' | 'prices'>('costing');

  // The list endpoint joins each recipe's pricing row, so one request covers the whole table.
  const recipes = useQuery({ queryKey: ['recipes', base], queryFn: () => api<{ items: Row[]; overheadRate: RateInUse }>(`${base}/recipes`) });
  const staff = scope.kind === 'staff';
  const [showRetired, setShowRetired] = useState(false);
  const retired = useQuery({ queryKey: ['recipes', base, 'retired'], enabled: staff && showRetired, queryFn: () => api<{ items: (Recipe & { archived_at?: string | null })[] }>(`${base}/recipes?retired=true`) });
  const { restore } = useRetire('recipes', () => qc.invalidateQueries({ queryKey: ['recipes'] }));
  // Staff who look after several businesses move between their recipe lists from here.
  const businesses = useQuery({ queryKey: ['businesses', 'switch'], enabled: staff, queryFn: () => api<{ items: { id: string; business_name: string }[] }>('/v1/businesses?limit=200') });
  const others = businesses.data?.items ?? [];
  // The team adds a product in the client's onboarding (Recipe Information), which this list reads.
  const creates = false;
  const create = () => nav(appPath(scope, 'recipes/new'));
  const [open, setOpen] = useState<string | null>(null);

  const term = search.trim().toLowerCase();
  const filtered = !!term || !!category;
  const items = (recipes.data?.items ?? []).filter((r) => (!term || r.name.toLowerCase().includes(term)) && inCategory(r.category, category, RECIPE_CATEGORIES));

  const all = recipes.data?.items ?? [];
  const noun = scope.kind === 'client' ? 'Dishes' : 'Recipes';

  return (
    <div className="stack">
      {all.length > 0 && (
        <BandFigures
          figures={[
            { label: noun, value: all.length },
            { label: 'Losing money', value: all.filter((r) => r.pricing?.profitability_status === 'loss').length },
            { label: 'Making money', value: all.filter((r) => r.pricing?.profitability_status === 'profit').length },
            { label: 'Not priced yet', value: all.filter((r) => !r.pricing?.evaluated_price).length },
          ]}
        />
      )}
      <ReadOnlyNotice scope={scope} />
      {recipes.data?.overheadRate?.inputsChanged && (
        // M6: the approved rate was built on figures that have since changed.
        <Banner tone="warn">
          An expense or a month’s revenue behind the approved overhead rate ({rateAsPct(recipes.data.overheadRate.rate)}) changed{recipes.data.overheadRate.inputsChangedAt ? ` on ${date(recipes.data.overheadRate.inputsChangedAt)}` : ''}.
          Prices still use the old rate. {staff ? 'Recalculate it on the Overhead tab and approve it again.' : 'Your consultant will update it.'}
        </Banner>
      )}
      <OnboardingSource scope={scope} section="recipes" what="Products and their recipes" add="Add or edit a recipe" />
      <Panel
        title={staff ? 'Recipes' : undefined}
        actions={creates && <Button onClick={create}>Add recipe</Button>}
        flush
      >
        <div className="filters">
          <Input type="search" placeholder={`Search ${noun.toLowerCase()}`} aria-label={`Search ${noun.toLowerCase()}`} value={search} onChange={(e) => setSearch(e.target.value)} />
          <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            {RECIPE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            {all.some((r) => !r.category) && <option value="none">No category</option>}
          </Select>
          {scope.kind === 'staff' && others.length > 1 && (
            <Select value={scope.businessId} onChange={(e) => nav(`/staff/businesses/${e.target.value}/recipes`)} aria-label="Business">
              {others.map((b) => <option key={b.id} value={b.id}>{b.business_name}</option>)}
            </Select>
          )}
          <div className="segmented" role="group" aria-label="What to show">
            <button type="button" aria-pressed={view === 'costing'} onClick={() => setView('costing')}>Costing</button>
            <button type="button" aria-pressed={view === 'prices'} onClick={() => setView('prices')}>Prices and margins</button>
          </div>
          {staff && <label className="check small"><input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired</label>}
        </div>
        <ErrorBanner error={recipes.error} />
        {/* Audit: a calculated price is not an approved one. Say where the approval step is. */}
        {staff && (() => {
          const drafts = items.filter((r) => r.status !== 'approved' && r.direct_cost_per_unit !== null).length;
          return drafts > 0 ? (
            <div className="panel-body" style={{ paddingBottom: 0 }}>
              <Banner tone="info">
                {drafts === 1 ? 'One recipe has' : `${drafts} recipes have`} a calculated price but {drafts === 1 ? 'its costing is' : 'their costing is'} still a draft.
                Open the recipe and choose <strong>Approve costing</strong>; analysis and reports count approved costings.
              </Banner>
            </div>
          ) : null;
        })()}
        {recipes.isLoading ? (
          <div className="panel-body"><Loading /></div>
        ) : items.length === 0 ? (
          <Empty
            title={filtered ? `No ${noun.toLowerCase()} match` : `No ${noun.toLowerCase()} yet`}
            action={filtered ? <Button variant="secondary" onClick={() => { setSearch(''); setCategory(''); }}>Clear the filters</Button> : creates ? <Button onClick={create}>Add the first recipe</Button> : undefined}
          >
            {!filtered && (staff ? 'Products appear here once the client submits Recipe Information, or the team enters it for them in onboarding.' : 'Your consultant will add your dishes here.')}
          </Empty>
        ) : view === 'costing' ? (
          <div className="table-wrap">
            <table className="table cards">
              <thead>
                <tr>
                  <th>{staff ? 'Product' : 'Dish'}</th>
                  {staff && <th>Business</th>}
                  <th>Category</th>
                  <th className="num">Original batch size</th>
                  <th className="num">Current selling price</th>
                  <th>Ingredient costing</th>
                  <th>Last updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((r) => {
                  const state = costingState(r);
                  const cost = r.ingredient_cost_per_unit;
                  return (
                    <Fragment key={r.id}>
                    <tr className={open === r.id ? 'record-open' : undefined}>
                      <td className="product">
                        <Link to={appPath(scope, `recipes/${r.id}`)}><strong>{r.name}</strong></Link>
                        {staff && r.from_onboarding && <div><FromOnboarding /></div>}
                      </td>
                      {staff && <td className="small" data-label="Business">{r.business_name}</td>}
                      <td className="small" data-label="Category">{r.category ?? <span className="muted">Not set</span>}</td>
                      <td className="num" data-label="Original batch size">{counted(r.batch_size, r.batch_unit)}</td>
                      <td className="num" data-label="Current selling price">{r.pricing?.current_price ? naira(r.pricing.current_price) : <span className="muted">Not recorded</span>}</td>
                      <td data-label="Ingredient costing">
                        <Status value={state.value} label={state.label} />
                        {cost && <div className="small muted" style={{ marginTop: 4 }}>{naira(cost)} per {r.output_unit}</div>}
                      </td>
                      <td className="small" data-label="Last updated">{date(r.updated_at)}</td>
                      <td className="num cell-actions">
                        <Button variant="ghost" size="small" aria-expanded={open === r.id} aria-label={`${open === r.id ? 'Hide' : 'Show'} the details of ${r.name}`} onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Hide details' : 'Details'}</Button>
                        {!staff && <Button variant="ghost" size="small" aria-label={`View ${r.name}`} onClick={() => nav(appPath(scope, `recipes/${r.id}`))}>View</Button>}
                        <Button variant="ghost" size="small" aria-label={`Open costing of ${r.name}`} onClick={() => nav(appPath(scope, `recipes/${r.id}/costing`))}>Open costing</Button>
                      </td>
                    </tr>
                    {open === r.id && <tr className="record-row"><td colSpan={staff ? 8 : 7}><RecipeRecord id={r.id} scope={scope} /></td></tr>}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table cards">
              <thead>
                <tr>
                  <th>{scope.kind === 'client' ? 'Dish' : 'Recipe'}</th>
                  <th className="num">Direct cost per unit</th>
                  <th className="num">Price</th>
                  <th>Price build-up</th>
                  <th className="num">Margin</th>
                  <th>Result</th>
                  <th>Costing</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => {
                  const p = r.pricing;
                  const open = () => nav(appPath(scope, `recipes/${r.id}`));
                  return (
                    <tr
                      key={r.id}
                      className="clickable"
                      tabIndex={0}
                      role="link"
                      aria-label={`Open ${r.name}`}
                      onClick={open}
                      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open())}
                    >
                      <td>
                        <strong>{r.name}</strong>
                        {r.category && <div className="small muted">{r.category}</div>}
                      </td>
                      <td className="num" data-label="Direct cost per unit">{r.calc_errors ? <span className="badge warn">Needs attention</span> : naira(r.direct_cost_per_unit)}</td>
                      <td className="num" data-label="Price">{p?.evaluated_price ? naira(p.evaluated_price) : <span className="muted">Not priced</span>}</td>
                      <td data-label="Price build-up"><MiniBar price={p?.evaluated_price ?? null} direct={r.direct_cost_per_unit} overhead={p?.overhead_amount ?? null} profit={p?.profit ?? null} /></td>
                      <td className="num" data-label="Margin">{pct(p?.actual_margin_pct)}</td>
                      <td data-label="Result">{p?.calc_errors ? <Status value="stale" label="Not calculated" /> : <Status value={p?.profitability_status} />}</td>
                      <td data-label="Costing"><Status value={r.status} label={`${r.status === 'approved' ? 'Approved' : 'Draft'} v${r.version_no}`} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {staff && showRetired && (
        <Panel title="Retired recipes" flush>
          {!retired.data ? <div className="panel-body"><Loading /></div> : retired.data.items.length === 0 ? <Empty title="No retired recipes" /> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Recipe</th><th>Retired</th><th /></tr></thead>
                <tbody>
                  {retired.data.items.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td className="muted small">{date(r.archived_at)}</td>
                      <td className="num"><Button variant="ghost" size="small" busy={restore.isPending && restore.variables?.id === r.id} onClick={() => restore.mutate({ id: r.id, name: r.name })}>Restore</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
      {scope.kind === 'staff' && <PackagingPanel businessId={scope.businessId} />}
    </div>
  );
}

/** A saved recipe opened under its row: what it is made of, what a batch gives, and the costs that belong to it. */
function RecipeRecord({ id, scope }: { id: string; scope: Scope }) {
  const q = useQuery({ queryKey: ['recipe', id], queryFn: () => api<RecipeFull>(`/v1/recipes/${id}`) });
  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data) return <Loading />;
  const r = q.data;
  const amount = (qty: string | null | undefined, unit: string | null | undefined) => (qty ? `${plain(qty, 3)} ${unitName(unit, qty)}` : null);
  const costs = (kind: 'packaging' | 'labour' | 'other') => r.directCosts.filter((d) => d.kind === kind);
  const listed = (rows: RecipeFull['directCosts']) => (rows.length
    ? <ul className="plain-list">{rows.map((d) => <li key={d.id}>{d.description}: {plain(d.qty, 3)} × {naira(d.unit_cost)}</li>)}</ul> : 'None recorded');
  return (
    <RecordDetails items={[
      ['Product name', r.name],
      ['Product category', r.category],
      ['Ingredients', r.lines.length
        ? <ul className="plain-list">{r.lines.map((l) => <li key={l.id}>{l.ingredient_name}: {plain(l.qty, 3)} {unitName(l.unit, l.qty)}</li>)}</ul>
        : 'No ingredient lines yet'],
      ['Standard batch', amount(r.batch_size, r.batch_unit)],
      ['Expected production output', amount(r.expected_output, r.production_unit)],
      ['Expected saleable output', amount(r.expected_saleable_output, r.output_unit)],
      ['Standard portion size', r.portion_size ?? amount(r.portion_qty, r.portion_unit)],
      ['Current selling price', r.pricing?.current_price ? `${naira(r.pricing.current_price)} per ${r.output_unit}` : null],
      ['Packaging', listed(costs('packaging'))],
      ['Direct production labour', listed(costs('labour'))],
      ['Other direct production costs', listed(costs('other'))],
      ['Notes', r.notes],
    ]}>
      {scope.kind === 'staff' && r.from_onboarding && (
        <div><Link className="btn secondary small" to={onboardingPath(scope.businessId, 'recipes')}>Edit in onboarding</Link></div>
      )}
    </RecordDetails>
  );
}
