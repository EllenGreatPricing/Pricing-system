# Client onboarding

Each business has its own onboarding link (`<address>/onboard/<token>`), made on the business's Overview tab. Only the token's hash is stored, a new link replaces the old one, and the link stops working once the workspace is activated. Everything a client enters through it is saved against that one business; the database's tenant rules keep one client's answers from another's.

The form is defined in one place, [onboarding-forms.ts](../apps/api/src/lib/onboarding-forms.ts): sections, fields, choices, the note under each field, what a section needs before it can be submitted, and how each answer is read. The browser draws the form from that definition.

## Phase 1 sections (specified 24 Dec 2026)

| Section | What the client gives | Where it goes when carried over |
| --- | --- | --- |
| Business profile | Type, operating model (several), country, state or region, city, address, costing currency. What is already on record (name, contact, Business ID) is shown, not asked again. | The business record itself: `business_type`, `operating_models`, `country`, `region`, `city`, `address`, `currency`. |
| Ingredient information | Name, category, purchase quantity and unit, pack size, current price. | Ingredient Management (`ingredients`), one record per name. |
| Ingredient yield information | Only where preparation loses weight: original and usable quantity, or "not currently available", or "not applicable". | The ingredient it names: a measured yield, or the "Yield to decide" flag (`yield_review`). |
| Packaging information | Name, category, purchase quantity and unit, pack size, price, units in the purchase, quantity used per product or batch. | The business's packaging records (`packaging_items`). |

## Phase 2 sections (specified 24 Dec 2026)

| Section | What the client gives | Where it goes when carried over |
| --- | --- | --- |
| Recipe information | For each product: name, category, its ingredients (each picked from the client's ingredient list, with quantity and unit), standard batch quantity, expected production output, expected saleable output, portion size, current selling price and what that price is for, any other sizes with their own prices, and the packaging it uses (picked from the client's packaging list). | A product under Recipes (`recipes`), with one `recipe_lines` row per ingredient and one packaging line per packaging item, each pointing at the existing ingredient or packaging record. The selling price becomes the product's current price (`pricing.current_price`). |
| Other direct production costs | Description, category, amount, the product it applies to, quantity or frequency, notes. Or a tick: "We have no additional direct production costs". | A direct cost on that product (`direct_cost_items`): the two labour categories as labour, the others as other direct costs. Never an operating expense. |

"Recipe information" replaces the provisional "Menu and products" section; answers saved under the old one were moved across by migration 025. Price Insight is not part of this phase: the selling price is only captured.

### How a recipe is linked to ingredients and packaging

- **One list, picked from.** The ingredient dropdown in a recipe is a searchable list built by the server from two places: the business's Ingredient Master (`ingredients`) and the ingredients in the client's own onboarding answers. A record in both is offered once. Packaging works the same way from `packaging_items` and the Packaging section, and "Applicable product" in direct costs from `recipes` and the Recipe section. Only the business behind the onboarding link is ever read.
- **The link is an id, not a name.** Each ingredient, packaging item and product a client enters carries its own id in the saved answers. A recipe line stores that id (or the master record's id) beside the name. When an entry is carried into the workspace, the record keeps the id in `onboarding_ref`, so the line still finds its record after either side is renamed. Entries saved before ids existed are matched by name.
- **Adding a missing one.** "Not in your list? Add a new ingredient" opens the Ingredient information questions in a dialog and saves the answer in that section (`POST /v1/onboarding/submissions/ingredients/items`), not with the recipe. The section keeps its status. Once the consultant has validated a list it is closed, and the client is told to ask their consultant.
- **No duplicates.** Carry-over never creates an ingredient or packaging item from a recipe. A line whose record is not in the workspace is listed for the team and left out; the rest of the product is still created.

The sections that attach to another wait for it: yield for the ingredient list, recipes for the ingredient and packaging lists, direct costs and product sales for the recipes. "Carry over" skips a section whose list is not yet validated and says so.

## Phase 3 sections (specified 25 Dec 2026)

| Section | What the client gives | Where it goes when carried over |
| --- | --- | --- |
| Operating expenses | Two lists, each with category, description, amount, payment frequency, relevant period and notes: **actual** expenses (already paid or incurred) and **projected** expenses (expected, not yet paid). Or a tick: "We have no additional operating expenses to report". | Actual: the Overhead tab (`expenses`), as overhead, with "Fixed or variable not set". Projected: `projected_expenses`, shown on the Overhead tab under "Projected figures from the client". |
| Product sales information | For each product and month: product (picked from the client's products, searchable), quantity sold, total sales revenue, reporting period. Typed one at a time or uploaded as a spreadsheet. Or a tick: "We have no sales records to provide yet". No customer names or individual transactions. | The Sales tab (`sales_summaries`), tied to the product record. These are the figures Sales Performance, Product Profitability and Menu Engineering already read. |
| Projected business figures | Projected monthly sales revenue, projected monthly operating expenses, relevant period, notes or assumptions. Optional: an established business submits it empty. | `projected_figures`, shown on the Overhead tab, where "Use for a projected rate" fills the projected overhead rate form. |

These replace the provisional "Operating costs" and "Sales history" sections; answers saved under those were moved to the new names by migration 026. This phase collects and connects the information only. No Price Insight, Break-Even or Menu Engineering feature was added or changed.

### Actual and projected are never mixed

- Every list says which it holds. The form definition marks it (`basis: 'actual' | 'projected'`), and the client and the reviewer both see an "Actual" or "Projected" tag beside the list.
- Projections have tables of their own (`projected_expenses`, `projected_figures`, migration 026). The tables that hold what happened (`expenses`, `revenue_periods`, `sales_summaries`) never receive a projected figure, so no existing total, rate or analysis can include one. A historical overhead rate reads `expenses` and `revenue_periods` only.
- A projection reaches the costing in one way: the consultant chooses "Use for a projected rate" on the Overhead tab, checks the figures and calculates a rate, which is stored and shown as Projected (`overhead_rates.method = 'projected'`, as before).
- An actual figure cannot be given for a month that has not come. A projection can be for any month.

### Rules worth knowing (phase 3)

- **Periods are months.** The reporting period of a sale and the relevant period of an expense or projection are picked from a list of months, because the Sales and Overhead tabs work by month. A client with figures for several months adds one record for each.
- **The original expense is kept.** `expenses.amount` and `expenses.frequency` hold what the client gave (1,800,000 a year); `monthly_amount` holds the comparable monthly figure worked out for analysis (annual ÷ 12, quarterly ÷ 3, weekly × 52 ÷ 12, daily × 365 ÷ 12). The submitted answers themselves are never changed by carry-over.
- **How a recurring expense is counted.** A cost paid regularly counts from its relevant period onwards. Where the client gives the same monthly expense for several months (September's electricity, then October's), each amount counts in its own month only. The same expense given for several months with another frequency is flagged for the team.
- **"Other" payment frequency** has no set conversion, so an actual expense with one is listed for the team to enter and a projected one is kept without a monthly figure. Nothing is guessed.
- **Nothing is classified for the client.** The client is not asked whether a cost is fixed or variable, and carry-over sets neither: the team decides on the Overhead tab.
- **A product that is not in the client's list.** In the product dropdown, "Not in your list? Type the product name" takes a typed name. The reviewer sees it tagged "Not in their list"; carried over, the line goes to the Sales tab as "Not matched", which keeps it out of the product analysis until the team matches it or adds the product.
- **A product is tied by id.** A sales record stores the product's id beside its name, as recipe lines do, so the link survives a rename.
- **Spreadsheet upload.** "Upload a spreadsheet" on Product sales information takes an Excel (.xlsx) or CSV file with the columns `period` (YYYY-MM), `product`, `quantity_sold` and `revenue` (`POST /v1/onboarding/submissions/sales_history/import`). Each row is checked as a typed record is; if any row is wrong nothing is added and the rows are named. "Download a template" gives a file listing the client's products. Any other file can still be attached under Supporting documents for the consultant to read.
- **Sales history is not a condition.** The section can be submitted with the "no sales records" tick, or marked not applicable by the team; the review says when fewer than three months were given.
- **Total revenue by month is not asked for.** The specified section asks for sales by product only, so revenue by month (which a historical overhead rate needs) is entered by the team on the Overhead tab. Answers saved under the provisional form's "Revenue by month" are still carried over.

## How an answer becomes a record

1. The client saves drafts as they go (each entry in a list is saved when it is added) and submits a section when it is complete.
2. Staff review it on the Onboarding tab. Rows that need attention are listed above the answers: a yield the client could not give, an ingredient bought by the pack with no pack size.
3. Staff validate the section, or ask for changes. A validated section can no longer be edited by the client.
4. "Carry over" writes the validated sections onto the business's own records, once. A name that already exists is left alone and reported, never added twice. Anything that cannot be read safely is listed, not guessed.

Rules worth knowing:

- **Costing currency** is the business's `currency`. It has nothing to do with the currency a fee is paid in (`service_requests.fee_currency`).
- **Ingredient purchase.** Bought by weight, volume or the piece, the quantity is the amount bought (10 kg). Bought by the pack (2 bags, pack size 25 kg), it becomes two packs of 25 kg, and "bag" is kept as the ingredient's own unit. A pack with no pack size cannot be costed and is left for staff. The price is read as the price for the whole purchase quantity.
- **Yield.** The client never works out a percentage: it is calculated from the two quantities, across units (10 kg to 7,000 g is 70%). "Not currently available" puts "Yield to decide" on the ingredient; recording a yield, or choosing "No yield adjustment is needed" in the ingredient's editor, clears it. Yield is carried over with the ingredient list or after it, never before.
- **Packaging cost each** is the price divided by the units contained in the purchase.
- **Recipe quantities** are for one batch. A line is carried over when its unit can be converted to the unit the ingredient is costed in (kilograms to grams, or the ingredient's own pack unit); a "ladle" of oil cannot, so that line is listed for the team to add.
- **Packaging per product** is multiplied by the saleable output to give the batch quantity (1 bag per pie, 28 saleable pies, 28 bags). Packaging per batch is used as given.
- **Selling price.** The price is recorded as the price of one unit of saleable output. A price given for the whole batch is divided by the saleable output, and the review says so. Prices for other sizes are kept in the product's notes and shown to the reviewer; a size with a different cost needs a product of its own.
- **Direct costs** are carried over as the cost of one batch. What the client wrote under "Quantity or frequency" stays in the cost's description, and the review asks the team to check any entry that has one. General salaries belong in operating costs.
- No preparation methods, cooking instructions or techniques are asked for; the recipe section only takes what goes into a batch and what comes out.
