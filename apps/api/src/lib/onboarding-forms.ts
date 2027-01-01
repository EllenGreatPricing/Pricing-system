import { D, convertUnit, monthlyEquivalent, unitDimension, type ExpenseFrequency } from '@egf/engine';

/**
 * The onboarding form: its sections, fields, choices and guidance notes, the checks a section
 * must pass before it can be submitted, and how each answer is read when it is carried into
 * the workspace. The browser draws the form from this definition, so the two cannot drift.
 *
 * Phase 1 (business profile, ingredients, ingredient yield, packaging) and phase 2 (recipe
 * information, other direct production costs) and phase 3 (operating expenses, product sales
 * information, projected business figures) are as Ellen Great Consulting specified them.
 *
 * Actual and projected figures never share a list: every list says which it holds (`basis`),
 * and a projection is carried into tables of its own, never into the records of what happened.
 */
export type Choice = { value: string; label: string };
export type Col = {
  key: string; label: string;
  /**
   * `ref` picks one of the client's own records. `lines` is a short list inside one entry: the
   * ingredients of a recipe, each with its own columns.
   */
  type?: 'text' | 'number' | 'month' | 'textarea' | 'select' | 'ref' | 'lines';
  options?: Choice[];
  /** The choices end with "Other", which opens a box for the client's own entry (kept in `<key>Other`). */
  other?: boolean;
  /** A `ref` by name alone, to a row of another section (yield information). */
  from?: { section: string; field: string; column: string };
  /**
   * A `ref` that keeps its link: the choices are the business's existing records together with
   * what the client has entered in that section, each once. The answer holds the record's name
   * under the column's key and its id under `<key>Id`.
   */
  source?: RefSource;
  /** With `source`: a record that is missing can be added to that section from here. */
  addMissing?: boolean;
  /** `lines`: the columns of one line, and what one line is called. */
  columns?: Col[]; lineName?: string;
  hint?: string; required?: boolean;
  /** A number that must be above zero. */
  positive?: boolean;
  /** An amount in the business's costing currency: the label is shown with its symbol. */
  money?: boolean;
  /** No two rows may give the same answer here. */
  unique?: boolean;
  /** Asked only when another answer in the same row is one of these. */
  when?: { key: string; in: string[] };
  /** `month`: a month picked from a list, kept as YYYY-MM. `past` offers no month after the current one. */
  range?: 'past';
  /** With `source`: the client may type a name that is not in the list. It is flagged for internal review. */
  unlisted?: boolean;
  /** With `unique`: the answer may repeat as long as this other answer differs (a product, once per month). */
  uniqueWith?: string;
};
export type FormField = {
  key: string; label: string;
  /** `confirm` is a tick box, answered "yes" or left empty. */
  type: 'text' | 'textarea' | 'number' | 'select' | 'multiselect' | 'region' | 'list' | 'confirm';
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
  /** Each entry keeps an id of its own, so other sections can point at it and still find it after a rename. */
  ids?: boolean;
  /** A list that may be empty only when this tick box says there is nothing to list. Lists sharing a tick box need one entry between them. */
  orNone?: string;
  /** Whether the list holds what happened or what is expected. Shown beside it to the client and the reviewer. */
  basis?: 'actual' | 'projected';
  /** An item list that waits to be opened, where most clients have nothing to add. */
  startClosed?: boolean;
  /** Entries can also be read from a spreadsheet with these columns (POST .../submissions/<section>/import). */
  upload?: { columns: string[]; example: string };
};
export type RefSource = 'ingredients' | 'packaging' | 'recipes';
/** Where the entries a `source` offers are typed in, and what one is called. */
export const SOURCES: Record<RefSource, { section: string; field: string; what: string }> = {
  ingredients: { section: 'ingredients', field: 'ingredients', what: 'ingredient' },
  packaging: { section: 'packaging', field: 'items', what: 'packaging item' },
  recipes: { section: 'recipes', field: 'recipes', what: 'product' },
};
export type Form = {
  section: string; title: string; intro: string; note?: string;
  /**
   * Two short panels shown with the section: why the information is asked for, and a tip for
   * giving it. The yield section's wording is Ellen Great Consulting's; the rest was drafted
   * in the same manner on 31 Dec 2026 and awaits their approval.
   */
  why?: string; tip?: string;
  fields: FormField[];
};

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
export const INGREDIENT_CATEGORIES = [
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
export const PRODUCT_CATEGORIES = [
  'Main Meals', 'Rice Dishes', 'Soups and Stews', 'Pasta and Noodles', 'Snacks and Small Chops', 'Pastries and Baked Products',
  'Sandwiches and Wraps', 'Pizza', 'Burgers', 'Beverages', 'Desserts', OTHER,
];
/** What a recipe quantity or a batch's output can be measured in. */
const RECIPE_UNITS = ['Kilogram (kg)', 'Gram (g)', 'Litre (L)', 'Millilitre (ml)', 'Piece', 'Portion', 'Unit', OTHER];
export const PRICE_FOR = {
  each: 'One piece or unit', portion: 'One portion', weight: 'A stated weight or volume', batch: 'The whole batch',
} as const;
export const DIRECT_COST_CATEGORIES = ['Direct Production Labour', 'Temporary Production Labour', 'Special Production Costs', 'Other Direct Costs'];
const EXPENSE_CATEGORIES = [
  'Rent', 'Electricity', 'Water', 'Gas', 'Internet and Communication', 'Staff Salaries', 'Administrative Expenses', 'Cleaning',
  'Maintenance and Repairs', 'Equipment Expenses', 'Transportation and Logistics', 'Subscriptions', OTHER,
];
const PAYMENT_FREQUENCIES = ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Annually', OTHER];
/** How each payment frequency is counted on the Overhead tab. "Other" has no conversion, so it is left to the team. */
const FREQUENCY_CODE: Record<string, ExpenseFrequency> = { Daily: 'daily', Weekly: 'weekly', Monthly: 'every_month', Quarterly: 'quarterly', Annually: 'annual' };
/** What a product pick holds in place of a record's id when the client typed a product that is not in their list. */
export const UNLISTED = 'unlisted';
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
/** The questions asked of one operating expense. Actual expenses cannot relate to a month that has not come. */
function expenseColumns(range?: 'past'): Col[] {
  return [
    { key: 'category', label: 'Expense category', type: 'select', options: choices(EXPENSE_CATEGORIES), other: true, required: true,
      hint: 'Select the category that best describes the expense.' },
    { key: 'description', label: 'Expense description', hint: 'Provide a short description of the expense.' },
    { key: 'amount', label: 'Amount', type: 'number', money: true, positive: true, required: true,
      hint: range ? 'Enter the amount paid or incurred.' : 'Enter the amount you expect to pay.' },
    { key: 'frequency', label: 'Payment frequency', type: 'select', options: choices(PAYMENT_FREQUENCIES), other: true, required: true,
      hint: 'Select how frequently the expense is incurred or paid.' },
    { key: 'period', label: 'Relevant period', type: 'month', required: true, ...(range ? { range } : {}),
      hint: 'Indicate the period the expense relates to. For a cost you pay regularly, pick the first month this amount applies to.' },
    { key: 'notes', label: 'Notes', type: 'textarea', hint: 'Provide any additional information that may help explain the expense.' },
  ];
}
export const ONBOARDING_FORMS: Form[] = [
  {
    section: 'business_profile', title: 'Business Profile',
    why: "It tells us how and where your business operates, so your food costing is prepared in the right currency and for the way you sell.",
    tip: "If you sell in more than one way, select every one that applies.",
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
    section: 'ingredients', title: 'Ingredient Information',
    why: "The price you pay for each ingredient is the starting point for the cost of every product you make.",
    tip: "Have your most recent supplier invoices or receipts to hand, and enter each ingredient as you normally buy it.",
    intro: 'List the ingredients you currently purchase and use, as you buy them today. Add them one at a time; each one is saved as you go.',
    fields: [{
      key: 'ingredients', label: 'Ingredients', type: 'list', ids: true, layout: 'items', itemName: 'ingredient', required: true,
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
    section: 'ingredient_yield', title: 'Ingredient Yield Information',
    why: "It helps us understand your actual yield, reduce waste and calculate accurate costs.",
    tip: "If you are unsure, use the most common unit for your business, for example kg, g or litres.",
    intro: 'Only for ingredients that lose weight or quantity when they are prepared. If none of yours do, leave this section empty and continue.',
    note: 'Some ingredients lose part of their weight or quantity during cleaning, trimming, peeling or preparation. This information is only required where applicable. You do not need to complete this section for every ingredient.',
    fields: [{
      key: 'yields', label: 'Yield information', type: 'list', ids: true, layout: 'items', itemName: 'yield entry',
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
    section: 'packaging', title: 'Packaging Information',
    why: "Packaging is part of what each product costs you, so it is counted alongside the ingredients.",
    tip: "Count the individual pieces you get for the price you pay, for example 2 cartons of 500 is 1,000 pieces.",
    intro: 'List the packaging you buy: containers, bags, cups and the like. Packaging is kept apart from ingredients. If you use none, leave this section empty and continue.',
    fields: [{
      key: 'items', label: 'Packaging items', type: 'list', ids: true, layout: 'items', itemName: 'packaging item',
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
  {
    section: 'recipes', title: 'Recipe Information',
    why: "It shows what goes into each product and how much one batch produces, so we can work out the cost of each unit you sell.",
    tip: "Enter the quantities for one normal batch, as you measure them today. You do not need to describe how the product is prepared.",
    intro: 'Add the products you make and sell, one at a time, each with the ingredients and packaging it uses. Each one is saved as you go.',
    note: 'Please provide information based on the recipes and measurements currently used in your business. You are not required to develop new recipes or change your existing measurements. The information will be used by Ellen Great Consulting to carry out the food costing.',
    fields: [{
      key: 'recipes', label: 'Products and recipes', type: 'list', layout: 'items', itemName: 'product', required: true, ids: true,
      summary: ['name', 'category', 'ingredients', 'outputQty', 'sellingPrice'],
      columns: [
        { key: 'name', label: 'Product / recipe name', required: true, unique: true,
          hint: 'Enter the name as it appears on the menu or is commonly identified in the business.' },
        { key: 'category', label: 'Product category', type: 'select', options: choices(PRODUCT_CATEGORIES), other: true, required: true,
          hint: 'Select the category that best describes the product.' },
        { key: 'ingredients', label: 'Ingredients', type: 'lines', lineName: 'ingredient', required: true,
          hint: 'Pick each ingredient of your existing recipe from your ingredient list, with the quantity that goes into one batch. Please do not describe how the product is prepared: we do not need your methods.',
          columns: [
            { key: 'ingredient', label: 'Ingredient', type: 'ref', source: 'ingredients', addMissing: true, required: true, unique: true,
              hint: 'Select the ingredients used in the existing recipe.' },
            { key: 'qty', label: 'Quantity', type: 'number', positive: true, required: true,
              hint: 'Enter the quantity normally used when preparing the batch.' },
            { key: 'unit', label: 'Measurement unit', type: 'select', options: choices(RECIPE_UNITS), other: true, required: true,
              hint: 'Select the unit normally used to measure the ingredient.' },
          ] },
        { key: 'batchQty', label: 'Standard batch quantity', required: true,
          hint: 'Enter the normal quantity or size of the batch prepared at a time, for example, one pot, one mixing bowl, 5kg of dough or 10 litres of sauce.' },
        { key: 'outputQty', label: 'Expected production output', type: 'number', positive: true, required: true,
          hint: 'Enter the total quantity normally obtained from the batch, for example, 30 meat pies, 20 portions of rice or 10 bottles of juice.' },
        { key: 'outputUnit', label: 'Output is counted in', type: 'select', options: choices(RECIPE_UNITS), other: true, required: true,
          hint: 'What the output above is a number of: pieces, portions, kilograms. Pick Other for bottles, trays and the like.' },
        { key: 'saleableQty', label: 'Expected saleable output', type: 'number', positive: true, required: true,
          hint: 'Enter the quantity from the batch actually available for sale, counted the same way as the production output.' },
        { key: 'portionSize', label: 'Standard portion size',
          hint: 'Where applicable, enter the usual quantity served or sold to one customer, for example, 500g of rice, one piece of chicken or 250ml of soup.' },
        { key: 'sellingPrice', label: 'Current selling price', type: 'number', money: true, required: true,
          hint: 'Enter the price at which the product is currently sold to customers.' },
        { key: 'priceFor', label: 'That price is for', type: 'select', options: choices(Object.values(PRICE_FOR)), required: true,
          hint: 'Say how the product is sold: individually, in portions, by weight or as a whole batch.' },
        { key: 'otherPrices', label: 'Other sizes or serving options', type: 'lines', lineName: 'price',
          hint: 'Only where the product is sold at more than one price. Add each other size or serving option with its own price.',
          columns: [
            { key: 'option', label: 'Size or serving option', required: true, unique: true, hint: 'For example, Large, Family pack or Half portion.' },
            { key: 'price', label: 'Selling price', type: 'number', money: true, required: true, hint: 'The price currently charged for this size or option.' },
          ] },
        { key: 'packaging', label: 'Packaging used', type: 'lines', lineName: 'packaging item',
          hint: 'Pick the packaging this product goes out in, from your packaging list. Leave this empty if it uses none.',
          columns: [
            { key: 'item', label: 'Packaging item', type: 'ref', source: 'packaging', addMissing: true, required: true, unique: true,
              hint: 'Select the packaging item from your packaging list.' },
            { key: 'qty', label: 'Quantity used', type: 'number', positive: true, required: true, hint: 'How many pieces are used.' },
            { key: 'per', label: 'Used per', type: 'select', options: choices(['Product', 'Batch']), required: true,
              hint: 'Say whether that quantity is for one product sold or for the whole batch.' },
          ] },
      ],
    }],
  },
  {
    section: 'direct_costs', title: 'Other Direct Production Costs',
    why: "Some costs arise only because a particular product is made. Including them gives the full cost of that product.",
    tip: "If a cost is not tied to one product, such as rent or general salaries, enter it under Operating Expenses instead.",
    intro: 'Costs you pay only because a particular product or batch is made, on top of its ingredients and packaging: for example, someone paid to fry one batch. Rent, power and general staff salaries are operating costs, not direct production costs, and do not belong here.',
    note: 'Your consultant reviews every cost entered here and decides how it is classified. General staff salaries are ordinarily treated as an operating cost unless they can be tied directly to making a product.',
    fields: [
      { key: 'none', label: 'We have no additional direct production costs', type: 'confirm',
        hint: 'Tick this if nothing applies, then continue.' },
      {
        key: 'costs', label: 'Direct production costs', type: 'list', ids: true, layout: 'items', itemName: 'cost', orNone: 'none',
        summary: ['description', 'category', 'product', 'amount'],
        columns: [
          { key: 'description', label: 'Cost description', required: true, hint: 'Say what the cost is, for example, frying labour for one batch.' },
          { key: 'category', label: 'Cost category', type: 'select', options: choices(DIRECT_COST_CATEGORIES), required: true,
            hint: 'Select the category that fits best. Your consultant will confirm it.' },
          { key: 'amount', label: 'Amount', type: 'number', money: true, positive: true, required: true,
            hint: 'Enter what this costs for one batch of the product. If you only know it for a day, week or month, enter that and say so under Quantity or frequency.' },
          { key: 'product', label: 'Applicable product or batch', type: 'ref', source: 'recipes', required: true,
            hint: 'Select the product this cost belongs to, from your Recipe Information.' },
          { key: 'frequency', label: 'Quantity or frequency',
            hint: 'Where relevant, for example, 2 workers per batch, once a week or every 50 pieces.' },
          { key: 'notes', label: 'Notes', type: 'textarea', hint: 'Anything else your consultant should know about this cost.' },
        ],
      },
    ],
  },
  {
    section: 'operating_costs', title: 'Operating Expenses',
    why: "These are the costs of running the business that every product must help to cover.",
    tip: "Enter each expense as you pay it, with how often you pay it. You do not need to convert anything to a monthly figure.",
    intro: 'The costs of running the business that do not belong to one product: rent, power, salaries, transport and the like. Add them one at a time; each one is saved as you go.',
    note: 'Enter each expense as you pay it: the amount, and how often you pay it. You do not need to work out monthly figures or decide whether a cost is fixed or variable. Your consultant reviews every expense and decides how it is classified.',
    fields: [
      { key: 'none', label: 'We have no additional operating expenses to report', type: 'confirm',
        hint: 'Tick this if nothing applies, then continue.' },
      {
        key: 'expenses', label: 'Actual operating expenses', type: 'list', ids: true, layout: 'items', itemName: 'expense', orNone: 'none', basis: 'actual',
        hint: 'Expenses the business has already paid or incurred.',
        summary: ['category', 'description', 'amount', 'frequency', 'period'], columns: expenseColumns('past'),
      },
      {
        key: 'projected', label: 'Projected operating expenses', type: 'list', ids: true, layout: 'items', itemName: 'projected expense', orNone: 'none', basis: 'projected', startClosed: true,
        hint: 'Only for expenses you expect but have not paid yet, for example for a business that has not opened. These are kept apart from the actual expenses above and never added to them.',
        summary: ['category', 'description', 'amount', 'frequency', 'period'], columns: expenseColumns(),
      },
    ],
  },
  {
    section: 'sales_history', title: 'Product Sales Information',
    why: "It shows which products sell and how much they bring in, so your costs can be compared with your actual sales.",
    tip: "Monthly totals for each product are enough. If you have many months of records, you can upload a spreadsheet instead of typing them.",
    intro: 'What each product actually sold: the quantity and the money taken, for each month you have records for. Totals for the month are all we need, not customer names or individual transactions.',
    note: 'Three months or more of sales history helps most, where you have it. If you have less, give what you have: the food costing can still go ahead. Enter actual sales only. What you expect to sell belongs in Projected Sales.',
    fields: [
      { key: 'none', label: 'We have no sales records to provide yet', type: 'confirm',
        hint: 'Tick this if the business is new or keeps no sales records, then continue.' },
      {
        key: 'productSales', label: 'Actual product sales', type: 'list', ids: true, layout: 'items', itemName: 'sales record', orNone: 'none', basis: 'actual',
        summary: ['product', 'period', 'qtySold', 'revenue'],
        upload: { columns: ['period', 'product', 'quantity_sold', 'revenue'], example: '2026-11,Meat pie,320,480000' },
        columns: [
          { key: 'product', label: 'Product name', type: 'ref', source: 'recipes', unlisted: true, required: true, unique: true, uniqueWith: 'period',
            hint: 'Select the product for which sales information is being provided.' },
          { key: 'qtySold', label: 'Quantity sold', type: 'number', required: true,
            hint: 'Enter the total quantity of the product sold during the reporting period.' },
          { key: 'revenue', label: 'Total sales revenue', type: 'number', money: true, required: true,
            hint: 'Enter the total revenue generated from the product during that period.' },
          { key: 'period', label: 'Reporting period', type: 'month', range: 'past', required: true,
            hint: 'Select the period covered by the sales information: the month the figures are for. Add a separate record for each month.' },
        ],
      },
    ],
  },
  {
    section: 'projected_figures', title: 'Projected Sales',
    why: "Where there are no reliable records yet, your expectations let us estimate the share of running costs each product must cover.",
    tip: "Give your best realistic estimate for a typical month, and note what it is based on.",
    intro: 'For a new business, or one without reliable sales and expense records yet: what you expect to sell and to spend in a month. If you have given actual records in the two sections before this one, leave this section empty and continue.',
    note: 'Everything entered here is a projection and is labelled as one. It is kept apart from your actual sales and expenses and is never added to them.',
    fields: [{
      key: 'figures', label: 'Projected figures', type: 'list', ids: true, layout: 'items', itemName: 'projection', basis: 'projected',
      summary: ['period', 'revenue', 'expenses'],
      columns: [
        { key: 'revenue', label: 'Projected monthly sales revenue', type: 'number', money: true, positive: true, required: true,
          hint: 'Enter the sales revenue you expect the business to make in one month.' },
        { key: 'expenses', label: 'Projected monthly operating expenses', type: 'number', money: true, required: true,
          hint: 'Enter the total you expect to spend on running the business in one month: rent, power, salaries and the like. Leave out ingredients and packaging.' },
        { key: 'period', label: 'Relevant period', type: 'month', required: true, unique: true,
          hint: 'Select the month these projections are for, or the first month they apply to.' },
        { key: 'notes', label: 'Notes / assumptions', type: 'textarea',
          hint: 'Say what the figures are based on, for example, opening in March with two staff and 60 customers a day.' },
      ],
    }],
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
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** A month as YYYY-MM, or null. */
export const monthOf = (v: unknown) => (MONTH.test(text(v)) ? text(v) : null);
/** "November 2026". */
export const monthName = (period: string) =>
  new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
/** The current month wherever the client may be: the latest time zone decides, so nobody's "this month" is refused. */
const latestMonth = () => new Date(Date.now() + 14 * 3600_000).toISOString().slice(0, 7);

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

// ── The client's own records, as a recipe picks them ─────────────────────────
/**
 * One choice in a linked dropdown. `value` is what a new pick stores; `ids` are all the ids the
 * same record is known by (the record in the workspace, and the onboarding entry it came from),
 * so a pick made before the entry was carried over still finds it afterwards.
 */
export type RefOption = { value: string; ids: string[]; name: string; masterId?: string; fill?: Record<string, string> };
export type Refs = Record<RefSource, RefOption[]>;
export type MasterRecord = { id: string; name: string; onboarding_ref: string | null; usual_qty?: string | null; usual_per?: string | null };
const byName = (name: string) => `n:${name.trim().toLowerCase()}`;

/**
 * The choices for each linked dropdown: the business's existing records and the entries the
 * client has typed into the matching section, one choice per record. An entry that is already
 * a record (carried over, or simply the same name) is not offered twice.
 */
export function buildRefs(answers: Record<string, Answers | undefined>, master: Record<RefSource, MasterRecord[]>): Refs {
  const out = {} as Refs;
  for (const source of Object.keys(SOURCES) as RefSource[]) {
    const options: RefOption[] = master[source].map((m) => ({
      value: m.id, masterId: m.id, name: m.name, ids: [m.id, ...(m.onboarding_ref ? [m.onboarding_ref] : []), byName(m.name)],
      ...(m.usual_qty && m.usual_per ? { fill: { qty: String(Number(m.usual_qty)), per: m.usual_per === 'batch' ? 'Batch' : 'Product' } } : {}),
    }));
    const { section, field } = SOURCES[source];
    for (const row of rowsOf(answers[section]?.[field])) {
      const name = text(row.name);
      if (!name) continue;
      const id = text(row.id);
      const known = options.find((o) => (id && o.ids.includes(id)) || o.ids.includes(byName(name)));
      if (known) { if (id && !known.ids.includes(id)) known.ids.push(id); continue; }
      const used = amount(row.usedQty);
      options.push({
        value: id || byName(name), name, ids: [...(id ? [id] : []), byName(name)],
        ...(source === 'packaging' && used !== null && text(row.usedPer) ? { fill: { qty: used, per: text(row.usedPer) } } : {}),
      });
    }
    out[source] = options.sort((x, y) => x.name.localeCompare(y.name));
  }
  return out;
}

/** The record a pick points at: by its id, or failing that by its name. */
export function resolveRef(options: RefOption[], id: string, name: string): RefOption | null {
  return (id ? options.find((o) => o.ids.includes(id)) : undefined) ?? (name ? options.find((o) => o.ids.includes(byName(name))) : undefined) ?? null;
}

/** What is wrong with one entry of a list, or one line inside an entry. `seen` carries the answers that may not repeat. */
function rowProblem(cols: Col[], r: Answers, seen: Map<string, Set<string>>, refs?: Refs): string | null {
  const present = (c: Col) => (c.type === 'lines' ? usedRows(c.columns!, r[c.key]).length > 0 : filled(r[c.key]));
  // The first column names the row; a section's own required columns follow.
  const missing = cols.find((c, j) => (j === 0 || c.required) && asked(c, r) && !present(c));
  if (missing) return missing.type === 'lines' ? `${missing.label}: add at least one ${missing.lineName ?? 'line'}` : `${missing.label} is missing`;
  const bad = cols.find((c) => c.type === 'number' && asked(c, r) && filled(r[c.key]) && amount(r[c.key]) === null);
  if (bad) return `${bad.label} must be a number`;
  const zero = cols.find((c) => c.positive && asked(c, r) && filled(r[c.key]) && Number(amount(r[c.key])) <= 0);
  if (zero) return `${zero.label} must be above 0`;
  const choice = cols.filter((c) => c.type === 'select' && asked(c, r)).map((c) => choiceProblem(c, r, c.key)).find(Boolean);
  if (choice) return choice;
  const month = cols.find((c) => c.type === 'month' && asked(c, r) && filled(r[c.key]) && !monthOf(r[c.key]));
  if (month) return `${month.label}: choose a month`;
  const ahead = cols.find((c) => c.type === 'month' && c.range === 'past' && asked(c, r) && filled(r[c.key]) && text(r[c.key]) > latestMonth());
  if (ahead) return `${ahead.label}: ${monthName(text(r[ahead.key]))} has not come yet. Actual figures cannot be for a future month`;
  if (refs) {
    const lost = cols.find((c) => c.source && !c.unlisted && filled(r[c.key]) && !resolveRef(refs[c.source], text(r[`${c.key}Id`]), text(r[c.key])));
    if (lost) return `"${text(r[lost.key])}" is not in your ${SOURCES[lost.source!].what} list. Add it there, or pick another`;
  }
  const twice = cols.find((c) => {
    if (!c.unique || !filled(r[c.key])) return false;
    const k = uniqueKey(c, r);
    const set = seen.get(c.key) ?? seen.set(c.key, new Set()).get(c.key)!;
    if (set.has(k)) return true;
    set.add(k);
    return false;
  });
  if (twice) {
    const shown = twice.type === 'month' && monthOf(r[twice.key]) ? monthName(text(r[twice.key])) : text(r[twice.key]);
    const other = twice.uniqueWith ? text(r[twice.uniqueWith]) : '';
    return `"${shown}" is listed more than once${other ? ` for ${monthOf(other) ? monthName(other) : other}` : ''}`;
  }
  for (const c of cols.filter((x) => x.type === 'lines' && asked(x, r))) {
    const inner = new Map<string, Set<string>>();
    for (const [i, line] of usedRows(c.columns!, r[c.key]).entries()) {
      const p = rowProblem(c.columns!, line, inner, refs);
      if (p) return `${c.label}, line ${i + 1}: ${p}`;
    }
  }
  return null;
}
/** What may not repeat in a list: the answer, or the answer together with another (a product and its month). */
const uniqueKey = (c: Col, r: Answers) => `${text(r[c.key]).toLowerCase()}${c.uniqueWith ? `|${text(r[c.uniqueWith])}` : ''}`;
/** The rows of a list that have anything in them. */
const usedRows = (cols: Col[], v: unknown) => rowsOf(v).filter((r) => cols.some((c) => filled(r[c.key])));

/**
 * What is wrong with one new entry for a list, given the entries already there: the check made
 * when a client adds a missing ingredient or packaging item from inside a recipe, and on each
 * row of an uploaded spreadsheet.
 */
export function entryProblem(section: string, row: Answers, others: unknown, refs?: Refs): string | null {
  const field = ONBOARDING_FORMS.find((f) => f.section === section)?.fields.find((f) => f.type === 'list');
  if (!field) return 'This section has no list to add to';
  const seen = new Map<string, Set<string>>();
  for (const c of field.columns!.filter((x) => x.unique)) seen.set(c.key, new Set(rowsOf(others).filter((r) => filled(r[c.key])).map((r) => uniqueKey(c, r))));
  return rowProblem(field.columns!, row, seen, refs);
}

/**
 * What stops a section from being submitted: required answers left empty, figures that are not
 * numbers, choices that are not on the list, picks that no longer point at one of the client's
 * records (checked when `refs` is given). A file attached to the section stands in for a
 * required list (a client may send a spreadsheet instead of typing), but not for the plain
 * answers. Returns field -> message.
 */
export function submissionProblems(section: string, payload: Answers, hasDocument: boolean, refs?: Refs): Record<string, string> {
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
    const used = usedRows(f.columns!, v);
    const seen = new Map<string, Set<string>>();
    for (const [i, r] of used.entries()) {
      const p = rowProblem(f.columns!, r, seen, refs);
      if (p) { problems[f.key] = `${f.label}, row ${i + 1}: ${p}`; break; }
    }
    if (!problems[f.key] && section === 'ingredient_yield') {
      const wrong = used.map((r) => planYield(r)).find((p) => p.problem && p.response === 'actual');
      if (wrong) problems[f.key] = `${wrong.ingredient}: ${wrong.problem}`;
    }
    if (!problems[f.key] && section === 'recipes') {
      const over = used.find((r) => Number(amount(r.saleableQty)) > Number(amount(r.outputQty)));
      if (over) problems[f.key] = `${text(over.name)}: the saleable output cannot be more than the production output`;
    }
    if (f.orNone && !problems[f.key]) {
      const none = text(payload[f.orNone]) === 'yes';
      // Lists that share a tick box (actual and projected expenses) need one entry between them.
      const group = form.fields.filter((x) => x.type === 'list' && x.orNone === f.orNone);
      const any = group.some((x) => usedRows(x.columns!, payload[x.key]).length > 0);
      if (none && used.length) problems[f.key] = `You ticked that there is nothing to list, but ${f.label} has entries. Untick it, or remove them`;
      else if (!none && !any && !hasDocument && group[0] === f) problems[f.key] = `Add at least one ${f.itemName ?? 'entry'}, or tick that you have none`;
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

export type RecipeLinePlan = { id: string; name: string; qty: string; unit: string; unitLabel: string };
export type RecipePackagingPlan = { id: string; name: string; qty: string; per: 'product' | 'batch' };
export type RecipeInput = {
  name: string; category: string | null; expectedOutput: string; expectedSaleableOutput: string; outputUnit: string; portionSize: string | null;
  /** The batch as a size and a unit, and the portion as a measure, where the client's words give one. */
  batchSize: string; batchUnit: string; portionQty: string | null; portionUnit: string | null;
  /** The current selling price of one unit of saleable output, or null when none was given. */
  currentPrice: string | null; notes: string;
};

const COUNT_WORDS: Record<string, string> = { a: '1', an: '1', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', ten: '10', half: '0.5' };
const MEASURE = /^\s*(\d{1,9}(?:\.\d{1,6})?)\s*(kg|g|ml|cl|l)\b/i;
/** "500g of rice" → 500 g. Only a weight or a volume at the start of the words is read. */
export function measureIn(words: string): { qty: string; unit: string } | null {
  const m = MEASURE.exec(words);
  return m && Number(m[1]) > 0 ? { qty: m[1]!, unit: m[2]!.toLowerCase() } : null;
}
/** "5kg of dough" → 5 kg, "one pot" → 1 pot. Null when it does not open with a quantity. */
export function batchIn(words: string): { qty: string; unit: string } | null {
  const measured = measureIn(words);
  if (measured) return measured;
  const m = /^\s*(\d{1,9}(?:\.\d{1,6})?|[a-z]+)\s+([a-z][a-z -]*)/i.exec(words);
  const qty = m && (/^\d/.test(m[1]!) ? m[1]! : COUNT_WORDS[m[1]!.toLowerCase()]);
  const unit = m?.[2]!.replace(/\s+of\s.*$/i, '').trim().toLowerCase();
  return qty && Number(qty) > 0 && unit && unit.length <= 30 ? { qty, unit } : null;
}

/**
 * One entry of the recipe list as a product record with its lines, or why it cannot become one.
 * Nothing about how the product is prepared is asked for or kept. `attention` is what the team
 * should know about how the entry was read: a price given for the whole batch, further prices
 * for other sizes.
 */
export function planRecipe(row: Answers): { id: string; name: string; input?: RecipeInput; lines: RecipeLinePlan[]; packaging: RecipePackagingPlan[]; attention: string[]; problem?: string } {
  const id = text(row.id);
  const name = text(row.name);
  const none = { id, name, lines: [], packaging: [], attention: [] };
  const output = amount(row.outputQty);
  const saleable = amount(row.saleableQty) ?? output;
  if (output === null || Number(output) <= 0) return { ...none, problem: 'The expected production output is missing, so there is nothing to cost the batch against' };
  if (saleable === null || Number(saleable) <= 0) return { ...none, problem: 'The expected saleable output is missing or not a number' };
  if (Number(saleable) > Number(output)) return { ...none, problem: 'The saleable output is more than the production output' };

  const unitLabel = chosen(row, 'outputUnit');
  const outputUnit = (UNIT_CODE[unitLabel] && unitLabel !== 'Piece' ? UNIT_CODE[unitLabel]! : unitLabel.toLowerCase() || 'portion').slice(0, 30);
  const attention: string[] = [];
  const notes = ['From onboarding.'];
  if (text(row.batchQty)) notes.push(`Standard batch: ${text(row.batchQty)}.`);

  const price = amount(row.sellingPrice);
  const priceFor = text(row.priceFor);
  let currentPrice = price !== null && Number(price) > 0 ? price : null;
  if (currentPrice && priceFor === PRICE_FOR.batch) {
    // Sold as a whole batch: the same money, spread over what the batch yields for sale.
    const each = new D(currentPrice).div(saleable).toDecimalPlaces(4).toString();
    notes.push(`Sold as a whole batch at ${currentPrice}.`);
    if (!new D(saleable).eq(1)) attention.push(`The selling price of ${currentPrice} is for the whole batch, so the current price is recorded as ${each} for one ${outputUnit} (${currentPrice} ÷ ${saleable}).`);
    currentPrice = each;
  } else if (currentPrice && priceFor === PRICE_FOR.weight) {
    notes.push(`Sold by weight or volume at ${currentPrice}${text(row.portionSize) ? ` for ${text(row.portionSize)}` : ''}.`);
    attention.push(`Sold by weight or volume: the price of ${currentPrice} is recorded as the price of one ${outputUnit} of output. Check that this is what the price is for.`);
  }
  const others = usedRows([{ key: 'option', label: '' }, { key: 'price', label: '' }], row.otherPrices)
    .map((p) => ({ option: text(p.option), price: amount(p.price) })).filter((p): p is { option: string; price: string } => !!p.option && p.price !== null);
  if (others.length) {
    notes.push(`Other selling prices: ${others.map((p) => `${p.option} ${p.price}`).join('; ')}.`);
    attention.push(`Also sold as ${others.map((p) => `${p.option} at ${p.price}`).join(', ')}. These prices are kept in the product’s notes; a size with a different cost needs a product of its own.`);
  }

  // The client's own words stay in the notes; without a size in them, the batch is what it produces.
  const batch = batchIn(text(row.batchQty)) ?? { qty: output, unit: outputUnit };
  const portion = measureIn(text(row.portionSize));
  const lines = rowsOf(row.ingredients).filter((l) => text(l.ingredient)).map((l) => {
    const label = chosen(l, 'unit');
    return { id: text(l.ingredientId), name: text(l.ingredient), qty: amount(l.qty) ?? '', unitLabel: label,
      unit: UNIT_CODE[label] ?? (label === 'Portion' || label === 'Unit' ? 'pc' : label.toLowerCase()) };
  });
  const packaging = rowsOf(row.packaging).filter((k) => text(k.item)).map((k) => ({
    id: text(k.itemId), name: text(k.item), qty: amount(k.qty) ?? '', per: text(k.per).toLowerCase() === 'batch' ? 'batch' as const : 'product' as const,
  }));
  return {
    id, name, lines, packaging, attention,
    input: {
      name: name.slice(0, 200), category: chosen(row, 'category').slice(0, 100) || null, expectedOutput: output, expectedSaleableOutput: saleable, outputUnit,
      portionSize: text(row.portionSize).slice(0, 100) || null, batchSize: batch.qty, batchUnit: batch.unit,
      portionQty: portion?.qty ?? null, portionUnit: portion?.unit ?? null, currentPrice, notes: notes.join(' ').slice(0, 2000),
    },
  };
}

/**
 * One entry of the direct production costs as a cost on its product. The two labour categories
 * are labour; the rest are other direct costs. The client's category and what the amount
 * covers stay in the description, so the cost is never mistaken for an operating expense.
 */
export function planDirectCost(row: Answers): { description: string; productId: string; productName: string; frequency: string; input?: { kind: 'labour' | 'other'; description: string; amount: string }; notes: string; problem?: string } {
  const description = text(row.description);
  const base = { description, productId: text(row.productId), productName: text(row.product), frequency: text(row.frequency), notes: text(row.notes).slice(0, 500) };
  const value = amount(row.amount);
  if (value === null || Number(value) <= 0) return { ...base, problem: 'The amount is missing or not a number' };
  const category = text(row.category);
  const detail = [category, text(row.frequency)].filter(Boolean).join('; ');
  return { ...base, input: { kind: /labour/i.test(category) ? 'labour' : 'other', amount: value, description: `${description}${detail ? ` (${detail})` : ''}`.slice(0, 200) } };
}

export type ExpensePlan = {
  /** What the expense is called on the Overhead tab: the client's description, or the category where none was given. */
  name: string; category: string | null; notes: string;
  /** The amount, payment frequency and relevant period exactly as the client gave them. */
  amount: string | null; frequencyLabel: string; period: string | null;
  /** The frequency as the Overhead tab counts it, and the comparable monthly figure. Both null where it cannot be converted. */
  frequency: ExpenseFrequency | null; monthlyAmount: string | null;
  /** The same expense is given for more than one month. */
  repeated?: boolean;
  problem?: string;
};

/**
 * One operating expense as the client entered it, with its comparable monthly figure worked out
 * for internal analysis (daily × 365 ÷ 12, weekly × 52 ÷ 12, quarterly ÷ 3, annual ÷ 12). The
 * amount and frequency the client gave are kept as they are. Nothing is classified as fixed or
 * variable here: that is decided by the team.
 */
export function planExpense(row: Answers): ExpensePlan {
  const category = chosen(row, 'category').slice(0, 100) || null;
  const name = (text(row.description) || category || '').slice(0, 200);
  const frequencyLabel = chosen(row, 'frequency');
  const base = { name, category, notes: text(row.notes).slice(0, 1000), amount: amount(row.amount), frequencyLabel, period: monthOf(row.period), frequency: null, monthlyAmount: null };
  if (base.amount === null || Number(base.amount) <= 0) return { ...base, amount: null, problem: 'The amount is missing or not a number' };
  if (!base.period) return { ...base, problem: 'The relevant period is missing' };
  const frequency = FREQUENCY_CODE[frequencyLabel];
  if (!frequency) return { ...base, problem: frequencyLabel ? `It is paid “${frequencyLabel}”, which has no set conversion to a monthly figure` : 'The payment frequency is missing' };
  const monthly = monthlyEquivalent(base.amount, frequency);
  if (!monthly.ok) return { ...base, problem: monthly.errors.map((e) => e.message).join('; ') };
  return { ...base, frequency, monthlyAmount: monthly.value.toFixed(4) };
}

/**
 * A list of operating expenses. A cost paid regularly is counted from its relevant period
 * onwards. Where the client gives the same monthly expense for several months (September's
 * electricity, then October's), each amount belongs to its own month only, so it is not counted
 * again in the months after.
 */
export function planExpenses(rows: unknown): ExpensePlan[] {
  const plans = rowsOf(rows).map(planExpense).filter((p) => p.name);
  const same = (a: ExpensePlan, b: ExpensePlan) => a.name.toLowerCase() === b.name.toLowerCase() && (a.category ?? '').toLowerCase() === (b.category ?? '').toLowerCase();
  for (const p of plans) {
    if (!p.frequency) continue;
    p.repeated = new Set(plans.filter((o) => o.frequency && same(o, p)).map((o) => o.period)).size > 1;
    if (p.repeated && p.frequency === 'every_month') p.frequency = 'monthly';
  }
  return plans;
}

/** One actual sales record: a product, a month, the quantity sold and the money taken. */
export function planSale(row: Answers): { product: string; productId: string; period: string | null; qtySold: string | null; revenue: string | null; problem?: string } {
  const id = text(row.productId);
  const base = { product: text(row.product).slice(0, 200), productId: id === UNLISTED ? '' : id, period: monthOf(row.period), qtySold: amount(row.qtySold), revenue: amount(row.revenue) };
  if (!base.period) return { ...base, problem: 'The reporting period is missing or not a month' };
  if (base.qtySold === null) return { ...base, problem: 'The quantity sold is missing or not a number' };
  if (base.revenue === null) return { ...base, problem: 'The total sales revenue is missing or not a number' };
  return base;
}

/** One month of projected figures. Always a projection: it has no place among the actual records. */
export function planProjection(row: Answers): { period: string | null; revenue: string | null; expenses: string | null; notes: string; problem?: string } {
  const base = { period: monthOf(row.period), revenue: amount(row.revenue), expenses: amount(row.expenses), notes: text(row.notes).slice(0, 2000) };
  if (!base.period) return { ...base, problem: 'The relevant period is missing' };
  if (base.revenue === null || Number(base.revenue) <= 0) return { ...base, problem: 'The projected monthly sales revenue is missing or not above 0' };
  if (base.expenses === null) return { ...base, problem: 'The projected monthly operating expenses are missing or not a number' };
  return base;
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
export function reviewNotes(section: string, payload: Answers, others: Record<string, Answers | undefined>, refs?: Refs): ReviewNote[] {
  const notes: ReviewNote[] = [];
  if (section === 'recipes') {
    // Ingredients the client listed that cannot become records as they stand: their recipe lines will wait too.
    const stuck = new Set(rowsOf(others.ingredients?.ingredients).map((r) => planIngredient(r)).filter((p) => p.problem).map((p) => p.name.toLowerCase()));
    for (const r of rowsOf(payload.recipes)) {
      const p = planRecipe(r);
      if (!p.name) continue;
      if (p.problem) { notes.push({ item: p.name, note: `${p.problem}. Ask the client, or enter the product under Recipes by hand.` }); continue; }
      for (const [what, source, picks] of [['ingredient', 'ingredients', p.lines], ['packaging item', 'packaging', p.packaging]] as const) {
        for (const pick of picks) {
          if (refs && !resolveRef(refs[source], pick.id, pick.name)) notes.push({ item: p.name, note: `“${pick.name}” is no longer in the client’s ${what} list, so this line has nothing to attach to.` });
          else if (source === 'ingredients' && stuck.has(pick.name.toLowerCase())) notes.push({ item: p.name, note: `“${pick.name}” cannot be carried over from the ingredient list as it stands, so its line will be left for you to add.` });
        }
      }
      for (const a of p.attention) notes.push({ item: p.name, note: a });
    }
  }
  if (section === 'direct_costs') {
    const costs = rowsOf(payload.costs).map((r) => planDirectCost(r)).filter((c) => c.description);
    if (costs.length) {
      notes.push({ item: 'Classify each cost', note: 'Every entry is carried onto its product as a direct cost of one batch: the labour categories as labour, the others as other direct costs. Where an entry is really a general salary, or an amount for a day, week or month, ask the client to correct it, or leave it for operating costs.' });
    }
    for (const c of costs) {
      if (c.problem) notes.push({ item: c.description, note: `${c.problem}.` });
      else if (refs && !resolveRef(refs.recipes, c.productId, c.productName)) notes.push({ item: c.description, note: `“${c.productName}” is no longer in the client’s product list, so this cost has nothing to attach to.` });
      else if (c.frequency) notes.push({ item: c.description, note: `The client says of the amount: “${c.frequency}”. Check that it is the cost of one batch.` });
    }
  }
  if (section === 'operating_costs') {
    const figure = (v: InstanceType<typeof D>) => v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const total = (plans: ExpensePlan[]) => plans.reduce((sum, p) => sum.plus(p.monthlyAmount ?? 0), new D(0));
    const actual = planExpenses(payload.expenses);
    const projected = planExpenses(payload.projected);
    if (actual.length) {
      notes.push({ item: 'Classify each expense', note: 'Nothing here is marked fixed or variable. Each actual expense is carried to the Overhead tab as “Fixed or variable not set”, with the amount and payment frequency the client gave, for you to classify.' });
      const open = actual.filter((p) => !p.monthlyAmount).length;
      notes.push({ item: 'Comparable monthly figure (actual)', note: `${figure(total(actual))} a month across ${actual.length - open} ${actual.length - open === 1 ? 'expense' : 'expenses'}${open ? `, with ${open} more that could not be converted` : ''}. A cost paid regularly counts from its relevant period onwards: check the starting months.` });
    }
    if (projected.length) {
      const open = projected.filter((p) => !p.monthlyAmount).length;
      notes.push({ item: 'Comparable monthly figure (projected)', note: `${figure(total(projected))} a month across ${projected.length - open} projected ${projected.length - open === 1 ? 'expense' : 'expenses'}${open ? `, with ${open} more that could not be converted` : ''}. Projected expenses are kept apart, under “Projected figures from the client” on the Overhead tab, and are never added to the actual ones.` });
    }
    for (const [plans, isActual] of [[actual, true], [projected, false]] as const) {
      const told = new Set<string>();
      for (const p of plans) {
        const item = `${p.name}${p.period ? ` (${monthName(p.period)})` : ''}`;
        if (p.problem) notes.push({ item, note: `${p.problem}. ${isActual ? 'It will be left for you to enter on the Overhead tab.' : 'It is kept with the projected expenses, without a monthly figure.'}` });
        else if (isActual && p.repeated && !told.has(p.name.toLowerCase())) {
          told.add(p.name.toLowerCase());
          notes.push({ item: p.name, note: p.frequency === 'monthly'
            ? 'Given for more than one month, so each amount is counted in its own month only.'
            : 'Given for more than one month with a recurring frequency. Each entry would count from its month onwards, so the later months would hold them together: retire the earlier entries on the Overhead tab if the later one replaces them.' });
        }
      }
    }
  }
  if (section === 'sales_history') {
    const sales = rowsOf(payload.productSales).map((r) => planSale(r)).filter((x) => x.product);
    const unmatched = new Set<string>();
    for (const x of sales) {
      if (x.problem) notes.push({ item: `${x.product}${x.period ? ` (${monthName(x.period)})` : ''}`, note: `${x.problem}.` });
      else if (refs && !resolveRef(refs.recipes, x.productId, x.product)) unmatched.add(x.product);
    }
    for (const product of unmatched) {
      notes.push({ item: product, note: 'Not one of the client’s products. For internal review: its sales are carried into the Sales tab as “Not matched” and stay out of the product analysis until you match them to a product, or add the product.' });
    }
    const months = new Set(sales.map((x) => x.period).filter(Boolean));
    if (sales.length && months.size < 3) notes.push({ item: 'Sales history', note: `Covers ${months.size} ${months.size === 1 ? 'month' : 'months'}. Three or more are preferred, but the food costing does not depend on it.` });
    if (!sales.length && text(payload.none) === 'yes') notes.push({ item: 'Sales history', note: 'The client has no sales records to give. The food costing can go ahead; sales analysis waits for records. See Projected Sales for what they expect.' });
  }
  if (section === 'projected_figures') {
    const figures = rowsOf(payload.figures).map((r) => planProjection(r)).filter((x) => x.period || x.revenue || x.expenses);
    if (figures.length) notes.push({ item: 'Projected, not actual', note: 'These are the client’s expectations, not records. They are kept under “Projected figures from the client” on the Overhead tab, where they can be used for a projected overhead rate, and are never added to actual sales or expenses.' });
    for (const x of figures) {
      const item = x.period ? monthName(x.period) : 'Projection';
      if (x.problem) notes.push({ item, note: `${x.problem}.` });
      else if (Number(x.expenses) >= Number(x.revenue)) notes.push({ item, note: 'The projected expenses are as much as the projected revenue or more, so no overhead rate can be worked out from these figures as they stand.' });
    }
  }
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
