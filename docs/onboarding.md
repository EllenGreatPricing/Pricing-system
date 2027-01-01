# Client onboarding

Each business has its own onboarding link (`<address>/onboard/<token>`), made on the business's Overview tab. Only the token's hash is stored, a new link replaces the old one, and the link stops working once the workspace is activated. Everything a client enters through it is saved against that one business; the database's tenant rules keep one client's answers from another's.

The form is defined in one place, [onboarding-forms.ts](../apps/api/src/lib/onboarding-forms.ts): sections, fields, choices, the note under each field, what a section needs before it can be submitted, and how each answer is read. The browser draws the form from that definition.

## The client portal (reworked 31 Dec 2026)

The questions, fields and guidance are unchanged; what changed is how the client moves through them.

- **Welcome.** The link opens on a page that greets the business by name, with one button (Get Started, or Continue once something is saved). The detail of the engagement stays in the invitation email.
- **Nine sections**, named as specified: Business Profile, Ingredient Information, Ingredient Yield Information, Packaging Information, Recipe Information, Other Direct Production Costs, Operating Expenses, Product Sales Information, Projected Sales. Supporting Documents and Review and Submit follow them in the menu.
- **Moving through.** A section menu on the left (a slide-in menu on a phone), the business name and a progress bar in the header, and Previous, Save Progress and Continue at the foot. Continue saves the section and says what is still unanswered; Save Progress saves it as it is. A record in a list is saved the moment it is added, and the saved records are listed under the entry form with Edit and Delete.
- **One submission.** Sections are no longer sent one by one. Review and Submit shows what was given in each section, says what any section still needs (`problems` in `GET /v1/onboarding/forms`), and sends every section together (`POST /v1/onboarding/submit`): all of them, or none if any is not ready. A section left empty is sent empty where the form allows it. The confirmation says plainly that submitting does not mean the costing is complete or approved; each section still waits for review as before.
- **After submission.** A submitted section can still be corrected: its Save Progress button becomes Submit Changes, which sends that section again. Sections the consultant asks to be changed are sent again from Review and Submit.
- **After completion.** The link stays open to the client after they submit and after the deadline. It closes when the workspace is activated (the client then signs in) or when a newer link replaces it.

### Countdown and timeline (31 Dec 2026, migrations 029 and 030)

- **The period.** Staff give each client a number of days (Overview tab, beside the onboarding link; `PUT /v1/businesses/:id/timeframe`), with the delivery date the client is told and an optional update shown in the portal. Only the date given to the client is stored, so no internal buffer can be shown.
- **The start.** The countdown begins once, when the client chooses Get Started (`POST /v1/onboarding/start`). The start and the deadline (start plus the days) are stored on the business, so closing the page, coming back or a new link never restarts it. Opening the link alone does not start it.
- **The clock.** The portal reads the stored deadline and the server's time together and counts down days, hours and minutes from those; the client's device is used only to count the seconds since the page was read. It never shows a negative time.
- **What the client sees.** The countdown and deadline in the header on every page, and an Overview and Timeline page with the start date, the deadline, the time remaining, the completion percentage and the nine stages (Onboarding Started, Business Information, Ingredient and Yield Information, Packaging Information, Recipe Information, Production Costs and Operating Expenses, Sales Information, Final Review and Submission, Onboarding Completed), each completed, ongoing or outstanding.
- **Completion.** The first time every section is with the consultant, the moment is recorded (`onboarding_submitted_at`), the countdown stops and the overview shows the completion message. Requests for changes after that appear on the overview under "Information requested"; the countdown does not start again.
- **Deadline reached.** The portal shows "Onboarding Deadline Reached", keeps everything saved and still lets the client finish. Staff see the same status on the Overview tab and can move the deadline with a reason (`POST /v1/businesses/:id/onboarding-deadline`); each change is kept on the business (`onboarding_deadline_log`) and in the activity log. Nothing is charged or rescheduled by the system: that follows the engagement terms.

### Client dashboard (31 Dec 2026)

The portal behind the onboarding link is the client's dashboard, not a form that closes. Once the client has started, the link opens on the dashboard; before that, on the welcome page.

- **Dashboard.** Business name and welcome, engagement status, countdown, deadline, completion percentage, outstanding information (each section still open, and what it needs), notifications and messages, and the onboarding timeline. While onboarding is open it leads with Continue Onboarding; once everything is submitted it shows the confirmation and the next stage.
- **Engagement status.** Seven statuses in the client's words: Onboarding in Progress, Onboarding Submitted, Under Review, Additional Information Required, Costing in Progress, Report Preparation, Completed. They are not a second status to keep in step: each is read from the team's own engagement status (spec 1.8), which moves as staff validate sections, build the costing and prepare the report (`clientStatus` in [onboarding.ts](../apps/api/src/routes/onboarding.ts)). A section sent back for changes reads as Additional Information Required until it is sent again.
- **Notifications and messages.** Requests for more information, the update staff write on the Overview tab, changes to the deadline (the new deadline, not the team's reason) and the milestones.
- **My Business.** The details on record and everything given in onboarding, section by section. A section the consultant has validated cannot be changed by the client, so figures already used in a costing are not altered from here.
- **Layout (from the client's mock-ups).** A short main menu (Dashboard, Onboarding, Food Costing, Reports, Price Management, My Business, Notifications, Support) with a help card at its foot. The header greets the business and carries the bell and an "Onboarding ends in N days" chip. The dashboard opens with a band holding the countdown (days, hours, minutes, seconds), the progress and the start and deadline; then the nine sections as a stepper, a status card with Continue Onboarding, the insight cards, engagement details, quick actions and the licence card. Onboarding pages carry a banner with "Step n of 9", the same stepper (with Supporting Documents and Review and Submit after the nine), the section's title on a bar, and the saved records as a table with Edit and Delete. Insight cards, the locked quick actions and the licence card show no figures or dates: the mock-ups' numbers were samples.
- **Why and tip panels.** Each section carries two short panels, "Why do we need this information?" and "Quick Tip" (`why` and `tip` in the form definition). The yield section's wording is from the client's mock-up; the other eight were drafted on 31 Dec 2026 and await the client's approval.
- **Menu for later.** Food Costing, Reports and Price Management are named in the menu and closed ("Not yet available"); food costing, profit analysis, break-even and the latest report are named as insight cards on the dashboard. No figures are shown for them. Today those results reach the client in the signed-in client portal after the workspace is activated; the onboarding link closes at that point and directs the client to sign in.
- **Not built here.** Licence payments and renewal, and client price management. The licence (start and expiry dates, expiry reminders, read-only access after expiry) already exists separately from onboarding, on the Overview tab.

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

The sections that attach to another wait for it: yield for the ingredient list, recipes for the ingredient and packaging lists, direct costs and product sales for the recipes. An entry whose list is not in yet waits, and follows when it arrives.

## Phase 3 sections (specified 25 Dec 2026)

| Section | What the client gives | Where it goes when carried over |
| --- | --- | --- |
| Operating expenses | Two lists, each with category, description, amount, payment frequency, relevant period and notes: **actual** expenses (already paid or incurred) and **projected** expenses (expected, not yet paid). Or a tick: "We have no additional operating expenses to report". | Actual: the Overhead tab (`expenses`), as overhead, with "Fixed or variable not set". Projected: `projected_expenses`, shown on the Overhead tab under "Projected figures from the client". |
| Product sales information | For each product and month: product (picked from the client's products, searchable), quantity sold, total sales revenue, reporting period. Typed one at a time or uploaded as a spreadsheet. Or a tick: "We have no sales records to provide yet". No customer names or individual transactions. | The Sales tab (`sales_summaries`), tied to the product record. These are the figures Sales Performance, Product Profitability and Menu Engineering already read. |
| Projected Sales (was "Projected business figures") | Projected monthly sales revenue, projected monthly operating expenses, relevant period, notes or assumptions. Optional: an established business submits it empty. | `projected_figures`, shown on the Overhead tab, where "Use for a projected rate" fills the projected overhead rate form. |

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

1. The client saves their progress as they go (each entry in a list is saved when it is added) and submits everything together from Review and Submit.
2. Staff review it on the Onboarding tab. Rows that need attention are listed above the answers: a yield the client could not give, an ingredient bought by the pack with no pack size.
3. Staff validate the section, or ask for changes. A validated section can no longer be edited by the client.
4. Each entry is written onto the business's own records by itself, as soon as the section is submitted or the team saves it (see "Onboarding is the source of the costing records" below). Validation is the team's review; it no longer gates the records. Anything that cannot be read safely is listed, not guessed.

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

## Onboarding is the source of the costing records (phase 2A, 1 Jan 2027, migration 031)

A business's information is entered once, in its onboarding, and the costing modules read it. The one-off "Carry over" step is gone.

| Onboarding section | Where its records are read |
| --- | --- |
| Business Profile | The business record (Overview) |
| Ingredient Information, Ingredient Yield Information | Ingredients |
| Packaging Information, Recipe Information, Other Direct Production Costs | Recipes & pricing (packaging list, products, each product's direct costs) |
| Operating Expenses | Overhead: actual expenses, and projected expenses apart from them |
| Product Sales Information | Sales (actual) |
| Projected Sales | Overhead and Sales, labelled Projected, never added to actual figures |

- **When.** The moment the client submits (or changes a submitted section), and the moment the team saves a section, whatever state it is in. A client's unsubmitted draft is not passed on. A section marked not applicable is left out. "Update the modules" on the Onboarding tab runs it on request.
- **One record per entry.** Every entry of every list carries an id. `onboarding_sync` ties it to the record made from it, so a second run makes nothing twice, and a rename still finds its record. A record already there under the same name is tied to the entry and left as it stands.
- **Only what changed.** An entry is written again only when it, or something it depends on, differs from what was last written. A recipe given before its ingredients gains its lines when they arrive; a sale given before its product is matched when the product arrives.
- **The team's own decisions are kept.** A changed expense keeps its fixed or variable classification. A changed ingredient keeps its density, piece weight and yield. A changed recipe replaces the lines that came from onboarding and keeps any the team added beside them.
- **Taken out of onboarding.** The record is retired (an expense, an unused ingredient or packaging item, a product with no approved costing), a sales line is voided, a direct cost is removed from its product. Nothing is erased. A record something still depends on is kept and the reason shown.
- **Costings.** A changed record recalculates the costings that use it, in the same step. An approved costing stays as approved in `versions`; its recipe is marked as changed until someone approves the new figures. The save reports which costings were recalculated.
- **What cannot be passed on** (an ingredient bought by the pack with no pack size, a payment frequency with no conversion) is listed on the Onboarding tab beside its section, and follows once the entry is corrected.
- **If it fails.** The client's submission or the team's save still stands; the failure is in the activity log and the page says so.
- **Before this migration.** Sections carried over earlier are tied to the records they made, which are left exactly as they are; only later changes to an entry are written.

### In the modules

- The team does not add ingredients, recipes, packaging or expenses in the modules: Add and Import are gone from the staff screens, and each points to its onboarding section ("Add or edit in onboarding", which opens that section's editor: `/onboarding?edit=<section>`).
- Records from onboarding are tagged "From onboarding". Details opens a record's full information under its row (Ingredients, Recipes).
- For such a record the team changes what the client gave (name, purchase, price, amount, month) in onboarding; the module form keeps only the costing decisions (yield and conversions on an ingredient, type and behaviour on an expense).
- Still in the modules: the recipe costing workspace, sales lines for later months, revenue by month, retire and restore, merge.
- The API routes that add records remain (`POST .../ingredients`, `.../recipes`, `.../expenses`): the client portal and the tests use them. The staff screens no longer call them.

### Earlier submissions and changes

`onboarding_versions` keeps a version of a section each time it is submitted, changed by the client after submission, changed by the team, validated, sent back, or marked not applicable: who, when, the answers as they then were, and what changed from the version before ("Ingredients: changed Rice (Current purchase price 20000 → 22000)"). The Onboarding tab lists them under "Earlier submissions and changes" for anyone who can open the business (`GET /v1/businesses/:id/onboarding-history`). Rows are never changed.

## The team changes a client's answers

On a business's Onboarding tab, each section has **Add or edit** (or **Enter information** for a
section the client has not started). It opens the client's own form for that section inside the
staff page: the same questions, choices and checks. Nothing is saved until **Save changes**.

- Needs the "Run onboarding" right. Saved by `PUT /v1/businesses/:id/submissions/:section`.
- The section keeps its state. A draft stays a draft; a submitted or validated section stays so
  and must still be complete after the change.
- A section marked not applicable cannot be edited until it is required again.
- A section stays open to the team at every stage, including after the workspace is activated.
- If the client or a colleague saved the section while it was open, the save is refused and
  the editor must be reopened from the latest answers.
- Every save is in the activity log as `submission.staff_edit`, with the answers that changed,
  and what it did to the costing records as `onboarding.sync`.
- The client sees the new answers in their portal. No email is sent.
- Adding a missing ingredient from inside a recipe, and reading sales from a spreadsheet, are
  offered to the client only. The team adds the ingredient in its own section first.

The business Overview page opens with a card for each of the business's pages (Onboarding,
Ingredients, Recipes & pricing, Overhead, Sales, Analysis, Reports), like the staff home page.
