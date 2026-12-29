# Ingredient costing

Part 1 of the food costing and pricing engine. The Ingredients tab holds one record per ingredient for each business; recipes take their ingredient costs from it.

## From purchase to unit cost

1. **Purchase.** So many of a unit: 25 kg, 2 bags, 1 carton. A pack says what one holds, in up to five steps, ending in a weight, a volume or a number of pieces. 1 carton holds 4 containers, and one container holds 5 litres.
2. **Conversion.** The whole purchase is turned into the standard measurement unit. Weight, volume and count are never exchanged for one another without a figure given for that ingredient: a density (g per ml), or what one piece weighs or holds. Without it the ingredient has no cost and says what is missing.
3. **Yield, only where it applies.** Usable ÷ original × 100, marked actual or estimated. It is kept as the proportion that was weighed, so it still holds when the next purchase is a different size.
4. **Effective unit cost.** Price ÷ usable quantity, or price ÷ purchase quantity where there is no yield. Recipes multiply by this cost as it is, so the yield is never taken twice.

Recipes work from the price and quantities at full precision, not from the rounded figure stored for display.

## Changing a price

Saving a price, purchase or yield recalculates every recipe that uses the ingredient, in the same transaction. The form shows each recipe's cost before and after first (`POST .../ingredients/preview`, which keeps nothing).

Each change adds a row to `ingredient_prices`: the price and effective unit cost before and after, the purchase, the yield and the date. The application cannot edit or delete those rows. Entries made before migration 027 recorded the price only, so their unit cost reads "Not recorded".

An approved recipe costing stays as it was approved, under Approved versions. The recipe is marked as changed until someone approves the new figures.

## Rules worth knowing

- A name can be in a business's list once. Adding it again, or importing it, is refused. Older duplicates can still be merged.
- A pack name that a recipe line uses cannot be removed from the ingredient.
- A client can record a new price, quantity, pack size, date and supplier on an existing ingredient. Units, conversions and yields stay with the consultant.
- A price given without a date is dated today.

## Where it lives

| What | Where |
| --- | --- |
| Conversion and unit cost formulas | `packages/engine/src/units.ts`, `costing.ts` |
| Purchase, packaging, yield and history as columns | `apps/api/src/lib/ingredient-costing.ts` |
| Recalculation | `apps/api/src/services/recalculate.ts` |
| Columns | `db/migrations/027_ingredient_costing.sql` |
| Screens | `apps/web/src/features/costing/Ingredient*.tsx` |
| Tests for each required scenario | `apps/api/test/ingredient-costing.test.ts` |

`pack_count`, `qty_per_pack` and `purchase_unit` are still what the costing multiplies out. They are written from the purchase, so the CSV import, onboarding and reports carry on as before.
