import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { appPath, basePath, canEdit, type Scope } from '../../lib/scope';
import { date, naira, plain, unitCost, unitLabel } from '../../lib/format';
import { useDocumentTitle } from '../../lib/title';
import { Banner, BandDetail, Button, ErrorBanner, Loading, Panel, Status, useToast } from '../../components/ui';
import { useConfirm } from '../../components/Confirm';
import { costProblem, dimensionOf, FromOnboarding, measured, onboardingPath, packText, ReadOnlyNotice, unitName, useRecalc, useRetire, type Ingredient, type PackLevel } from './shared';
import { MergeModal } from './IngredientDialogs';
import { IngredientForm } from './IngredientForm';

type Linked = {
  id: string; name: string; status: 'draft' | 'approved'; changed_since_approval: boolean; stale: boolean; calc_errors: { message: string }[] | null;
  direct_cost_per_unit: string | null; output_unit: string; qty: string; unit: string; line_cost: string | null; approved_version: number | null;
};
type Entry = {
  id: string; price: string; effective_from: string; created_at: string; purchase_qty: string | null; bought_unit: string | null; pack_levels: PackLevel[] | null;
  yield_pct: string | null; yield_method: string | null; unit_cost: string | null; standard_unit: string | null;
  previous_price: string | null; previous_unit_cost: string | null; previous_standard_unit: string | null;
};
const KIND: Record<string, string> = { measured: 'Actual', estimated: 'Estimated' };

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="kv">{rows.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

/** One ingredient's costing, from what was bought to what a usable unit costs, and what depends on it. */
export function IngredientDetailView({ scope, ingredientId }: { scope: Scope; ingredientId: string }) {
  const base = basePath(scope);
  const staff = scope.kind === 'staff';
  const editable = canEdit(scope, 'ingredients');
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const confirmStep = useConfirm();
  const { mark, cls } = useRecalc();
  const [open, setOpen] = useState<'edit' | 'price' | 'merge' | null>(null);
  const q = useQuery({ queryKey: ['ingredient', ingredientId], queryFn: () => api<{ ingredient: Ingredient; recipes: Linked[]; history: Entry[] }>(`/v1/ingredients/${ingredientId}`) });
  const siblings = useQuery({ queryKey: ['ingredients', base], enabled: open === 'merge', queryFn: () => api<{ items: Ingredient[] }>(`${base}/ingredients`) });
  useDocumentTitle(q.data?.ingredient.name);
  const refresh = () => {
    for (const key of [['ingredients', base], ['ingredient-dups', base], ['ingredient'], ['recipes'], ['recipe']]) qc.invalidateQueries({ queryKey: key });
  };
  const list = appPath(scope, 'ingredients');
  const { retire } = useRetire('ingredients', () => { refresh(); navigate(list); });

  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data) return <Loading />;
  const { ingredient: i, recipes, history } = q.data;
  const std = i.standard_unit;
  const levels = i.pack_levels ?? [];
  const packed = levels.length > 0;
  const problem = costProblem(i);
  const withYield = i.costing_method !== 'standard';
  const measure = packed ? levels[levels.length - 1]!.unit : i.bought_unit ?? i.purchase_unit;
  const converts = packed || measure !== std;
  const linked = [...new Map(recipes.map((r) => [r.id, r])).values()];
  const toReview = linked.filter((r) => r.status === 'approved' && r.changed_since_approval);
  const editNow = editable && !i.archived_at;

  const askRetire = async () => {
    if (await confirmStep({
      title: `Retire ${i.name}?`,
      body: 'It leaves the ingredient list and new reports. Its price history is kept and it can be restored. An ingredient still used in a recipe cannot be retired: merge it into another instead.',
      confirmLabel: 'Retire', tone: 'danger',
    })) retire.mutate({ id: i.id, name: i.name });
  };

  return (
    <div className="stack">
      <BandDetail
        back={{ to: list, label: 'All ingredients' }}
        title={i.name}
        sub={i.category ?? 'No category'}
        badges={i.archived_at ? <Status value="retired" /> : undefined}
        actions={editNow && (
          <>
            {staff && <Button variant="ghost" onClick={askRetire} busy={retire.isPending}>Retire</Button>}
            {staff && <Button variant="ghost" onClick={() => setOpen('merge')}>Merge into…</Button>}
            {staff && <Button variant="secondary" onClick={() => setOpen('edit')}>{i.from_onboarding ? 'Costing details' : 'Edit ingredient'}</Button>}
            {scope.kind === 'staff' && i.from_onboarding
              ? <Link className="btn" to={onboardingPath(scope.businessId, 'ingredients')}>Edit in onboarding</Link>
              : <Button onClick={() => setOpen('price')}>Update price</Button>}
          </>
        )}
        figures={[
          { label: withYield ? 'Effective cost per usable unit' : 'Effective unit cost', value: problem ? '—' : <>{unitCost(i.usable_unit_cost)}</>, note: problem ?? `per ${unitName(std)}` },
          { label: 'Purchase price', value: naira(i.price), note: `for ${measured(i.purchase_qty, i.bought_unit)}` },
          { label: 'Used in', value: linked.length, note: linked.length === 1 ? 'recipe' : 'recipes' },
        ]}
      />
      <ReadOnlyNotice scope={scope} />
      {problem && <Banner tone="warn">This ingredient has no unit cost yet, so recipes using it cannot be costed. {problem}.</Banner>}
      {staff && i.yield_review === 'needed' && <Banner tone="warn">The client had no yield figures for this ingredient at onboarding. Edit it to record a yield, or to say none is needed.</Banner>}
      {toReview.length > 0 && (
        <Banner tone="warn">
          Figures have moved since approval on {toReview.map((r, n) => <span key={r.id}>{n > 0 && ', '}<Link to={appPath(scope, `recipes/${r.id}`)}>{r.name}</Link></span>)}.
          {' '}The approved versions are kept{staff ? '. Review and approve the new figures when they are right.' : '; your consultant will review the new figures.'}
        </Banner>
      )}

      <div className="grid-2 wide">
        <Panel title="Ingredient information">
          <Facts rows={[['Name', i.name], ['Category', i.category ?? 'Not set'], ['Standard measurement unit', unitName(std)], ...(i.supplier ? [['Supplier', i.supplier] as [string, ReactNode]] : []), ...(i.notes ? [['Notes', <span key="n" style={{ whiteSpace: 'pre-line' }}>{i.notes}</span>] as [string, ReactNode]] : [])]} />
        </Panel>
        <Panel title="Purchase information">
          <Facts rows={[['Purchase quantity', plain(i.purchase_qty, 3)], ['Purchase unit', unitName(i.bought_unit)], ...(packed ? [['Packaging', `1 ${unitName(i.bought_unit)} = ${packText(levels)}`] as [string, ReactNode]] : []),
            ['Purchase price', naira(i.price)], ['Date of purchase', i.price_date ? date(i.price_date) : 'Not recorded']]} />
        </Panel>
        <Panel title="Unit conversion">
          {converts ? (
            <Facts rows={[
              ['Bought', measured(i.purchase_qty, i.bought_unit)],
              ...(packed ? [['Contents', `${measured(i.purchase_qty, i.bought_unit)} × ${packText(levels)}`] as [string, ReactNode]] : []),
              ...(i.piece_qty ? [['One piece', measured(i.piece_qty, i.piece_unit)] as [string, ReactNode]] : []),
              ...(i.density_g_per_ml ? [['Density', `${plain(i.density_g_per_ml, 4)} g per ml`] as [string, ReactNode]] : []),
              ['In the standard unit', i.purchased_std_qty ? <strong key="t">{measured(i.purchased_std_qty, std)}</strong> : <span key="t" className="badge warn wrap">{problem}</span>],
            ]} />
          ) : <p className="muted">Bought and used in {dimensionOf(std) === 'count' ? 'pieces' : unitLabel(std)}, so nothing needs converting.</p>}
        </Panel>
        <Panel title="Yield and usable quantity">
          {withYield ? (
            <Facts rows={[
              ['Kind of yield', i.yield_method ? <span key="k" className={i.yield_method === 'estimated' ? 'badge warn' : 'badge good'}>{KIND[i.yield_method]}</span> : 'Not stated'],
              ...(i.yield_original_qty ? [['Original quantity', measured(i.yield_original_qty, i.yield_unit)], ['Usable quantity', measured(i.yield_usable_qty, i.yield_unit)]] as [string, ReactNode][] : []),
              ['Yield', i.yield_pct ? `${plain(i.yield_pct, 2)}%, so ${plain(i.loss_pct, 2)}% is lost` : '—'],
              ['Usable from this purchase', measured(i.usable_std_qty, std)],
            ]} />
          ) : <p className="muted">No yield adjustment. All of what is bought is costed as usable.</p>}
        </Panel>
      </div>

      <Panel title="Cost calculation">
        <table className="statement">
          <tbody>
            <tr><th scope="row">Purchase price</th><td>{naira(i.price)}</td></tr>
            <tr><th scope="row">Total purchase quantity</th><td>{measured(i.purchased_std_qty, std)}</td></tr>
            <tr className={withYield ? undefined : 'total'}><th scope="row">Cost per {unitName(std)}</th><td>{unitCost(i.cost_per_standard_unit)}</td></tr>
            {withYield && (
              <>
                <tr><th scope="row">Usable quantity, at {plain(i.yield_pct, 2)}% yield</th><td>{measured(i.usable_std_qty, std)}</td></tr>
                <tr className="total"><th scope="row">Effective cost per usable {unitName(std)}</th><td>{unitCost(i.usable_unit_cost)}</td></tr>
              </>
            )}
          </tbody>
        </table>
        <p className="small muted" style={{ marginTop: 12 }}>
          {withYield ? 'Purchase price ÷ usable quantity. Recipes use this cost as it is; the yield is not taken off again.' : 'Purchase price ÷ total purchase quantity. Recipes use this cost.'} Figures are rounded for display only.
        </p>
      </Panel>

      <Panel title="Recipes using this ingredient" flush>
        {recipes.length === 0 ? <div className="panel-body muted">No recipe uses it yet.</div> : (
          <div className="table-wrap">
            <table className="table cards">
              <thead><tr><th>Recipe</th><th className="num">Quantity used</th><th className="num">Cost in the batch</th><th className="num">Direct cost per unit</th><th>Costing</th></tr></thead>
              <tbody>
                {recipes.map((r, n) => (
                  <tr key={`${r.id}-${n}`} className={cls(r.id)}>
                    <td><Link to={appPath(scope, `recipes/${r.id}`)}>{r.name}</Link></td>
                    <td className="num" data-label="Quantity used">{measured(r.qty, r.unit)}</td>
                    <td className="num" data-label="Cost in the batch">{r.calc_errors ? '—' : naira(r.line_cost)}</td>
                    <td className="num" data-label="Direct cost per unit">{naira(r.direct_cost_per_unit)}</td>
                    <td data-label="Costing">
                      {r.calc_errors || r.stale ? <span className="badge bad">Needs recalculation</span>
                        : r.status === 'approved' && r.changed_since_approval ? <span className="badge warn">Changed since version {r.approved_version}</span>
                        : r.status === 'approved' ? <span className="badge good">Approved, version {r.approved_version}</span> : <span className="badge">Draft</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="Price update history" flush>
        <div className="table-wrap">
          <table className="table cards">
            <thead><tr><th>Date</th><th>Purchase</th><th className="num">Previous price</th><th className="num">New price</th><th className="num">Previous unit cost</th><th className="num">New unit cost</th></tr></thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{date(h.effective_from)}{date(h.effective_from) !== date(h.created_at) && <div className="small muted">Recorded {date(h.created_at)}</div>}</td>
                  <td className="small" data-label="Purchase">
                    {h.purchase_qty ? <>{measured(h.purchase_qty, h.bought_unit)}{!!h.pack_levels?.length && ` of ${packText(h.pack_levels)}`}</> : <span className="muted">Not recorded</span>}
                    {h.yield_pct && <div className="muted">{plain(h.yield_pct, 2)}% yield{h.yield_method ? `, ${KIND[h.yield_method]!.toLowerCase()}` : ''}</div>}
                  </td>
                  <td className="num" data-label="Previous price">{naira(h.previous_price)}</td>
                  <td className="num" data-label="New price">{naira(h.price)}</td>
                  <td className="num" data-label="Previous unit cost">{h.previous_unit_cost ? `${unitCost(h.previous_unit_cost)} / ${unitLabel(h.previous_standard_unit)}` : '—'}</td>
                  <td className="num" data-label="New unit cost">{h.unit_cost ? `${unitCost(h.unit_cost)} / ${unitLabel(h.standard_unit)}` : <span className="muted">Not recorded</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {(open === 'edit' || open === 'price') && (
        <IngredientForm scope={scope} ingredient={i} priceOnly={open === 'price'} onClose={() => setOpen(null)}
          onSaved={(r) => { toast(open === 'price' ? 'New price saved' : 'Ingredient saved'); refresh(); mark(r.recalculated); setOpen(null); }} />
      )}
      {open === 'merge' && siblings.data && (
        <MergeModal source={i} options={siblings.data.items.filter((x) => x.id !== i.id)} onClose={() => setOpen(null)}
          onDone={(r) => {
            toast(`${i.name} merged. ${r.linesMoved} recipe line${r.linesMoved === 1 ? '' : 's'} now use ${r.kept.name}.`);
            refresh(); setOpen(null); navigate(appPath(scope, `ingredients/${r.kept.id}`));
          }} />
      )}
    </div>
  );
}
