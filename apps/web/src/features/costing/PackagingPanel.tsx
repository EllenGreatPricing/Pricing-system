import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { naira, plain, sym } from '../../lib/format';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, Modal, NumberInput, Panel, Select } from '../../components/ui';
import { useConfirm } from '../../components/Confirm';
import { FromOnboarding, isDecimal, isPositive, onboardingPath, opt, useRecalc, useRetire } from './shared';

/**
 * Fix list M7: packaging bought for the whole business (containers, bags, labels), costed once
 * from its purchase. A recipe's packaging line points at an item, so one price change reaches
 * every recipe that uses it.
 */
export type PackagingItem = {
  id: string; name: string; purchase_unit: string; pack_count: string; units_per_pack: string; price: string; cost_per_unit: string;
  supplier: string | null; notes: string | null; used_in_recipes: number; row_version: number; archived_at?: string | null;
  category?: string | null;
  /** How many one product, or one batch, normally takes: what the client said at onboarding. */
  usual_qty?: string | null; usual_per?: 'product' | 'batch' | null;
  /** Tied to an entry of the client's onboarding, which is where it is changed. */
  from_onboarding?: boolean;
};

export const packagingKey = (businessId: string) => ['packaging-items', businessId];
export const usePackagingItems = (businessId: string | null) =>
  useQuery({
    queryKey: packagingKey(businessId ?? ''),
    enabled: !!businessId,
    queryFn: () => api<{ items: PackagingItem[] }>(`/v1/businesses/${businessId}/packaging-items`),
  });

const bare = (v: string | null | undefined) => (v == null ? '' : plain(v, 6).replace(/,/g, ''));

export function PackagingPanel({ businessId }: { businessId: string }) {
  const qc = useQueryClient();
  const confirmStep = useConfirm();
  const { mark } = useRecalc();
  const list = usePackagingItems(businessId);
  const [showRetired, setShowRetired] = useState(false);
  const retiredList = useQuery({
    queryKey: [...packagingKey(businessId), 'retired'],
    enabled: showRetired,
    queryFn: () => api<{ items: PackagingItem[] }>(`/v1/businesses/${businessId}/packaging-items?retired=true`),
  });
  const [editing, setEditing] = useState<PackagingItem | 'new' | null>(null);
  const [updated, setUpdated] = useState<{ name: string; recipes: { id: string; name: string }[] } | null>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: packagingKey(businessId) });
    qc.invalidateQueries({ queryKey: ['recipes'] });
    qc.invalidateQueries({ queryKey: ['recipe'] });
  };
  const { retire, restore } = useRetire('packaging_items', refresh);

  return (
    <Panel
      title="Packaging"
      actions={
        <>
          <label className="check small"><input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} /> Show retired</label>
          <Link className="btn secondary small" to={onboardingPath(businessId, 'packaging')}>Add or edit packaging</Link>
        </>
      }
      flush
    >
      {updated && (
        <div className="panel-body">
          <Banner tone="ok">
            {updated.name} saved.{' '}
            {updated.recipes.length ? <>Recalculated {updated.recipes.length === 1 ? 'one recipe' : `${updated.recipes.length} recipes`} that use it: {updated.recipes.map((r) => r.name).join(', ')}.</> : 'No recipe uses it yet.'}
          </Banner>
        </div>
      )}
      {list.error ? <div className="panel-body"><ErrorBanner error={list.error} /></div> : !list.data ? <div className="panel-body"><Loading /></div> : list.data.items.length === 0 ? (
        <Empty title="No packaging items yet">Containers, bags and labels appear here once the client submits Packaging Information, or the team enters it for them in onboarding. Recipes pick them from this list, and a price change updates every recipe that uses them.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Item</th><th>Bought as</th><th className="num">Price</th><th className="num">Cost each</th><th className="num">Used in</th><th /></tr></thead>
            <tbody>
              {list.data.items.map((k) => (
                <tr key={k.id}>
                  <td>
                    <strong>{k.name}</strong>{k.from_onboarding && <> <FromOnboarding /></>}
                    {(k.category || k.supplier) && <div className="small muted">{[k.category, k.supplier].filter(Boolean).join(' · ')}</div>}
                    {k.usual_qty && <div className="small muted">Usually {plain(k.usual_qty, 3)} per {k.usual_per ?? 'product'}</div>}
                  </td>
                  <td className="small">{plain(k.pack_count, 3)} {k.purchase_unit} × {plain(k.units_per_pack, 3)}</td>
                  <td className="num">{naira(k.price)}</td>
                  <td className="num">{naira(k.cost_per_unit, 4)}</td>
                  <td className="num">{k.used_in_recipes} {k.used_in_recipes === 1 ? 'recipe' : 'recipes'}</td>
                  <td className="num cell-actions">
                    {k.from_onboarding
                      ? <Link className="btn ghost small" to={onboardingPath(businessId, 'packaging')}>Edit in onboarding</Link>
                      : <Button variant="ghost" size="small" onClick={() => setEditing(k)}>Edit</Button>}
                    <Button
                      variant="ghost"
                      size="small"
                      onClick={async () => {
                        if (await confirmStep({ title: `Retire ${k.name}?`, body: 'It leaves the packaging list. An item still used in a recipe cannot be retired.', confirmLabel: 'Retire', tone: 'danger' })) {
                          retire.mutate({ id: k.id, name: k.name });
                        }
                      }}
                    >
                      Retire
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {showRetired && retiredList.data && retiredList.data.items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Retired item</th><th className="num">Cost each</th><th /></tr></thead>
            <tbody>
              {retiredList.data.items.map((k) => (
                <tr key={k.id} style={{ opacity: 0.7 }}>
                  <td>{k.name}</td>
                  <td className="num">{naira(k.cost_per_unit, 4)}</td>
                  <td className="num"><Button variant="ghost" size="small" onClick={() => restore.mutate({ id: k.id, name: k.name })}>Restore</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <PackagingModal
          businessId={businessId}
          item={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(r) => {
            setEditing(null);
            setUpdated({ name: r.name, recipes: r.recipes });
            refresh();
            if (r.recalculated) mark(r.recalculated);
          }}
        />
      )}
    </Panel>
  );
}

function PackagingModal({ businessId, item, onClose, onSaved }: {
  businessId: string; item: PackagingItem | null; onClose: () => void;
  onSaved: (r: { name: string; recipes: { id: string; name: string }[]; recalculated?: any }) => void;
}) {
  const [f, setF] = useState({
    name: item?.name ?? '', purchaseUnit: item?.purchase_unit ?? 'pack', packCount: item ? bare(item.pack_count) : '1',
    unitsPerPack: item ? bare(item.units_per_pack) : '', price: item ? bare(item.price) : '', supplier: item?.supplier ?? '', notes: item?.notes ?? '',
    category: item?.category ?? '', usualQty: item?.usual_qty ? bare(item.usual_qty) : '', usualPer: item?.usual_per ?? 'product',
  });
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const save = useMutation({
    mutationFn: async () => {
      const body = { name: f.name.trim(), purchaseUnit: f.purchaseUnit.trim(), packCount: f.packCount, unitsPerPack: f.unitsPerPack, price: f.price, supplier: opt(f.supplier), notes: opt(f.notes),
        category: opt(f.category), usualQty: isPositive(f.usualQty) ? f.usualQty : null, usualPer: isPositive(f.usualQty) ? f.usualPer : null };
      if (!item) {
        const k = await api<PackagingItem>(`/v1/businesses/${businessId}/packaging-items`, { body });
        return { name: k.name, recipes: [] };
      }
      const r = await api<{ packagingItem: PackagingItem; recipes: { id: string; name: string }[]; recalculated: any }>(`/v1/packaging-items/${item.id}`, { method: 'PATCH', body: { rowVersion: item.row_version, ...body } });
      return { name: r.packagingItem.name, recipes: r.recipes, recalculated: r.recalculated };
    },
    onSuccess: onSaved,
  });
  const fe = save.error instanceof ApiError ? save.error.fields : undefined;
  const problem = !f.name.trim() ? 'Enter a name'
    : !isPositive(f.packCount) ? 'Number bought must be above 0'
    : !isPositive(f.unitsPerPack) ? 'Say how many are in each'
    : !isDecimal(f.price) ? 'Enter the price paid'
    : null;
  const each = !problem ? Number(f.price) / (Number(f.packCount) * Number(f.unitsPerPack)) : null;
  return (
    <Modal open onClose={onClose} title={item ? `Edit ${item.name}` : 'Add packaging item'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!!problem} busy={save.isPending} onClick={() => save.mutate()}>{item ? 'Save' : 'Add'}</Button></>}>
      <div className="stack">
        {item && item.used_in_recipes > 0 && <Banner tone="info">Used in {item.used_in_recipes} {item.used_in_recipes === 1 ? 'recipe' : 'recipes'}. A new price recalculates each of them.</Banner>}
        <div className="grid-form">
          <Field label="Name" error={fe?.name}><Input value={f.name} onChange={(e) => set('name')(e.target.value)} placeholder="e.g. 750 ml takeaway bowl" autoFocus /></Field>
          <Field label="Category"><Input value={f.category} onChange={(e) => set('category')(e.target.value)} placeholder="e.g. Food Containers" /></Field>
          <Field label="Supplier"><Input value={f.supplier} onChange={(e) => set('supplier')(e.target.value)} /></Field>
          <Field label="Number bought" error={fe?.packCount}><NumberInput value={f.packCount} onChange={set('packCount')} /></Field>
          <Field label="Bought as" hint="carton, pack, roll…" error={fe?.purchaseUnit}><Input value={f.purchaseUnit} onChange={(e) => set('purchaseUnit')(e.target.value)} /></Field>
          <Field label="Pieces in each" error={fe?.unitsPerPack}><NumberInput value={f.unitsPerPack} onChange={set('unitsPerPack')} /></Field>
          <Field label={`Price paid (${sym()})`} hint="Total for everything bought" error={fe?.price}><NumberInput value={f.price} onChange={set('price')} /></Field>
        </div>
        <div className="grid-form">
          <Field label="Usual quantity used" hint="How many one product or batch normally takes. Optional."><NumberInput value={f.usualQty} onChange={set('usualQty')} /></Field>
          <Field label="Per"><Select value={f.usualPer} onChange={(e) => set('usualPer')(e.target.value)}><option value="product">Product</option><option value="batch">Batch</option></Select></Field>
        </div>
        <Field label="Notes"><Input value={f.notes} onChange={(e) => set('notes')(e.target.value)} /></Field>
        {each !== null && Number.isFinite(each) && <p className="small">Works out at <strong>{naira(each, 4)}</strong> each.</p>}
        {save.error && <ErrorBanner error={save.error} />}
      </div>
    </Modal>
  );
}
