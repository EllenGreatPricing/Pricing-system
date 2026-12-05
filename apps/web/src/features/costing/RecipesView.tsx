import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { api } from '../../lib/api';
import { appPath, basePath, type Scope } from '../../lib/scope';
import { naira, pct } from '../../lib/format';
import { BandFigures, Button, Empty, ErrorBanner, Input, Loading, Panel, Status, useToast } from '../../components/ui';
import { MiniBar } from '../../components/PriceBar';
import { ReadOnlyNotice, useRecalc, type Pricing, type Recipe } from './shared';
import { RecipeEditor } from './RecipeEditor';

export function RecipesView({ scope }: { scope: Scope }) {
  const base = basePath(scope);
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { mark } = useRecalc();
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');

  // The list endpoint joins each recipe's pricing row, so one request covers the whole table.
  const recipes = useQuery({ queryKey: ['recipes', base], queryFn: () => api<{ items: (Recipe & { pricing: Pricing | null })[] }>(`${base}/recipes`) });
  const pricing = { data: new Map((recipes.data?.items ?? []).map((r) => [r.id, r.pricing] as const)) };

  const items = (recipes.data?.items ?? []).filter((r) => !search || r.name.toLowerCase().includes(search.toLowerCase()));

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
      <Panel
        title={scope.kind === 'staff' ? 'Recipes and prices' : undefined}
        actions={
          <>
            <Input type="search" placeholder={`Search ${noun.toLowerCase()}`} aria-label={`Search ${noun.toLowerCase()}`} value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 200 }} />
            {scope.kind === 'staff' && <Button onClick={() => setCreating(true)}>New recipe</Button>}
          </>
        }
        flush
      >
        <ErrorBanner error={recipes.error} />
        {recipes.isLoading ? (
          <div className="panel-body"><Loading /></div>
        ) : items.length === 0 ? (
          <Empty
            title={search ? `No ${noun.toLowerCase()} match` : `No ${noun.toLowerCase()} yet`}
            action={scope.kind === 'staff' && !search ? <Button onClick={() => setCreating(true)}>Create the first recipe</Button> : undefined}
          >
            {!search && (scope.kind === 'staff' ? 'Add ingredients first, then build each recipe from them.' : 'Your consultant will add your dishes here.')}
          </Empty>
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
                  const p = pricing.data?.get(r.id) ?? null;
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
      {creating && (
        <RecipeEditor
          scope={scope}
          recipe={null}
          onClose={() => setCreating(false)}
          onSaved={(r) => {
            toast('Recipe created');
            mark(r.recalculated);
            qc.invalidateQueries({ queryKey: ['recipes', base] });
            setCreating(false);
            nav(appPath(scope, `recipes/${r.recipe.id}`));
          }}
        />
      )}
    </div>
  );
}
