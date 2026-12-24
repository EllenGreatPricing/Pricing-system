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

The three sections after these (menu and products, operating costs, sales history) are provisional until their phases are specified.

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
- No preparation methods or recipes are asked for.
