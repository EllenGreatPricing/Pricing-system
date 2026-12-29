import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { counted, date, naira, plain, rateAsPct, unitCost, unitLabel } from '../../lib/format';
import { Banner, Button, ErrorBanner, Loading, Panel } from '../../components/ui';
import type { CostingSheet } from './shared';

const KIND = { packaging: 'Packaging', labour: 'Direct labour', other: 'Other direct costs' } as const;

/**
 * The Product Costing Sheet: the recipe's own ingredient costing, then each cost that is added to
 * it. The ingredient cost is always labelled as such, never as what the product costs.
 */
export function CostingSheetPanel({ recipeId, onEditCosts, flash }: { recipeId: string; onEditCosts?: () => void; flash?: string }) {
  const q = useQuery({ queryKey: ['recipe', recipeId, 'sheet'], queryFn: () => api<CostingSheet>(`/v1/recipes/${recipeId}/costing-sheet`) });
  if (q.error) return <Panel title="Product costing sheet"><ErrorBanner error={q.error} /></Panel>;
  if (!q.data) return <Panel title="Product costing sheet"><Loading /></Panel>;
  const { product, recipe, ingredients, output, ingredientCost, scaled, otherCosts: o, approved } = q.data;
  const unit = output.unit;
  // Today's figures beside the approved ones, only once they have parted.
  const then = approved && approved.ingredientCostPerUnit !== null && (recipe.changedSinceApproval || recipe.status === 'draft') && approved.ingredientCost !== ingredientCost.batch ? approved : null;
  const thenCost = (id: string) => {
    const l = then?.ingredients.filter((x) => x.ingredientId === id) ?? [];
    return l.length === 1 ? l[0]! : null;
  };
  const facts: [string, string][] = [
    ['Business', product.business.name],
    ['Category', product.category ?? 'Not set'],
    ['Original batch size', counted(recipe.batchSize, recipe.batchUnit)],
    ['Expected production output', output.production ? counted(output.production.qty, output.production.unit) : '—'],
    ['Expected saleable output', output.saleable ? counted(output.saleable.qty, output.saleable.unit) : '—'],
    ['Standard portion size', output.portionText ? `${output.portionText}${output.theoreticalPortions ? ` (${plain(output.theoreticalPortions, 2)} in theory)` : ''}` : 'Not given'],
    ['Current selling price', product.currentSellingPrice ? `${naira(product.currentSellingPrice)} per ${unit}` : 'Not recorded'],
  ];
  return (
    <Panel title="Product costing sheet" actions={onEditCosts && <Button variant="secondary" onClick={onEditCosts}>Edit other costs</Button>}>
      <div className={['stack', flash].filter(Boolean).join(' ')}>
        <dl className="kv sheet-facts">{facts.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {then && (
          <Banner tone="warn">
            Version {then.versionNo}, approved on {date(then.approvedAt)}, had ingredients at {naira(then.ingredientCostPerUnit)} per {unit}. {ingredientCost.perSaleableUnit ? <>Today they come to {naira(ingredientCost.perSaleableUnit)}.</> : 'Today’s figure cannot be worked out yet.'} The approved figures are kept beside the current ones below.
          </Banner>
        )}
        <div className="table-wrap">
          <table className="table cards">
            <thead><tr><th>Ingredient</th><th className="num">Quantity</th><th className="num">Effective unit cost</th><th className="num">{then ? 'Current cost' : 'Cost'}</th>{then && <th className="num">Approved, version {then.versionNo}</th>}</tr></thead>
            <tbody>
              {ingredients.length === 0 && <tr><td colSpan={4} className="muted">No ingredients yet</td></tr>}
              {ingredients.map((l) => {
                const was = thenCost(l.ingredientId);
                return (
                  <tr key={l.id}>
                    <td>{l.name}{l.error && <div className="small line-problem">{l.error}</div>}</td>
                    <td className="num" data-label="Quantity">{plain(l.qty, 3)} {unitLabel(l.unit)}</td>
                    <td className="num" data-label="Effective unit cost">
                      {l.effectiveUnitCost ? `${unitCost(l.effectiveUnitCost)} / ${unitLabel(l.standardUnit)}` : '—'}
                      {l.yieldPct && <div className="small muted">{plain(l.yieldPct, 1)}% yield{l.yieldMethod === 'estimated' ? ', estimated' : l.yieldMethod === 'measured' ? ', actual' : ''}</div>}
                    </td>
                    <td className="num" data-label={then ? 'Current cost' : 'Cost'}>{naira(l.cost)}</td>
                    {then && <td className="num muted" data-label={`Approved, version ${then.versionNo}`}>{was ? naira(was.cost) : '—'}{was?.unitCost && was.unitCost !== l.effectiveUnitCost && <div className="small">{unitCost(was.unitCost)} / {unitLabel(was.standardUnit)}</div>}</td>}
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr><td colSpan={3}>Total batch ingredient cost</td><td className="num">{naira(ingredientCost.batch)}</td>{then && <td className="num">{naira(then.ingredientCost)}</td>}</tr></tfoot>
          </table>
        </div>

        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Cost</th><th className="num">Per batch</th><th className="num">Per {unit}</th></tr></thead>
            <tbody>
              <tr><td><strong>Ingredients</strong></td><td className="num">{naira(ingredientCost.batch)}</td><td className="num"><strong>{naira(ingredientCost.perSaleableUnit)}</strong></td></tr>
              {(['packaging', 'labour', 'other'] as const).map((k) => {
                const items = o.items.filter((i) => i.kind === k);
                return (
                  <tr key={k}>
                    <td>{KIND[k]}{items.length > 0 && <div className="small muted">{items.map((i) => `${i.description}: ${plain(i.qty, 3)} × ${naira(i.unitCost)}`).join('; ')}</div>}</td>
                    <td className="num">{items.length ? naira(o[k]) : <span className="muted">None</span>}</td>
                    <td className="num">{items.length ? naira(o.perUnit[k]) : ''}</td>
                  </tr>
                );
              })}
              <tr><td><strong>Direct cost</strong></td><td className="num">{naira(o.batchDirectCost)}</td><td className="num"><strong>{naira(o.directCostPerUnit)}</strong></td></tr>
              <tr><td>Overhead{o.overheadRate && <div className="small muted">{rateAsPct(o.overheadRate)} of the assessed price</div>}</td><td /><td className="num">{o.overheadPerUnit ? naira(o.overheadPerUnit) : <span className="muted">Not allocated yet</span>}</td></tr>
            </tbody>
            <tfoot><tr><td>Total cost</td><td /><td className="num">{o.totalCostPerUnit ? naira(o.totalCostPerUnit) : '—'}</td></tr></tfoot>
          </table>
        </div>
        {scaled && (
          <p className="small muted">
            Production batch planned: {counted(recipe.productionBatchSize, recipe.batchUnit)} (× {plain(recipe.scalingFactor, 4)}), with ingredients at {naira(scaled.ingredientCost)}{scaled.saleable ? ` for ${counted(scaled.saleable, unit, 2)}` : ''}.
          </p>
        )}
      </div>
    </Panel>
  );
}
