# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Ellen Great Consulting staff** (SuperAdmin, Admins, Consultants) work on laptops at a desk. They onboard client food businesses, enter and check ingredient prices, recipes, overheads and sales, and prepare, approve and release costing reports. Sessions are long and data-entry heavy.
- **Business owners** (one client account per business, e.g. restaurants, bakeries, caterers in Nigeria) mostly use Android phones, often on mobile data. They check what each dish costs and what to charge, read released reports, update a few permitted figures (ingredient prices, current/proposed selling prices, sales), and export their data.
- **Prospective clients during onboarding** fill in business, menu, ingredient, cost and sales information through a private link before their workspace exists.

## Product Purpose

A costing and menu pricing system run by Ellen Great Consulting for its client food businesses. It turns ingredient purchases, recipes, direct costs and overheads into a cost per saleable portion, a suggested selling price, and a profit verdict for every item, then preserves approved costings as reports the owner can rely on. Success: every menu price covers its full cost and earns its target margin, and owners can see which items lose money.

## Positioning

Overhead is treated as a share of the selling price (total overhead ÷ total revenue), never added on top again, and costs follow the exact spec formulas with decimal arithmetic. Prices are prepared and checked by consultants, approved through a review workflow, and released to the owner as frozen, versioned reports.

## Operating Context

- **Engagement flow:** onboarding link → client submits sections and documents → consultant validates or requests corrections → workspace activated and licensed → costing work → report draft, review, approval, release.
- **Money:** Nigerian naira (₦), shown to 2 decimal places. Ingredients are bought in packs and units (kg, L, pieces); yield losses matter (trimmed meat, peeled vegetables).
- **Reports:** clients read released reports mostly on phones. Print and PDF matter less than a clear verdict.

## Capabilities and Constraints

- Backend API exists (Fastify + PostgreSQL with row-level security); the web app is a React SPA (`apps/web`) with three surfaces: staff console (`/staff`), client portal (`/portal`), onboarding (`/onboarding`).
- **Roles:** SuperAdmin, Admin, Consultant, Client. Clients may only edit permitted fields, and only while the workspace and licence are active.
- Calculation formulas are fixed in code; the UI never computes money with floating point.
- **Undecided:** the twelve engagement statuses and the onboarding form fields await the specification.

## Brand Commitments

Binding (the user pointed to https://ellengreat.com as the brand; values below were read from its CSS on 30 Nov 2026):

- **Brand colour: olive/forest green.** The site's named tokens:
  - Greens: forest `#1A2E1A`, moss `#3D5C2E`, sage `#7A9E6E`, fern `#B5C9A8`, mist `#D8E4D2`
  - Grounds: cream `#F5F0E8`, parchment `#EDE6D6`
  - Accents: gold `#C9A84C`, amber `#E8C96A`, bark `#5C3D1E`
  - Neutrals: stone `#9E9B8E`, ink `#1A1A14`
- **Logo:** the "EG" geometric monogram, fill `#0C4129` with a gold `#C9A84C` edge, plus the wordmark "Ellen Great Consulting" set in the display serif. Files: `apps/web/public/brand/mark.svg` and `apps/web/public/favicon.svg` (from ellengreat.com/brand/mark.svg).
- **Typefaces:** the site uses Cormorant Garamond and DM Mono, but these are **not** binding for the app. The user directed (30 Nov 2026) that the app use standard, world-class UI fonts. Only the brand colours and logo carry over from the website.
- **Standing preference (user, 30 Nov 2026):** no themed or metaphorical concept. The app should look and work like best-in-class business software, executed at full craft in the brand colours with the EG logo.
- **Site traits:** square corners, hairline rules, numbered process lists, dark forest panels with a gold left edge, botanical line drawings.
- **Voice:** calm, direct, systems-minded. Real line for this service: "Know what it costs. Know what to charge. Know what makes money." Tagline: "Great food brands are built, not improvised." Descriptor: "Food Operations Consultant".

## Evidence on Hand

- Demo data only (`apps/api/src/scripts/seed-demo.ts`, business "Mama Put Kitchen"). It is synthetic, so no real client names, testimonials or figures exist yet, and none may be invented as real.

## Product Principles

1. **Verdict first:** for owners, every item answers "am I making or losing money on this, and what should I charge?" before showing detail.
2. **Exact and explainable:** every figure traces to its inputs and formula, and approved reports never change.
3. **Desk for staff, phone for owners:** dense, fast data entry for consultants; light, readable, low-bandwidth screens for owners.
4. **Never leak across clients:** each business sees only its own data; internal notes stay internal.

## Accessibility & Inclusion

- Owners use mid-range Android phones on mobile data, so pages must be light and readable outdoors and in kitchens. Target WCAG 2.2 AA.
