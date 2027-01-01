import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { Banner, useToast } from '../../components/ui';
import { canEdit, type Scope } from '../../lib/scope';
import { plain, unitLabel } from '../../lib/format';

export const UNITS = ['g', 'kg', 'mg', 'oz', 'lb', 'ml', 'l', 'cl', 'tsp', 'tbsp', 'cup', 'pc', 'each', 'portion', 'item', 'dozen'];

/** The set categories (the same list the client picks from at onboarding). Anything else is an "Other" in the consultant's words. */
export const INGREDIENT_CATEGORIES = [
  'Meat and Poultry', 'Fish and Seafood', 'Vegetables', 'Fruits', 'Grains and Cereals', 'Flour and Baking Ingredients',
  'Dairy and Eggs', 'Oils and Fats', 'Seasonings and Spices', 'Sauces and Condiments', 'Beverages', 'Other',
];

/** The set product categories (the same list the client picks from at onboarding). */
export const RECIPE_CATEGORIES = [
  'Main Meals', 'Rice Dishes', 'Soups and Stews', 'Pasta and Noodles', 'Snacks and Small Chops', 'Pastries and Baked Products',
  'Sandwiches and Wraps', 'Pizza', 'Burgers', 'Beverages', 'Desserts', 'Other',
];
/** "Other" gathers every category that is not one of the set names. */
export const inCategory = (value: string | null, picked: string, set: string[]) =>
  !picked || (picked === 'none' ? !value : picked === 'Other' ? !!value && (value === 'Other' || !set.includes(value)) : value === picked);

type Dimension = 'weight' | 'volume' | 'count';
const DIMENSIONS: Record<string, Dimension> = {
  mg: 'weight', g: 'weight', kg: 'weight', oz: 'weight', lb: 'weight', ml: 'volume', cl: 'volume', l: 'volume', tsp: 'volume', tbsp: 'volume', cup: 'volume',
  pc: 'count', each: 'count', portion: 'count', item: 'count', dozen: 'count', piece: 'count', pieces: 'count',
};
/** What a unit measures, or null for a pack: a carton, a tin, a bag. */
export const dimensionOf = (u: string): Dimension | null => DIMENSIONS[u.trim().toLowerCase()] ?? null;

const PLURAL: Record<string, string> = { box: 'boxes', pc: 'pieces', loaf: 'loaves', bunch: 'bunches', dozen: 'dozen' };
/** A unit as read in a sentence or a cell: "4 containers", "20 L", "1 piece". */
export function unitName(u: string | null | undefined, qty?: string | null): string {
  if (!u) return '';
  const d = dimensionOf(u);
  if (d === 'weight' || d === 'volume') return unitLabel(u);
  const many = qty !== undefined && qty !== null && Number(qty) !== 1;
  return many ? PLURAL[u] ?? (u.endsWith('s') ? u : `${u}s`) : u === 'pc' ? 'piece' : u;
}
export const measured = (qty: string | null | undefined, u: string | null | undefined) => (qty == null ? '—' : `${plain(qty, 3)} ${unitName(u, qty)}`);

export type PackLevel = { qty: string; unit: string };
/** "4 containers × 5 L" for what one carton holds. */
export const packText = (levels: PackLevel[] | null | undefined) => (levels ?? []).map((l) => measured(l.qty, l.unit)).join(' × ');

/** Units a recipe line can use for an ingredient beside the built-in ones: its pack, at every level. */
export const packUnits = (i: Ingredient | undefined): string[] => {
  if (!i) return [];
  const names = [i.custom_unit, ...(i.pack_levels?.length ? [i.bought_unit, ...i.pack_levels.slice(0, -1).map((l) => l.unit)] : [])];
  return [...new Set(names.filter((n): n is string => !!n && dimensionOf(n) === null).map((n) => n.toLowerCase()))];
};

/** The value once it has stopped changing for `ms`, so typing does not send a request per key. */
export function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/** Why an ingredient has no cost, in words a person can act on; null when it has one. */
export function costProblem(i: Pick<Ingredient, 'usable_unit_cost' | 'calc_errors'> & { stale?: boolean }): string | null {
  if (i.usable_unit_cost !== null && !i.stale) return null;
  const e = i.calc_errors?.[0];
  if (e?.code === 'INCOMPATIBLE_UNITS') return /density/.test(e.message) ? 'Needs a density to convert' : 'Needs the weight or volume of one piece to convert';
  return e?.message ?? 'Not calculated yet';
}

export type CostingMethod = 'standard' | 'yield_adjusted' | 'direct_usable';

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
  /** What was bought: purchase_qty of bought_unit, each holding pack_levels (from the outside in). */
  bought_unit: string | null;
  pack_levels: PackLevel[] | null;
  /** What one piece weighs or holds, for this ingredient only. */
  piece_qty: string | null;
  piece_unit: string | null;
  /** A weighed yield: usable out of original. */
  yield_original_qty: string | null;
  yield_usable_qty: string | null;
  yield_unit: string | null;
  /** The usable part of the current purchase, in the standard unit. */
  usable_std_qty: string | null;
  /** When its price, purchase or yield last changed. In the list only. */
  last_costed_at?: string | null;
  archived_at?: string | null;
  merged_into_id?: string | null;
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
  /** Tied to an entry of the client's onboarding, which is where it is changed. */
  from_onboarding?: boolean;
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
  /** What is sold is counted in output_unit; what the batch makes, in production_unit. */
  output_unit: string;
  production_unit: string;
  batch_unit: string | null;
  production_batch_size: string | null;
  portion_qty: string | null;
  portion_unit: string | null;
  portion_size: string | null;
  updated_at: string;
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
  /** Tied to an entry of the client's onboarding, which is where it is changed. */
  from_onboarding?: boolean;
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

/** The product costing sheet, as the API works it out. The live preview of an unsaved recipe is the same thing. */
export type CostingSheet = {
  product: { id: string; name: string; business: { id: string; name: string }; category: string | null; currentSellingPrice: string | null };
  recipe: { status: 'draft' | 'approved'; versionNo: number; changedSinceApproval: boolean; updatedAt: string; batchSize: string | null; batchUnit: string | null; productionBatchSize: string | null; scalingFactor: string | null };
  ingredients: {
    id: string; ingredientId: string; name: string; qty: string; unit: string; standardUnit: string; effectiveUnitCost: string | null; costPerRecipeUnit: string | null;
    yieldPct: string | null; yieldMethod: string | null; cost: string | null; error: string | null; scaledQty: string | null; scaledCost: string | null;
  }[];
  output: {
    production: { qty: string; unit: string } | null; saleable: { qty: string; unit: string } | null; unit: string;
    portion: { qty: string; unit: string } | null; portionText: string | null; theoreticalPortions: string | null; problem: string | null;
  };
  ingredientCost: { batch: string | null; perSaleableUnit: string | null; perPortion: string | null };
  scaled: { ingredientCost: string | null; otherDirectCost: string; directCost: string | null; production: string | null; saleable: string | null; directCosts: { kind: string; description: string; qty: string; cost: string }[] } | null;
  currentPriceCheck: { price: string; afterIngredients: string; ingredientPct: string | null } | null;
  otherCosts: {
    items: { id: string; kind: 'packaging' | 'labour' | 'other'; description: string; qty: string; unitCost: string; cost: string; fromPackagingList: boolean }[];
    perUnit: { packaging: string | null; labour: string | null; other: string | null };
    packaging: string; labour: string; other: string; batchDirectCost: string | null; directCostPerUnit: string | null;
    overheadRate: string | null; overheadPerUnit: string | null; totalCostPerUnit: string | null;
  };
  approved: {
    versionNo: number; approvedAt: string; ingredientCost: string | null; ingredientCostPerUnit: string | null; directCostPerUnit: string | null;
    ingredients: { ingredientId: string; name: string; qty: string; unit: string; unitCost: string | null; standardUnit: string | null; cost: string | null }[];
  } | null;
  errors: { code: string; message: string }[] | null;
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

/** Where the team adds or changes a record: the section of the client's onboarding it comes from. */
export const onboardingPath = (businessId: string, section: string) => `/staff/businesses/${businessId}/onboarding?edit=${section}`;

/**
 * The costing modules read a business's information from its onboarding; they do not take it a
 * second time. This is the way from a module to the section where a record is added or changed.
 */
export function OnboardingSource({ scope, section, what, add = 'Add or edit in onboarding' }: { scope: Scope; section: string; what: string; add?: string }) {
  if (scope.kind !== 'staff') return null;
  return (
    <div className="source-note">
      <span>{what} come from the client’s onboarding. Add or change one there and it is updated here.</span>
      <Link className="btn secondary small" to={onboardingPath(scope.businessId, section)}>{add}</Link>
    </div>
  );
}
export const FromOnboarding = () => <span className="badge info" title="This record comes from the client’s onboarding. Change it there.">From onboarding</span>;

/** A saved record's full details, opened under its row in a list. */
export function RecordDetails({ items, children }: { items: [label: string, value: ReactNode][]; children?: ReactNode }) {
  return (
    <div className="record-details">
      <dl className="kv">
        {items.map(([label, value]) => <div key={label} style={{ display: 'contents' }}><dt>{label}</dt><dd>{value === null || value === undefined || value === '' ? <span className="muted">Not given</span> : value}</dd></div>)}
      </dl>
      {children}
    </div>
  );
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
