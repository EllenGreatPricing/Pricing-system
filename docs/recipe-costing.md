# Recipe and batch costing

Part 2 of the food costing and pricing engine. The Recipes tab lists a business's products; "Open costing" opens the workspace where a recipe is built and costed. Ingredient costs come from [ingredient costing](ingredient-costing.md).

## From ingredients to cost per unit sold

1. **Line cost.** Quantity × effective unit cost, after converting the recipe's unit to the ingredient's standard unit. The yield is already inside the effective unit cost and is not applied again.
2. **Total batch ingredient cost.** The sum of the lines. If any line cannot be costed, there is no total, and the line says what is wrong.
3. **Ingredient cost per saleable unit.** Total batch ingredient cost ÷ expected saleable output.

This is the ingredient cost only. Packaging, labour, other direct costs and overhead are added on the product costing sheet.

## Four quantities that are easily confused

| Quantity | Example | Column |
| --- | --- | --- |
| Original batch size | 10 kg of rice | `batch_size`, `batch_unit` |
| Expected production output | 20 kg cooked | `expected_output`, `production_unit` |
| Standard portion size | 500 g | `portion_qty`, `portion_unit` |
| Expected saleable output | 38 portions | `expected_saleable_output`, `output_unit` |

20 kg at 500 g is 40 portions in theory. The costing uses the 38 the consultant confirms. A saleable output larger than the production output allows is refused where the two units can be compared.

## Batch scaling

Scaling factor = new production batch size ÷ original batch size. Every quantity and cost moves by it, so the cost per unit stays the same. The new size is saved on the recipe as a plan; the recipe itself does not change. "Save as a separate recipe" makes a new draft at that size.

## Current and approved costs

A price change recalculates the recipes that use the ingredient. An approved costing stays as it was approved, and the costing sheet shows both. Changing the recipe starts a new draft version. Planning a batch or recording the current selling price does not.

A suggested price never replaces the current selling price.

## Rules worth knowing

- A recipe name can be used once in a business. Older duplicates are left alone until renamed.
- A missing ingredient is added to the ingredient list from the recipe line, so there is one record of it.
- A client can edit recipes, prices or ingredients only where their access includes it. Without it the workspace is read-only, apart from trying a different batch size.

## Where it lives

| What | Where |
| --- | --- |
| Scaling and portion formulas | `packages/engine/src/costing.ts` |
| The costing sheet: preview, workspace and saved sheet | `apps/api/src/services/costing-sheet.ts` |
| Recalculation | `apps/api/src/services/recalculate.ts` |
| Columns | `db/migrations/028_recipe_batch_costing.sql` |
| Screens | `apps/web/src/features/costing/Recipe*.tsx`, `CostingSheetPanel.tsx`, `DirectCostsEditor.tsx` |
| Tests | `apps/api/test/recipe-costing.test.ts` |
