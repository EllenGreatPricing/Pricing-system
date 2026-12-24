import { D, convertUnit, unitDimension } from '@egf/engine';

/**
 * The onboarding form: its sections, fields, choices and guidance notes, the checks a section
 * must pass before it can be submitted, and how each answer is read when it is carried into
 * the workspace. The browser draws the form from this definition, so the two cannot drift.
 *
 * Phase 1 (business profile, ingredients, ingredient yield, packaging) is as Ellen Great
 * Consulting specified it. The three sections after those are still the provisional ones and
 * will be replaced as the later phases are specified.
 */
export type Choice = { value: string; label: string };
export type Col = {
  key: string; label: string;
  /** `ref` picks one of the rows the client entered in another section. */
  type?: 'text' | 'number' | 'month' | 'textarea' | 'select' | 'ref';
  options?: Choice[];
  /** The choices end with "Other", which opens a box for the client's own entry (kept in `<key>Other`). */
  other?: boolean;
  from?: { section: string; field: string; column: string };
  hint?: string; required?: boolean;
  /** A number that must be above zero. */
  positive?: boolean;
  /** An amount in the business's costing currency: the label is shown with its symbol. */
  money?: boolean;
  /** No two rows may give the same answer here. */
  unique?: boolean;
  /** Asked only when another answer in the same row is one of these. */
  when?: { key: string; in: string[] };
};
export type FormField = {
  key: string; label: string;
  type: 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'region' | 'list';
  options?: Choice[]; other?: boolean;
  /** When "Other" is a pick from a longer list (every currency) instead of free text. */
  otherOptions?: Choice[];
  searchable?: boolean; hint?: string; required?: boolean;
  /** `region`: the field holding the country whose states or regions are offered. */
  countryKey?: string;
  columns?: Col[];
  /** `items`: one entry at a time in a form with notes, listed below. Otherwise a plain table. */
  layout?: 'items';
  itemName?: string;
  /** Columns shown in the list of entries. */
  summary?: string[];
};
export type Form = { section: string; title: string; intro: string; note?: string; fields: FormField[] };

export const OTHER = 'Other';
const choices = (labels: string[]): Choice[] => labels.map((l) => ({ value: l, label: l }));

// ── Choices ────────────────────────────────────────────────────────────────
const BUSINESS_TYPES = [
  'Restaurant', 'Café / Coffee Shop', 'Quick Service Restaurant (QSR)', 'Fast Food Business', 'Bakery / Pastry Business',
  'Catering Business', 'Cloud Kitchen', 'Food Truck / Mobile Food Business', 'Food Production / Manufacturing',
  'Meal Preparation Business', 'Snacks and Small Chops Business', 'Juice / Beverage Business', 'Dessert / Ice Cream Business',
  'Food Retail Business', OTHER,
];
const OPERATING_MODELS = [
  'Dine-in', 'Takeaway', 'Delivery', 'Online Orders', 'Pre-orders', 'Catering / Events', 'Wholesale / Bulk Supply',
  'Retail Sales', 'Food Production for Distribution', OTHER,
];
const CURRENCIES: Choice[] = [
  { value: 'NGN', label: 'Nigerian Naira (NGN / ₦)' }, { value: 'USD', label: 'United States Dollar (USD / $)' },
  { value: 'GBP', label: 'British Pound Sterling (GBP / £)' }, { value: 'EUR', label: 'Euro (EUR / €)' },
  { value: 'GHS', label: 'Ghanaian Cedi (GHS)' }, { value: 'XOF', label: 'CFA Franc BCEAO (XOF)' },
  { value: 'XAF', label: 'CFA Franc BEAC (XAF)' }, { value: 'ZAR', label: 'South African Rand (ZAR)' },
  { value: 'KES', label: 'Kenyan Shilling (KES)' }, { value: 'CAD', label: 'Canadian Dollar (CAD)' },
  { value: 'AUD', label: 'Australian Dollar (AUD)' }, { value: OTHER, label: OTHER },
];
const INGREDIENT_CATEGORIES = [
  'Meat and Poultry', 'Fish and Seafood', 'Vegetables', 'Fruits', 'Grains and Cereals', 'Flour and Baking Ingredients',
  'Dairy and Eggs', 'Oils and Fats', 'Seasonings and Spices', 'Sauces and Condiments', 'Beverages', OTHER,
];
const PURCHASE_UNITS = [
  'Kilogram (kg)', 'Gram (g)', 'Litre (L)', 'Millilitre (ml)', 'Piece', 'Pack', 'Sachet', 'Bottle', 'Carton', 'Bag', 'Tin', OTHER,
];
/** The units a quantity can be measured in: what a pack holds, and both sides of a yield. */
const MEASURES = ['Kilogram (kg)', 'Gram (g)', 'Litre (L)', 'Millilitre (ml)', 'Piece'];
const UNIT_CODE: Record<string, string> = { 'Kilogram (kg)': 'kg', 'Gram (g)': 'g', 'Litre (L)': 'l', 'Millilitre (ml)': 'ml', Piece: 'pc' };
const PACKAGING_CATEGORIES = [
  'Food Containers', 'Takeaway Packs', 'Paper Bags', 'Nylon Bags', 'Disposable Plates', 'Cups', 'Bottles', 'Straws',
  'Foil Containers', 'Pizza Boxes', 'Sachets', 'Sealing Materials', OTHER,
];
const PACKAGING_UNITS = ['Piece', 'Pack', 'Carton', 'Roll', 'Bag', 'Bundle', 'Box', OTHER];
export const YIELD = {
  actual: 'Actual usable quantity available',
  unavailable: 'Yield information not currently available',
  notApplicable: 'Not applicable',
} as const;

// Countries (ISO 3166-1) and, for the countries most clients trade in, their states or regions.
// Any other country takes the state or region as typed text.
const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ ' +
  'DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ ' +
  'OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
  'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');
const regionName = new Intl.DisplayNames(['en'], { type: 'region' });
export const COUNTRIES: Choice[] = COUNTRY_CODES.map((c) => ({ value: c, label: regionName.of(c) ?? c })).sort((a, b) => a.label.localeCompare(b.label));
export const countryName = (code: string | null | undefined) => COUNTRIES.find((c) => c.value === code)?.label ?? null;
export const REGIONS: Record<string, string[]> = {
  NG: ['Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno', 'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu',
    'Federal Capital Territory', 'Gombe', 'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos', 'Nasarawa', 'Niger', 'Ogun',
    'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto', 'Taraba', 'Yobe', 'Zamfara'],
  GH: ['Ahafo', 'Ashanti', 'Bono', 'Bono East', 'Central', 'Eastern', 'Greater Accra', 'North East', 'Northern', 'Oti', 'Savannah', 'Upper East',
    'Upper West', 'Volta', 'Western', 'Western North'],
  KE: ['Baringo', 'Bomet', 'Bungoma', 'Busia', 'Elgeyo-Marakwet', 'Embu', 'Garissa', 'Homa Bay', 'Isiolo', 'Kajiado', 'Kakamega', 'Kericho', 'Kiambu',
    'Kilifi', 'Kirinyaga', 'Kisii', 'Kisumu', 'Kitui', 'Kwale', 'Laikipia', 'Lamu', 'Machakos', 'Makueni', 'Mandera', 'Marsabit', 'Meru', 'Migori',
    'Mombasa', 'Murang’a', 'Nairobi', 'Nakuru', 'Nandi', 'Narok', 'Nyamira', 'Nyandarua', 'Nyeri', 'Samburu', 'Siaya', 'Taita-Taveta', 'Tana River',
    'Tharaka-Nithi', 'Trans Nzoia', 'Turkana', 'Uasin Gishu', 'Vihiga', 'Wajir', 'West Pokot'],
  ZA: ['Eastern Cape', 'Free State', 'Gauteng', 'KwaZulu-Natal', 'Limpopo', 'Mpumalanga', 'North West', 'Northern Cape', 'Western Cape'],
  GB: ['England', 'Northern Ireland', 'Scotland', 'Wales'],
  US: ['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware', 'District of Columbia', 'Florida', 'Georgia',
    'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland', 'Massachusetts', 'Michigan', 'Minnesota',
    'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire', 'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota',
    'Ohio', 'Oklahoma', 'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont', 'Virginia',
    'Washington', 'West Virginia', 'Wisconsin', 'Wyoming'],
  CA: ['Alberta', 'British Columbia', 'Manitoba', 'New Brunswick', 'Newfoundland and Labrador', 'Northwest Territories', 'Nova Scotia', 'Nunavut',
    'Ontario', 'Prince Edward Island', 'Quebec', 'Saskatchewan', 'Yukon'],
  AU: ['Australian Capital Territory', 'New South Wales', 'Northern Territory', 'Queensland', 'South Australia', 'Tasmania', 'Victoria', 'Western Australia'],
};

const KNOWN_CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
const currencyName = new Intl.DisplayNames(['en'], { type: 'currency' });
const ALL_CURRENCIES: Choice[] = [...KNOWN_CURRENCIES]
  .map((c) => ({ value: c, label: `${currencyName.of(c) ?? c} (${c})` }))
  .sort((a, b) => a.label.localeCompare(b.label));

// ── The form ───────────────────────────────────────────────────────────────
export const ONBOARDING_FORMS: Form[] = [
  {
    section: 'business_profile', title: 'Business profile',
    intro: 'Tell us about the business. Anything we already hold is shown here, so you only add what is missing.',
    fields: [
      { key: 'businessType', label: 'Business type / category', type: 'select', searchable: true, other: true, required: true, options: choices(BUSINESS_TYPES),
        hint: 'Choose the one that describes the business best. Pick Other if none fits.' },
      { key: 'operatingModels', label: 'Business operating model', type: 'multiselect', other: true, required: true, options: choices(OPERATING_MODELS),
        hint: 'Select every way the business sells.' },
      { key: 'country', label: 'Country', type: 'select', searchable: true, required: true, options: COUNTRIES, hint: 'The country the business operates in.' },
      { key: 'region', label: 'State / Region', type: 'region', countryKey: 'country', required: true },
      { key: 'city', label: 'City / Town', type: 'text', required: true },
      { key: 'address', label: 'Business address', type: 'textarea', required: true, hint: 'The street address the business trades from.' },
      { key: 'currency', label: 'Costing currency', type: 'select', searchable: true, other: true, required: true, options: CURRENCIES, otherOptions: ALL_CURRENCIES,
        hint: 'The currency your costs and selling prices are recorded in. This is separate from the currency used to pay for the service.' },
    ],
  },
  {
    section: 'ingredients', title: 'Ingredient information',
    intro: 'List the ingredients you currently purchase and use, as you buy them today. Add them one at a time; each one is saved as you go.',
    fields: [{
      key: 'ingredients', label: 'Ingredients', type: 'list', layout: 'items', itemName: 'ingredient', required: true,
      summary: ['name', 'category', 'purchaseQty', 'packSizeQty', 'price'],
      columns: [
        { key: 'name', label: 'Ingredient name', required: true, unique: true, hint: 'Enter the name by which the ingredient is normally identified or purchased.' },
        { key: 'category', label: 'Ingredient category', type: 'select', options: choices(INGREDIENT_CATEGORIES), other: true, required: true,
          hint: 'Select the category that best describes the ingredient.' },
        { key: 'purchaseQty', label: 'Purchase quantity', type: 'number', positive: true, required: true,
          hint: 'Enter the quantity normally purchased at a time, for example, 5, 10 or 25.' },
        { key: 'purchaseUnit', label: 'Purchase unit', type: 'select', options: choices(PURCHASE_UNITS), other: true, required: true,
          hint: 'Select the unit in which the ingredient is normally purchased.' },
        { key: 'packSizeQty', label: 'Pack size', type: 'number', positive: true,
          hint: 'Where applicable, indicate the quantity contained in the pack, carton, bottle or container.' },
        { key: 'packSizeUnit', label: 'Pack size unit', type: 'select', options: choices(MEASURES),
          hint: 'The unit the pack size is measured in, for example 25 kg or 750 ml.' },
        { key: 'price', label: 'Current purchase price', type: 'number', money: true, required: true,
          hint: 'Enter the current price paid for the specified quantity or pack.' },
      ],
    }],
  },
  {
    section: 'ingredient_yield', title: 'Ingredient yield information',
    intro: 'Only for ingredients that lose weight or quantity when they are prepared. If none of yours do, submit this section with nothing added.',
    note: 'Some ingredients lose part of their weight or quantity during cleaning, trimming, peeling or preparation. This information is only required where applicable. You do not need to complete this section for every ingredient.',
    fields: [{
      key: 'yields', label: 'Yield information', type: 'list', layout: 'items', itemName: 'yield entry',
      summary: ['ingredient', 'response', 'originalQty', 'usableQty'],
      columns: [
        { key: 'ingredient', label: 'Ingredient name', type: 'ref', from: { section: 'ingredients', field: 'ingredients', column: 'name' }, required: true, unique: true,
          hint: 'Select the ingredient for which you are providing yield information.' },
        { key: 'response', label: 'What you can tell us', type: 'select', required: true, options: choices([YIELD.actual, YIELD.unavailable, YIELD.notApplicable]),
          hint: 'If you do not have the figures, say so and we will follow up. You never need to work out a percentage.' },
        { key: 'originalQty', label: 'Original purchase quantity', type: 'number', positive: true, required: true, when: { key: 'response', in: [YIELD.actual] },
          hint: 'Enter the quantity before cleaning, trimming, peeling or preparation.' },
        { key: 'originalUnit', label: 'Original measurement unit', type: 'select', options: choices(MEASURES), required: true, when: { key: 'response', in: [YIELD.actual] },
          hint: 'Select the unit used for the original quantity.' },
        { key: 'usableQty', label: 'Usable quantity', type: 'number', positive: true, required: true, when: { key: 'response', in: [YIELD.actual] },
          hint: 'Enter the quantity remaining after cleaning, trimming, peeling or preparation, if known.' },
        { key: 'usableUnit', label: 'Usable measurement unit', type: 'select', options: choices(MEASURES), required: true, when: { key: 'response', in: [YIELD.actual] },
          hint: 'Select the unit used for the usable quantity.' },
        { key: 'notes', label: 'Notes', type: 'textarea',
          hint: 'Only where necessary. Please do not describe how the ingredient is prepared: we do not need your methods or recipes.' },
      ],
    }],
  },
  {
    section: 'packaging', title: 'Packaging information',
    intro: 'List the packaging you buy: containers, bags, cups and the like. Packaging is kept apart from ingredients. If you use none, submit this section with nothing added.',
    fields: [{
      key: 'items', label: 'Packaging items', type: 'list', layout: 'items', itemName: 'packaging item',
      summary: ['name', 'category', 'purchaseQty', 'unitsInPurchase', 'price'],
      columns: [
        { key: 'name', label: 'Packaging item name', required: true, unique: true, hint: 'Enter the name you normally use for the item, for example 750 ml takeaway bowl.' },
        { key: 'category', label: 'Packaging category', type: 'select', options: choices(PACKAGING_CATEGORIES), other: true, required: true,
          hint: 'Select the category that best describes the item.' },
        { key: 'purchaseQty', label: 'Purchase quantity', type: 'number', positive: true, required: true,
          hint: 'Enter how many packs, cartons or rolls you normally buy at a time, for example 1, 2 or 10.' },
        { key: 'purchaseUnit', label: 'Purchase unit', type: 'select', options: choices(PACKAGING_UNITS), other: true, required: true,
          hint: 'Select how the item is sold to you.' },
        { key: 'packSize', label: 'Pack size', type: 'number', positive: true,
          hint: 'Where applicable, the number of pieces in one pack, carton or roll.' },
        { key: 'price', label: 'Current purchase price', type: 'number', money: true, required: true,
          hint: 'Enter the current price paid for the purchase quantity above.' },
        { key: 'unitsInPurchase', label: 'Number of units contained in purchase', type: 'number', positive: true, required: true,
          hint: 'The total number of individual pieces you get for that price, for example 2 cartons of 500 is 1000.' },
        { key: 'usedQty', label: 'Quantity used per product or batch', type: 'number', positive: true,
          hint: 'How many pieces one product, or one batch, normally uses.' },
        { key: 'usedPer', label: 'That quantity is used per', type: 'select', options: choices(['Product', 'Batch']),
          hint: 'Say whether the quantity above is for one product or for one batch.' },
      ],
    }],
  },
  // ── Still provisional: to be replaced when the later onboarding phases are specified ──
  {
    section: 'menu_products', title: 'Menu and products', intro: 'List everything you sell, with today’s selling price.',
    fields: [{ key: 'products', label: 'Products', type: 'list', required: true, columns: [
      { key: 'name', label: 'Product' }, { key: 'category', label: 'Category' },
      { key: 'portionSize', label: 'Portion size' }, { key: 'currentPrice', label: 'Selling price', type: 'number', money: true },
    ] }],
  },
  {
    section: 'operating_costs', title: 'Operating costs', intro: 'Regular costs that are not ingredients: rent, power, salaries, fuel.',
    fields: [{ key: 'expenses', label: 'Monthly costs', type: 'list', required: true, columns: [
      { key: 'description', label: 'Cost' }, { key: 'category', label: 'Category' }, { key: 'monthlyAmount', label: 'Per month', type: 'number', money: true },
    ] }],
  },
  {
    section: 'sales_history', title: 'Sales history', intro: 'The last three months are enough to start.',
    fields: [
      { key: 'monthlyRevenue', label: 'Revenue by month', type: 'list', required: true, columns: [{ key: 'month', label: 'Month', type: 'month' }, { key: 'revenue', label: 'Revenue', type: 'number', money: true }] },
      { key: 'productSales', label: 'Sales by product', type: 'list', hint: 'Units sold and the money taken for each product in a month. These carry over into the sales analysis.', columns: [
        { key: 'product', label: 'Product' }, { key: 'month', label: 'Month', type: 'month' },
        { key: 'qtySold', label: 'Units sold', type: 'number' }, { key: 'revenue', label: 'Revenue', type: 'number', money: true },
      ] },
    ],
  },
];
export const SECTIONS = ONBOARDING_FORMS.map((f) => f.section) as [string, ...string[]];

// ── Reading answers ────────────────────────────────────────────────────────
type Answers = Record<string, unknown>;
const NUMBER = /^\d+(\.\d+)?$/;
const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const filled = (v: unknown) => (Array.isArray(v) ? v.length > 0 : text(v) !== '');
/** A typed figure as a plain decimal ("2,000" reads as 2000), or null when it is not one. */
export const amount = (v: unknown) => {
  const t = text(v).replace(/,/g, '');
  return NUMBER.test(t) ? t : null;
};
/** The answer to a choice: the choice itself, or what the client typed after picking "Other". */
export const chosen = (row: Answers, key: string) => (text(row[key]) === OTHER ? text(row[`${key}Other`]) : text(row[key]));
const rowsOf = (v: unknown) => (Array.isArray(v) ? v : []).filter((r): r is Answers => !!r && typeof r === 'object' && !Array.isArray(r));
const asked = (c: Col, row: Answers) => !c.when || c.when.in.includes(text(row[c.when.key]));

/** What is wrong with one choice, if anything. */
function choiceProblem(def: Pick<FormField, 'label' | 'options' | 'other' | 'otherOptions'>, row: Answers, key: string): string | null {
  const v = text(row[key]);
  if (!v) return null;
  if (v === OTHER && def.other) {
    const own = text(row[`${key}Other`]);
    if (!own) return `${def.label}: say what "Other" is`;
    if (def.otherOptions && !def.otherOptions.some((o) => o.value === own)) return `${def.label}: choose one from the list`;
    return null;
  }
  // A select that allows "Other" also keeps an answer typed before the choices existed.
  if (!def.other && def.options && !def.options.some((o) => o.value === v)) return `${def.label}: choose one from the list`;
  return null;
}

/**
 * What stops a section from being submitted: required answers left empty, figures that are not
 * numbers, choices that are not on the list. A file attached to the section stands in for a
 * required list (a client may send a spreadsheet instead of typing), but not for the plain
 * answers. Returns field -> message.
 */
export function submissionProblems(section: string, payload: Answers, hasDocument: boolean): Record<string, string> {
  const form = ONBOARDING_FORMS.find((f) => f.section === section)!;
  const problems: Record<string, string> = {};
  for (const f of form.fields) {
    const v = payload[f.key];
    if (f.type === 'multiselect') {
      const picked = Array.isArray(v) ? v.map(text).filter(Boolean) : [];
      if (f.required && !picked.length) problems[f.key] = `${f.label} is required`;
      else if (picked.some((p) => !f.options!.some((o) => o.value === p))) problems[f.key] = `${f.label}: choose from the list`;
      else if (picked.includes(OTHER) && !text(payload[`${f.key}Other`])) problems[f.key] = `${f.label}: say what "Other" is`;
      continue;
    }
    if (f.type !== 'list') {
      if (f.required && !filled(v)) problems[f.key] = `${f.label} is required`;
      else if (f.type === 'number' && filled(v) && amount(v) === null) problems[f.key] = `${f.label} must be a number`;
      else if (f.type === 'select') { const p = choiceProblem(f, payload, f.key); if (p) problems[f.key] = p; }
      continue;
    }
    const cols = f.columns!;
    const used = rowsOf(v).filter((r) => cols.some((c) => filled(r[c.key])));
    const seen = new Map<string, Set<string>>();
    for (const [i, r] of used.entries()) {
      const where = `${f.label}, row ${i + 1}`;
      // The first column names the row; a section's own required columns follow.
      const missing = cols.find((c, j) => (j === 0 || c.required) && asked(c, r) && !filled(r[c.key]));
      if (missing) { problems[f.key] = `${where}: ${missing.label} is missing`; break; }
      const bad = cols.find((c) => c.type === 'number' && asked(c, r) && filled(r[c.key]) && amount(r[c.key]) === null);
      if (bad) { problems[f.key] = `${where}: ${bad.label} must be a number`; break; }
      const zero = cols.find((c) => c.positive && asked(c, r) && filled(r[c.key]) && Number(amount(r[c.key])) <= 0);
      if (zero) { problems[f.key] = `${where}: ${zero.label} must be above 0`; break; }
      const choice = cols.filter((c) => c.type === 'select' && asked(c, r)).map((c) => choiceProblem(c, r, c.key)).find(Boolean);
      if (choice) { problems[f.key] = `${where}: ${choice}`; break; }
      const twice = cols.find((c) => {
        if (!c.unique) return false;
        const k = text(r[c.key]).toLowerCase();
        const set = seen.get(c.key) ?? seen.set(c.key, new Set()).get(c.key)!;
        if (set.has(k)) return true;
        set.add(k);
        return false;
      });
      if (twice) { problems[f.key] = `${where}: "${text(r[twice.key])}" is listed more than once`; break; }
    }
    if (!problems[f.key] && section === 'ingredient_yield') {
      const wrong = used.map((r) => planYield(r)).find((p) => p.problem && p.response === 'actual');
      if (wrong) problems[f.key] = `${wrong.ingredient}: ${wrong.problem}`;
    }
    if (f.required && !used.length && !hasDocument && !problems[f.key]) problems[f.key] = `Add at least one row to ${f.label}, or attach a file to this section`;
  }
  return problems;
}

// ── Carrying answers into the workspace ────────────────────────────────────
const BASE = { weight: 'g', volume: 'ml', count: 'pc' } as const;
const CUSTOM_UNIT_NAME = /^[A-Za-z][A-Za-z0-9 -]{0,19}$/;

export type IngredientInput = {
  name: string; category: string | null; purchaseQty: string; purchaseUnit: string; packCount: string; qtyPerPack: string; standardUnit: string;
  price: string; customUnit?: string; customUnitQty?: string; customUnitContent?: string; supplier?: string | null; notes: string;
};

/**
 * One row of the ingredient list as an ingredient record, or why it cannot become one yet.
 * Bought by weight, volume or the piece, the quantity is the amount bought. Bought by the pack
 * (bag, carton, tin, or the client's own unit), the pack size says what one pack holds, and
 * without it the ingredient cannot be costed, so it is left for staff instead of guessed.
 */
export function planIngredient(raw: Answers): { name: string; input?: IngredientInput; problem?: string } {
  const row = { ...raw };
  // An answer saved under the earlier form: pack size typed as "25 kg".
  const legacy = /^(\d+(?:\.\d+)?)\s*([a-zA-Z]+)$/.exec(text(row.packSize));
  if (legacy && !filled(row.purchaseQty)) {
    const label = Object.keys(UNIT_CODE).find((l) => UNIT_CODE[l] === legacy[2]!.toLowerCase());
    if (label) { row.purchaseQty = legacy[1]; row.purchaseUnit = label; }
  }
  const name = text(row.name);
  const qty = amount(row.purchaseQty);
  const price = amount(row.price);
  const unit = chosen(row, 'purchaseUnit');
  const code = UNIT_CODE[unit];
  const packQty = amount(row.packSizeQty);
  const packCode = UNIT_CODE[text(row.packSizeUnit)];
  if (qty === null || Number(qty) <= 0) return { name, problem: 'The purchase quantity is missing or not a number' };
  if (price === null) return { name, problem: 'The purchase price is missing or not a number' };
  if (!unit) return { name, problem: 'The purchase unit is missing' };
  const common = { name: name.slice(0, 200), category: chosen(row, 'category').slice(0, 100) || null, price, supplier: text(row.supplier).slice(0, 200) || null };
  const holds = packQty !== null && Number(packQty) > 0 && packCode ? { qty: packQty, code: packCode } : null;

  if (code && code !== 'pc') {
    // 25 kg, 20 L: the quantity is the amount bought. A pack size is kept as a note only.
    const note = holds ? `From onboarding. Pack size given: ${holds.qty} ${holds.code}.` : 'From onboarding';
    return { name, input: { ...common, purchaseQty: qty, purchaseUnit: code, packCount: '1', qtyPerPack: qty, standardUnit: BASE[unitDimension(code)!], notes: note } };
  }
  if (holds) {
    // 2 bags of 25 kg, or 12 pieces of 400 g: so many packs, each holding the pack size.
    const own = !code && CUSTOM_UNIT_NAME.test(unit) && unitDimension(unit) === null
      ? { customUnit: unit.toLowerCase(), customUnitQty: holds.qty, customUnitContent: holds.code } : {};
    return { name, input: { ...common, ...own, purchaseQty: qty, purchaseUnit: holds.code, packCount: qty, qtyPerPack: holds.qty, standardUnit: BASE[unitDimension(holds.code)!],
      notes: `From onboarding. Bought as ${qty} ${unit.toLowerCase()}.` } };
  }
  if (code === 'pc') return { name, input: { ...common, purchaseQty: qty, purchaseUnit: 'pc', packCount: '1', qtyPerPack: qty, standardUnit: 'pc', notes: 'From onboarding' } };
  return { name, problem: `Bought by the ${unit.toLowerCase()} with no pack size: what one ${unit.toLowerCase()} holds is needed before it can be costed` };
}

/**
 * One row of the yield list. `actual` carries the yield worked out from the two quantities
 * (the client never calculates it). `unavailable`, or an `actual` that cannot be used as it
 * stands, is for the team to decide: measure it, or use an estimate.
 */
export function planYield(row: Answers): { ingredient: string; response: 'actual' | 'unavailable' | 'not_applicable' | null; yieldPct?: string; problem?: string; notes: string } {
  const ingredient = text(row.ingredient);
  const notes = text(row.notes).slice(0, 1000);
  const response = text(row.response);
  if (response === YIELD.unavailable) return { ingredient, response: 'unavailable', notes };
  if (response === YIELD.notApplicable) return { ingredient, response: 'not_applicable', notes };
  if (response !== YIELD.actual) return { ingredient, response: null, notes };
  const original = amount(row.originalQty);
  const usable = amount(row.usableQty);
  const from = UNIT_CODE[text(row.originalUnit)];
  const to = UNIT_CODE[text(row.usableUnit)];
  if (original === null || usable === null || Number(original) <= 0 || Number(usable) <= 0 || !from || !to) {
    return { ingredient, response: 'actual', notes, problem: 'The original and usable quantities and their units are needed' };
  }
  const same = convertUnit(usable, to, from);
  if (!same.ok) return { ingredient, response: 'actual', notes, problem: `The original quantity is in ${text(row.originalUnit)} and the usable quantity in ${text(row.usableUnit)}, which cannot be compared` };
  const pct = same.value.div(new D(original)).times(100);
  if (pct.gt(100)) return { ingredient, response: 'actual', notes, problem: 'The usable quantity cannot be more than the original quantity' };
  return { ingredient, response: 'actual', notes, yieldPct: pct.toDecimalPlaces(4).toString() };
}

export type PackagingInput = {
  name: string; category: string | null; purchaseUnit: string; packCount: string; unitsPerPack: string; price: string;
  usualQty: string | null; usualPer: 'product' | 'batch' | null; notes: string;
};

/** One row of the packaging list as a packaging record: so many bought, holding the stated number of pieces in all. */
export function planPackaging(row: Answers): { name: string; input?: PackagingInput; problem?: string; note?: string } {
  const name = text(row.name);
  const qty = amount(row.purchaseQty);
  const price = amount(row.price);
  const units = amount(row.unitsInPurchase);
  const packSize = amount(row.packSize);
  if (qty === null || Number(qty) <= 0) return { name, problem: 'The purchase quantity is missing or not a number' };
  if (price === null) return { name, problem: 'The purchase price is missing or not a number' };
  if (units === null || Number(units) <= 0) return { name, problem: 'The number of units contained in the purchase is missing' };
  const used = amount(row.usedQty);
  const per = text(row.usedPer).toLowerCase();
  const expected = packSize !== null ? new D(packSize).times(qty) : null;
  return {
    name,
    input: {
      name: name.slice(0, 200), category: chosen(row, 'category').slice(0, 100) || null,
      purchaseUnit: (chosen(row, 'purchaseUnit') || 'pack').toLowerCase().slice(0, 30), packCount: qty,
      unitsPerPack: new D(units).div(qty).toDecimalPlaces(6).toString(), price,
      usualQty: used !== null && Number(used) > 0 ? used : null, usualPer: per === 'product' || per === 'batch' ? per : null,
      notes: 'From onboarding',
    },
    ...(expected && !expected.eq(units)
      ? { note: `${qty} × a pack size of ${packSize} is ${expected.toString()}, but ${units} units were given for the purchase. The cost each uses ${units}.` } : {}),
  };
}

/** The costing currency a profile names, when it is a real currency code. */
export function profileCurrency(payload: Answers): string | null {
  const code = chosen(payload, 'currency').toUpperCase();
  return KNOWN_CURRENCIES.has(code) ? code : null;
}

/** The business profile as it is written onto the business record. */
export function planProfile(payload: Answers) {
  const models = (Array.isArray(payload.operatingModels) ? payload.operatingModels.map(text) : []).filter(Boolean)
    .map((m) => (m === OTHER ? text(payload.operatingModelsOther) : m)).filter(Boolean).map((m) => m.slice(0, 100));
  const country = text(payload.country).toUpperCase();
  return {
    business_type: chosen(payload, 'businessType').slice(0, 100) || null,
    operating_models: [...new Set(models)],
    country: COUNTRIES.some((c) => c.value === country) ? country : null,
    region: text(payload.region).slice(0, 100) || null,
    city: text(payload.city).slice(0, 100) || null,
    address: text(payload.address).slice(0, 500) || null,
    currency: profileCurrency(payload),
  };
}

/** What the business record already holds, as the profile section's starting answers. */
export function profilePrefill(b: { business_type?: string | null; operating_models?: string[] | null; country?: string | null; region?: string | null; city?: string | null; address?: string | null; currency?: string | null }): Answers {
  const pick = (value: string | null | undefined, options: string[]) =>
    !value ? {} : options.includes(value) ? { v: value } : { v: OTHER, other: value };
  const type = pick(b.business_type, BUSINESS_TYPES);
  const models = b.operating_models ?? [];
  const ownModel = models.find((m) => !OPERATING_MODELS.includes(m));
  const cur = !b.currency ? {} : CURRENCIES.some((c) => c.value === b.currency) ? { v: b.currency } : { v: OTHER, other: b.currency };
  return {
    businessType: type.v ?? '', ...(type.other ? { businessTypeOther: type.other } : {}),
    operatingModels: [...models.filter((m) => OPERATING_MODELS.includes(m) && m !== OTHER), ...(ownModel ? [OTHER] : [])], ...(ownModel ? { operatingModelsOther: ownModel } : {}),
    country: b.country ?? '', region: b.region ?? '', city: b.city ?? '', address: b.address ?? '',
    currency: cur.v ?? '', ...(cur.other ? { currencyOther: cur.other } : {}),
  };
}

export type ReviewNote = { item: string; note: string };

/**
 * What the team should look at before validating a section: yields the client could not give
 * (flagged for internal review), and rows that cannot be carried into the workspace as they stand.
 */
export function reviewNotes(section: string, payload: Answers, others: Record<string, Answers | undefined>): ReviewNote[] {
  const notes: ReviewNote[] = [];
  if (section === 'ingredients') {
    for (const r of rowsOf(payload.ingredients)) {
      const p = planIngredient(r);
      if (p.name && p.problem) notes.push({ item: p.name, note: `${p.problem}. Ask the client, or enter it under Ingredients by hand.` });
    }
  }
  if (section === 'ingredient_yield') {
    const listed = new Set(rowsOf(others.ingredients?.ingredients).map((r) => text(r.name).toLowerCase()));
    for (const r of rowsOf(payload.yields)) {
      const p = planYield(r);
      if (!p.ingredient) continue;
      if (!listed.has(p.ingredient.toLowerCase())) notes.push({ item: p.ingredient, note: 'Not in the client’s ingredient list, so this entry has nothing to attach to.' });
      if (p.response === 'unavailable') notes.push({ item: p.ingredient, note: 'The client has no yield figures. For internal review: decide whether to measure the yield or use an estimate.' });
      else if (p.problem) notes.push({ item: p.ingredient, note: `${p.problem}. For internal review.` });
    }
  }
  if (section === 'packaging') {
    for (const r of rowsOf(payload.items)) {
      const p = planPackaging(r);
      if (p.name && (p.problem || p.note)) notes.push({ item: p.name, note: p.problem ?? p.note! });
    }
  }
  if (section === 'business_profile' && filled(payload.currency) && !profileCurrency(payload)) {
    notes.push({ item: 'Costing currency', note: 'Not a recognised currency code, so the business keeps its current costing currency.' });
  }
  return notes;
}
