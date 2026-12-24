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

"Recipe information" replaces the provisional "Menu and products" section; answers saved under the old one were moved across by migration 025. The two sections after these (operating costs, sales history) are provisional until their phases are specified. Price Insight is not part of this phase: the selling price is only captured.

### How a recipe is linked to ingredients and packaging

- **One list, picked from.** The ingredient dropdown in a recipe is a searchable list built by the server from two places: the business's Ingredient Master (`ingredients`) and the ingredients in the client's own onboarding answers. A record in both is offered once. Packaging works the same way from `packaging_items` and the Packaging section, and "Applicable product" in direct costs from `recipes` and the Recipe section. Only the business behind the onboarding link is ever read.
- **The link is an id, not a name.** Each ingredient, packaging item and product a client enters carries its own id in the saved answers. A recipe line stores that id (or the master record's id) beside the name. When an entry is carried into the workspace, the record keeps the id in `onboarding_ref`, so the line still finds its record after either side is renamed. Entries saved before ids existed are matched by name.
- **Adding a missing one.** "Not in your list? Add a new ingredient" opens the Ingredient information questions in a dialog and saves the answer in that section (`POST /v1/onboarding/submissions/ingredients/items`), not with the recipe. The section keeps its status. Once the consultant has validated a list it is closed, and the client is told to ask their consultant.
- **No duplicates.** Carry-over never creates an ingredient or packaging item from a recipe. A line whose record is not in the workspace is listed for the team and left out; the rest of the product is still created.

The three sections that attach to another wait for it: yield for the ingredient list, recipes for the ingredient and packaging lists, direct costs for the recipes. "Carry over" skips a section whose list is not yet validated and says so.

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
