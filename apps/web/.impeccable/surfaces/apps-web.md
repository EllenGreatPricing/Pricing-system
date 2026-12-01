---
version: 1
slug: "apps-web"
primary_target: "apps/web"
related_targets: []
---

## Scope

`apps/web`: staff console (`/staff`), client portal (`/portal`), onboarding (`/onboarding`), sign-in and password pages. Mode: Operate. Build path: code-led.

Cited adaptations:
- **Navigation:** the sidebar carries global navigation (businesses, team, activity log, recent businesses). A business's own sections (overview, onboarding, ingredients, recipes and pricing, overhead, sales, analysis, reports) are horizontal tabs, because every section is scoped to the one business being worked on.
- **Top bar:** the top bar names the current business as a plain label, not a switcher; switching happens through the sidebar's business list. A real switcher is deferred until staff hold more than a dozen businesses.
- **Owner verdicts:** these use today's selling price where one is recorded (API `current_*` fields), and the assessed price, labelled as such, where none is.

## Audience and job

- **Consultants:** on laptops; dense costing data entry and review.
- **Owners:** on Android phones; for each dish they need to know whether it makes or loses money and what to charge.

## Constraints

- Brand colours and the EG logo come from ellengreat.com.
- Fonts: Inter only (user's choice).
- Quality bar: Shopify admin and Stripe Dashboard.
- Must keep every route, feature, permission and API call already built.

## Direction contract

THESIS: Category-standard business software (the canon), executed at Shopify-admin and Stripe-dashboard craft in Ellen Great's forest, moss and gold. It refuses the themed concepts the user rejected, and refuses the generic grey SaaS kit whose only brand is a blue button.

OWN-WORLD: Forest `#1A2E1A` top bar carrying the gold-edged EG mark and the current business as a label. Light sidebar on a `#F3F4F0` sage-tinted ground; white cards with 12px radius and a hairline border plus a soft one-pixel lift. Inter throughout with tabular figures. Primary buttons in forest; gold `#C9A84C` only for overhead data and the logo's edge (focus ring and selection use moss and mist); moss for profit, red for loss, amber for warnings.

STORY: Staff see each business's state and the figures that need attention, then edit inline. Owners open the portal and see which dishes lose money and what to charge, then act or read the released report.

FIRST VIEWPORT: Forest top bar of 56px with the logo, business name and account menu. A 240px sidebar of global navigation (businesses, team, activity log, recent businesses); a business's sections are tabs. The page header holds the title and primary action at the right. Below it, a row of key figures, then the main card or table. The recipe page leads with the price build-up card. The portal home leads with "2 of 3 dishes lose money" and the dish verdict list.

FORM: canon (standing exit), the category standard. User benchmarks: Shopify admin and Stripe Dashboard. Signature move: the price build-up bar. It is scaled to whichever is larger, the price or the cost. A price tick marks the price, and any loss runs hatched beyond the tick. Today's price, when it differs, gets its own compact bar built at that price, because overhead moves with price. It is shown on every priced item. seed: e46342d30cbce338

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
