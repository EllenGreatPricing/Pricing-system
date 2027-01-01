import { Fragment, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { appPath, basePath, canEdit, type Scope } from '../../lib/scope';
import { date, naira, plain, unitCost, unitLabel } from '../../lib/format';
import { BandFigures, Banner, Button, Empty, ErrorBanner, Input, Loading, Panel, Select, useToast } from '../../components/ui';
import { costProblem, FromOnboarding, inCategory, INGREDIENT_CATEGORIES, measured, onboardingPath, OnboardingSource, packText, ReadOnlyNotice, RecordDetails, unitName, useRecalc, useRetire, type Ingredient } from './shared';
import { ImportModal, MergeModal } from './IngredientDialogs';
import { IngredientForm } from './IngredientForm';

export function IngredientsView({ scope }: { scope: Scope }) {
  const base = basePath(scope);
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const { mark, cls } = useRecalc();
  const editable = canEdit(scope, 'ingredients');
  const staff = scope.kind === 'staff';
  const [editing, setEditing] = useState<Ingredient | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [merging, setMerging] = useState<Ingredient | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [showRetired, setShowRetired] = useState(false);
  // A record opened under its row to show everything held about it.
  const [open, setOpen] = useState<string | null>(null);
  // The team adds ingredients in the client's onboarding, which this list reads. A client adds their own here.
  const adds = editable && !staff;

  const list = useQuery({ queryKey: ['ingredients', base], queryFn: () => api<{ items: Ingredient[] }>(`${base}/ingredients`) });
  const retiredList = useQuery({ queryKey: ['ingredients', base, 'retired'], enabled: staff && showRetired, queryFn: () => api<{ items: Ingredient[] }>(`${base}/ingredients?retired=true`) });
  const dups = useQuery({ queryKey: ['ingredient-dups', base], queryFn: () => api<{ groups: { normalized: string; ids: string[]; names: string[] }[] }>(`${base}/ingredients/duplicates`) });
  // Staff who look after several businesses move between their ingredient lists from here.
  const businesses = useQuery({ queryKey: ['businesses', 'switch'], enabled: staff, queryFn: () => api<{ items: { id: string; business_name: string }[] }>('/v1/businesses?limit=200') });

  const refresh = () => {
    for (const key of [['ingredients', base], ['ingredient-dups', base], ['ingredient'], ['recipes'], ['recipe']]) qc.invalidateQueries({ queryKey: key });
  };
  const { restore } = useRetire('ingredients', refresh);

  const all = list.data?.items ?? [];
  const term = search.trim().toLowerCase();
  const items = all.filter((i) => (!term || i.name.toLowerCase().includes(term)) && inCategory(i.category, category, INGREDIENT_CATEGORIES));
  const filtered = !!term || !!category;
  const count = (f: (i: Ingredient) => boolean) => all.filter(f).length;
  const others = businesses.data?.items ?? [];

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
            { label: 'Actual yield', value: count((i) => i.costing_method !== 'standard' && i.yield_method === 'measured') },
            { label: 'Estimated yield', value: count((i) => i.costing_method !== 'standard' && i.yield_method === 'estimated') },
            ...(count((i) => !!costProblem(i)) ? [{ label: 'Not costed', value: count((i) => !!costProblem(i)) }] : []),
            ...(count((i) => i.yield_review === 'needed') ? [{ label: 'Yield to decide', value: count((i) => i.yield_review === 'needed') }] : []),
          ]}
        />
      )}
      <OnboardingSource scope={scope} section="ingredients" what="Ingredients" add="Add or edit an ingredient" />
      <Panel
        title={staff ? 'Ingredients' : undefined}
        actions={
          <>
            {adds && <Button variant="secondary" onClick={() => setImporting(true)}>Import a list</Button>}
            {adds && <Button onClick={() => setEditing('new')}>Add ingredient</Button>}
          </>
        }
        flush
      >
        <div className="filters">
          <Input type="search" placeholder="Search ingredients" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search ingredients" />
          <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            {INGREDIENT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            {all.some((i) => !i.category) && <option value="none">No category</option>}
          </Select>
          {scope.kind === 'staff' && others.length > 1 && (
            <Select value={scope.businessId} onChange={(e) => navigate(`/staff/businesses/${e.target.value}/ingredients`)} aria-label="Business">
              {others.map((b) => <option key={b.id} value={b.id}>{b.business_name}</option>)}
            </Select>
          )}
          {staff && <label className="check small"><input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired</label>}
        </div>
        <ErrorBanner error={list.error} />
        {list.isLoading ? (
          <div className="panel-body"><Loading /></div>
        ) : items.length === 0 ? (
          <Empty
            title={filtered ? 'No ingredients match' : 'No ingredients yet'}
            action={filtered ? <Button variant="secondary" onClick={() => { setSearch(''); setCategory(''); }}>Clear the filters</Button>
              : adds ? <Button onClick={() => setEditing('new')}>Add the first ingredient</Button>
              : scope.kind === 'staff' ? <Link className="btn" to={onboardingPath(scope.businessId, 'ingredients')}>Enter ingredients in onboarding</Link> : undefined}
          >
            {!filtered && (staff
              ? 'Ingredients appear here once the client submits Ingredient Information, or the team enters it for them in onboarding. Recipes take their ingredient costs from this list.'
              : 'Add each ingredient as it was last bought. Recipes take their ingredient costs from this list.')}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table cards">
              <thead>
                <tr>
                  <th>Ingredient</th>
                  <th>Category</th>
                  <th className="num">Purchase quantity</th>
                  <th>Purchase unit</th>
                  <th className="num">Purchase price</th>
                  <th className="num">Effective unit cost</th>
                  <th>Last updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const problem = costProblem(i);
                  const withYield = i.costing_method !== 'standard' && !!i.yield_pct;
                  return (
                    <Fragment key={i.id}>
                    <tr className={[cls(i.id), open === i.id && 'record-open'].filter(Boolean).join(' ') || undefined}>
                      <td>
                        <Link to={appPath(scope, `ingredients/${i.id}`)}><strong>{i.name}</strong></Link>
                        {staff && i.from_onboarding && <div><FromOnboarding /></div>}
                        {/* Onboarding: the client has no yield figures for this one. */}
                        {staff && i.yield_review === 'needed' && <div><span className="badge warn" title="The client could not give a yield. Decide whether to measure it or use an estimate.">Yield to decide</span></div>}
                      </td>
                      <td className="small" data-label="Category">{i.category ?? <span className="muted">Not set</span>}</td>
                      <td className="num" data-label="Purchase quantity">{plain(i.purchase_qty, 3)}</td>
                      <td data-label="Purchase unit">
                        {unitName(i.bought_unit)}
                        {!!i.pack_levels?.length && <div className="small muted">{packText(i.pack_levels)}</div>}
                      </td>
                      <td className="num" data-label="Purchase price">{naira(i.price)}</td>
                      <td className="num" data-label="Effective unit cost">
                        {problem ? <span className="badge warn wrap">{problem}</span> : <strong>{unitCost(i.usable_unit_cost)} / {unitLabel(i.standard_unit)}</strong>}
                        {/* An estimate is always labelled as one. */}
                        {!problem && withYield && <div className="small muted">{plain(i.yield_pct, 1)}% yield{i.yield_method === 'estimated' ? ', estimated' : i.yield_method === 'measured' ? ', actual' : ''}</div>}
                      </td>
                      <td className="small" data-label="Last updated">{date(i.last_costed_at)}</td>
                      <td className="num cell-actions">
                        <Button variant="ghost" size="small" aria-expanded={open === i.id} aria-label={`${open === i.id ? 'Hide' : 'Show'} the details of ${i.name}`} onClick={() => setOpen(open === i.id ? null : i.id)}>{open === i.id ? 'Hide details' : 'Details'}</Button>
                        {!staff && <Button variant="ghost" size="small" aria-label={`View ${i.name}`} onClick={() => navigate(appPath(scope, `ingredients/${i.id}`))}>View</Button>}
                        {editable && <Button variant="ghost" size="small" aria-label={`${staff && i.from_onboarding ? 'Costing details of' : 'Edit'} ${i.name}`} onClick={() => setEditing(i)}>{staff && i.from_onboarding ? 'Costing' : 'Edit'}</Button>}
                      </td>
                    </tr>
                    {open === i.id && (
                      <tr className="record-row">
                        <td colSpan={8}>
                          <RecordDetails items={[
                            ['Ingredient name', i.name],
                            ['Category', i.category],
                            ['Purchase quantity', plain(i.purchase_qty, 3)],
                            ['Purchase unit', unitName(i.bought_unit)],
                            ['Purchase price', naira(i.price)],
                            ['Pack size', i.pack_levels?.length ? packText(i.pack_levels) : 'Not applicable'],
                            ['Standard measurement unit', unitLabel(i.standard_unit)],
                            ['Usable quantity', i.usable_std_qty ? measured(i.usable_std_qty, i.standard_unit) : i.purchased_std_qty ? `${measured(i.purchased_std_qty, i.standard_unit)} (all of the purchase)` : null],
                            ['Yield', i.costing_method !== 'standard' && i.yield_pct ? `${plain(i.yield_pct, 2)}%${i.yield_method === 'estimated' ? ', estimated' : i.yield_method === 'measured' ? ', actual' : ''}` : i.yield_review === 'needed' ? 'To decide: the client had no figures' : '100% (no yield adjustment)'],
                            ['Supplier or purchase source', i.supplier],
                            ['Purchase or price date', i.price_date ? date(i.price_date) : null],
                            ['Notes', i.notes],
                            ['Cost per standard unit', i.cost_per_standard_unit ? `${unitCost(i.cost_per_standard_unit)} / ${unitLabel(i.standard_unit)}` : null],
                            ['Effective unit cost', problem ?? (i.usable_unit_cost ? `${unitCost(i.usable_unit_cost)} / ${unitLabel(i.standard_unit)}` : null)],
                          ]}>
                            {scope.kind === 'staff' && i.from_onboarding && (
                              <div><Link className="btn secondary small" to={onboardingPath(scope.businessId, 'ingredients')}>Edit in onboarding</Link></div>
                            )}
                          </RecordDetails>
                        </td>
                      </tr>
                    )}
                    </Fragment>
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
                  {retiredList.data.items.map((i) => (
                    <tr key={i.id}>
                      <td>{i.name}</td>
                      <td className="muted small">{date(i.archived_at)}</td>
                      <td className="small">{i.merged_into_id ? `Merged into ${all.find((x) => x.id === i.merged_into_id)?.name ?? 'another ingredient'}` : ''}</td>
                      <td className="num">{editable && <Button variant="ghost" size="small" busy={restore.isPending && restore.variables?.id === i.id} onClick={() => restore.mutate({ id: i.id, name: i.name })}>Restore</Button>}</td>
                    </tr>
                  ))}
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
        <IngredientForm
          key={editing === 'new' ? 'new' : editing.id}
          scope={scope}
          ingredient={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(r) => {
            toast(editing === 'new' ? 'Ingredient added' : 'Ingredient saved');
            refresh();
            mark(r.recalculated);
            setEditing(null);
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
    </div>
  );
}
