import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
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
  // Audit (spec 2.4.2): rent and other monthly bills, entered once.
  { value: 'every_month', label: 'Every month' },
  // L17: each is turned into its monthly equivalent (daily ×365÷12, fortnightly ×26÷12).
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Every week' },
  { value: 'fortnightly', label: 'Every two weeks' },
  { value: 'quarterly', label: 'Every quarter' },
  { value: 'annual', label: 'Every year' },
  { value: 'one_off', label: 'One-off, this month' },
] as const;

export const MARGIN_STATUS: Record<string, string> = {
  target_achieved: 'Target margin achieved',
  above_target: 'Margin above target',
  below_target: 'Margin below target',
};

export type Recalculated = { entity: 'ingredients' | 'recipes' | 'pricing'; id: string; ok: boolean; errors?: { code: string; message: string }[] }[];

export type Ingredient = {
  /** Onboarding: the client could not give a yield, so the team still has to decide one. */
  yield_review?: 'needed' | null;
  // H6: the ingredient's own pack unit (tin, bag, carton): one holds custom_unit_qty of custom_unit_content.
  custom_unit?: string | null;
  custom_unit_qty?: string | null;
  custom_unit_content?: string | null;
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
  // M5: the same breakdown at each price; M13: per-batch figures.
  price_assessments?: Partial<Record<'suggested' | 'rounded' | 'current' | 'proposed', Assessment | null>> | null;
  overhead_per_batch?: string | null;
  total_cost_per_batch?: string | null;
  calc_errors: { code: string; message: string }[] | null;
  stale: boolean;
  row_version: number;
};

export type Assessment = {
  price: string; overhead: string; totalCost: string; profit: string; marginPct: string; foodCostPct: string; packagingCostPct: string;
  overheadPct: string; directCostPct: string; totalCostPct: string; status: string; marginStatus: string;
};

/** The approved overhead rate prices use; inputsChanged is the M6 flag. */
export type RateInUse = { id: string; rate: string; assessmentPeriod: string; approvedAt: string; inputsChanged: boolean; inputsChangedAt: string | null } | null;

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
  /** Spec 2.3.4: staff only. Whether direct labour may also be in the overhead expenses. */
  labourCheck?: LabourCheck;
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

export type LabourCheck = {
  status: 'none' | 'clear' | 'warning' | 'confirmed';
  recipeLabour: { id: string; description: string; qty: string; unitCost: string }[];
  overheadLabour: { id: string; description: string; category: string | null; period: string; frequency: string; monthlyAmount: string | null }[];
  confirmation: { by: string; at: string; note: string } | null;
  message: string | null;
};

export type RecipeFull = Recipe & {
  lines: { id: string; ingredient_id: string; ingredient_name: string; qty: string; unit: string; line_cost: string | null }[];
  directCosts: { id: string; kind: 'packaging' | 'labour' | 'other'; description: string; qty: string; unit_cost: string; purchase_qty: string | null; purchase_price: string | null; packaging_item_id?: string | null }[];
  pricing: Pricing | null;
  overheadRate?: RateInUse;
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
  if (scope.kind === 'staff') {
    if (scope.canEdit) return null;
    return <Banner tone="info">You can view these figures but not change them. The Super Admin has turned off “Edit costing and pricing” for your role.</Banner>;
  }
  if (scope.canEdit) return null;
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

/**
 * M8: retire and restore a record (staff only). Retiring takes it out of lists, new reports
 * and counts; nothing is deleted, and restoring brings it back as it was.
 */
export type RetireTable = 'ingredients' | 'recipes' | 'expenses' | 'competitors' | 'packaging_items';
export function useRetire(table: RetireTable, onDone: () => void) {
  const toast = useToast();
  const retire = useMutation({
    mutationFn: (v: { id: string; name: string; reason?: string }) => api(`/v1/${table}/${v.id}/retire`, { body: { reason: v.reason || undefined } }),
    onSuccess: (_d, v) => { toast(`${v.name} retired. Restore it from the retired list at any time.`); onDone(); },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const restore = useMutation({
    mutationFn: (v: { id: string; name: string }) => api(`/v1/${table}/${v.id}/restore`, { method: 'POST' }),
    onSuccess: (_d, v) => { toast(`${v.name} restored`); onDone(); },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  return { retire, restore };
}
