import { useCallback, useEffect, useRef, useState } from 'react';
import { Banner, useToast } from '../../components/ui';
import { canEdit, type Scope } from '../../lib/scope';

export const UNITS = ['g', 'kg', 'mg', 'oz', 'lb', 'ml', 'l', 'cl', 'tsp', 'tbsp', 'cup', 'pc', 'each', 'portion', 'item', 'dozen'];

export const COSTING_METHODS = [
  { value: 'standard', label: 'Standard purchase cost', hint: 'Price ÷ quantity bought. No trimming loss.' },
  { value: 'yield_adjusted', label: 'Yield-adjusted cost', hint: 'Uses the yield % to cost only the usable part.' },
  { value: 'direct_usable', label: 'Direct usable cost', hint: 'Price ÷ the usable quantity you measured.' },
] as const;
export type CostingMethod = (typeof COSTING_METHODS)[number]['value'];
export const costingMethodLabel = (m: string | null | undefined) => COSTING_METHODS.find((x) => x.value === m)?.label ?? '—';

export const FREQUENCIES = [
  { value: 'monthly', label: 'This month only' },
  { value: 'weekly', label: 'Every week' },
  { value: 'quarterly', label: 'Every quarter' },
  { value: 'annual', label: 'Every year' },
] as const;

export const MARGIN_STATUS: Record<string, string> = {
  target_achieved: 'Target margin achieved',
  above_target: 'Margin above target',
  below_target: 'Margin below target',
};

export type Recalculated = { entity: 'ingredients' | 'recipes' | 'pricing'; id: string; ok: boolean; errors?: { code: string; message: string }[] }[];

export type Ingredient = {
  id: string;
  name: string;
  category: string | null;
  purchase_qty: string | null;
  purchase_unit: string;
  pack_count: string;
  qty_per_pack: string;
  standard_unit: string;
  price: string;
  usable_qty: string | null;
  yield_pct: string | null;
  yield_method: string | null;
  density_g_per_ml: string | null;
  price_date: string | null;
  supplier: string | null;
  cost_per_standard_unit: string | null;
  usable_unit_cost: string | null;
  costing_method: CostingMethod;
  purchased_std_qty: string | null;
  loss_pct: string | null;
  notes: string | null;
  calc_errors: { code: string; message: string }[] | null;
  stale: boolean;
  row_version: number;
};

export type Pricing = {
  id: string;
  recipe_id: string;
  target_margin: string;
  rounding_step: string | null;
  rounding_mode: 'up' | 'nearest' | 'down';
  current_price: string | null;
  proposed_price: string | null;
  evaluated_price_type: 'current' | 'proposed' | 'suggested' | 'rounded';
  suggested_price: string | null;
  rounded_price: string | null;
  evaluated_price: string | null;
  overhead_rate: string | null;
  overhead_amount: string | null;
  total_cost: string | null;
  profit: string | null;
  actual_margin_pct: string | null;
  food_cost_pct: string | null;
  profitability_status: string | null;
  current_overhead_amount?: string | null;
  current_total_cost?: string | null;
  current_profit?: string | null;
  current_margin_pct?: string | null;
  current_status?: string | null;
  packaging_cost_pct?: string | null;
  overhead_pct?: string | null;
  direct_cost_pct?: string | null;
  total_cost_pct?: string | null;
  margin_status?: string | null;
  calc_errors: { code: string; message: string }[] | null;
  stale: boolean;
  row_version: number;
};

export type Recipe = {
  id: string;
  name: string;
  category: string | null;
  batch_size: string | null;
  expected_output: string;
  expected_saleable_output: string;
  output_unit: string;
  portion_size: string | null;
  description: string | null;
  preparation: string | null;
  notes: string | null;
  changed_since_approval: boolean;
  version_no: number;
  status: 'draft' | 'approved';
  ingredient_cost: string | null;
  packaging_cost: string | null;
  labour_cost: string | null;
  other_cost: string | null;
  batch_direct_cost: string | null;
  direct_cost_per_unit: string | null;
  ingredient_cost_per_unit: string | null;
  calc_errors: { code: string; message: string }[] | null;
  stale: boolean;
  row_version: number;
};

export type RecipeFull = Recipe & {
  lines: { id: string; ingredient_id: string; ingredient_name: string; qty: string; unit: string; line_cost: string | null }[];
  directCosts: { id: string; kind: 'packaging' | 'labour' | 'other'; description: string; qty: string; unit_cost: string; purchase_qty: string | null; purchase_price: string | null }[];
  pricing: Pricing | null;
};

/**
 * Spec 1.5 "recalculated" markers: after a write, toast what changed and
 * flash the affected rows for a moment.
 */
export function useRecalc() {
  const toast = useToast();
  const [ids, setIds] = useState<Set<string>>(new Set());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const mark = useCallback(
    (rec: Recalculated | undefined) => {
      if (!rec || rec.length === 0) return;
      const count = (e: string) => rec.filter((r) => r.entity === e && r.ok).length;
      const parts: string[] = [];
      const n = (k: number, one: string, many: string) => k && parts.push(`${k} ${k === 1 ? one : many}`);
      n(count('ingredients'), 'ingredient', 'ingredients');
      n(count('recipes'), 'recipe', 'recipes');
      n(count('pricing'), 'price', 'prices');
      const failed = rec.filter((r) => !r.ok);
      if (parts.length) toast(`Updated ${parts.join(', ').replace(/, ([^,]*)$/, ' and $1')}`);
      if (failed.length) toast(`${failed.length} figure${failed.length === 1 ? '' : 's'} could not be calculated. Open the item to see why.`, 'error');
      setIds(new Set(rec.map((r) => r.id)));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setIds(new Set()), 2000);
    },
    [toast],
  );
  const cls = useCallback((...candidate: (string | null | undefined)[]) => (candidate.some((c) => c && ids.has(c)) ? 'recalc' : undefined), [ids]);
  return { mark, cls };
}

export function ReadOnlyNotice({ scope }: { scope: Scope }) {
  if (canEdit(scope)) return null;
  return (
    <Banner tone="warn">
      Your workspace or licence is not active, so you can view figures but not change them. Contact your consultant to reactivate it.
    </Banner>
  );
}

/** Clean an optional numeric/text form value for the API: '' → null. */
export const opt = (v: string) => (v.trim() === '' ? null : v.trim());

/** Decimal string for an input: '5000.0000' → '5000', '12.5000' → '12.5', '10' → '10'. */
export const trimZeros = (v: string | null | undefined) => (v == null ? '' : v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);

/** A typed decimal that the API will accept: digits with at most one point. */
export const isDecimal = (v: string) => /^\d+(\.\d+)?$/.test(v.trim());
/** Strictly above zero. */
export const isPositive = (v: string) => isDecimal(v) && !/^0+(\.0+)?$/.test(v.trim());
