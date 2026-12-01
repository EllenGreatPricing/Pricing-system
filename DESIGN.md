---
name: Ellen Great Food Costing
description: Costing and menu pricing console for Ellen Great Consulting's client food businesses.
colors:
  forest: "#1a2e1a"
  forest-2: "#24402a"
  moss: "#3d5c2e"
  mist: "#d8e4d2"
  gold: "#c9a84c"
  slate: "#637064"
  ground: "#f3f4f0"
  surface: "#ffffff"
  surface-2: "#f8f9f6"
  surface-3: "#eef0ea"
  line: "#e3e6df"
  line-strong: "#cdd3c9"
  ink: "#18201a"
  ink-2: "#4a544b"
  ink-3: "#687268"
  on-forest: "#f3f6ef"
  on-forest-2: "#b9c8b3"
  profit: "#3d5c2e"
  ok-wash: "#e9f1e4"
  loss: "#b42318"
  loss-wash: "#fdeceb"
  warn: "#8a5a00"
  warn-wash: "#fcf3dc"
  info: "#2a5577"
  info-wash: "#e9f1f8"
  logo-fill: "#0C4129"
  logo-cream: "#f5f0e8"
  on-gold: "#2b2205"
  line-hover: "#b3bbae"
  press-shade: "rgba(0, 0, 0, 0.25)"
  recalc-flash: "rgba(232, 201, 106, 0.45)"
  danger-border: "#efc2bd"
  error-border: "#f3cbc6"
  error-text: "#7a1a12"
  warn-border: "#efdca8"
  warn-text: "#5c3d00"
  info-border: "#cddcea"
  info-text: "#1f4261"
  ok-border: "#cfe0c6"
  ok-text: "#23401a"
typography:
  display:
    fontFamily: "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "2rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.03em"
    fontFeature: "tnum"
  headline:
    fontFamily: "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 650
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  title:
    fontFamily: "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.015em"
  subtitle:
    fontFamily: "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  body:
    fontFamily: "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.45
  caption:
    fontFamily: "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.2
  wordmark:
    fontFamily: "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 650
    letterSpacing: "-0.01em"
  wordmark-auth:
    fontFamily: "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    letterSpacing: "-0.01em"
rounded:
  tick: "1px"
  bar: "3px"
  focus: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  card: "18px"
  xl: "24px"
  2xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.forest}"
    textColor: "{colors.surface}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "8px 14px"
    height: "34px"
  button-primary-hover:
    backgroundColor: "{colors.forest-2}"
    textColor: "{colors.surface}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "8px 14px"
    height: "34px"
  button-secondary-hover:
    backgroundColor: "{colors.surface-2}"
  button-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.loss}"
    rounded: "{rounded.md}"
    padding: "8px 14px"
  button-danger-hover:
    backgroundColor: "{colors.loss-wash}"
  button-ghost:
    textColor: "{colors.moss}"
    rounded: "{rounded.md}"
    padding: "6px 8px"
    height: "30px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "7px 10px"
    height: "36px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "18px"
  topbar:
    backgroundColor: "{colors.forest}"
    textColor: "{colors.on-forest}"
    height: "56px"
    padding: "0 16px"
  sidebar:
    backgroundColor: "{colors.ground}"
    width: "240px"
    padding: "16px 12px 20px"
  nav-item:
    textColor: "{colors.ink-2}"
    rounded: "{rounded.md}"
    padding: "6px 10px"
    height: "34px"
  nav-item-active:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.forest}"
  tab-active:
    textColor: "{colors.forest}"
    padding: "10px 12px"
  badge:
    backgroundColor: "{colors.surface-3}"
    textColor: "{colors.ink-2}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "3px 9px"
  badge-good:
    backgroundColor: "{colors.ok-wash}"
    textColor: "{colors.profit}"
  badge-bad:
    backgroundColor: "{colors.loss-wash}"
    textColor: "{colors.loss}"
  badge-warn:
    backgroundColor: "{colors.warn-wash}"
    textColor: "{colors.warn}"
  pricebar-track:
    backgroundColor: "{colors.surface-3}"
    rounded: "{rounded.md}"
    height: "40px"
  toast:
    backgroundColor: "{colors.forest}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    padding: "10px 16px"
---

# Design System: Ellen Great Food Costing

## Overview

**Creative North Star: "The Canon, in Forest and Gold"**

This is category-standard business software, built to the craft of Shopify admin and Stripe Dashboard, wearing Ellen Great's own colours and EG monogram. It carries no theme or metaphor. The structure is the familiar one: a forest top bar, a light sidebar for global navigation, horizontal tabs for the sections of one business, a page header with its primary action at the right, a strip of key figures, then cards and tables. The brand shows up in three places: the forest chrome, the moss and forest that carry every action and every profit, and gold reserved for overhead.

Density follows the user. Consultants at desks get compact 0.875rem body text, 34px controls and tables with 11px cell padding. Owners on Android phones get the same components restacked at a 900px breakpoint, with verdicts written as sentences ("2 of 3 dishes lose money") in the headline style. Every figure is set in Inter with tabular numerals so columns of naira line up.

The one signature is the price build-up bar. It turns each priced item into direct cost, overhead and profit laid end to end against a price tick, with any loss hatched in red past the tick. It appears wherever an item has a price, from the recipe page down to a 10px bar in a list row.

**Key Characteristics:**
- Forest top bar (56px) with the cream-filled, gold-edged EG mark; light sage-tinted ground; white cards.
- Inter only, tabular figures everywhere money appears, semibold (600–650) headings with slight negative tracking.
- Cards lift by a hairline ring plus a one-pixel shadow, not by a border colour or a heavy drop shadow.
- Meaning colours are fixed: moss is profit, red is loss, amber-brown is warning, blue is informational.
- The price build-up bar is the one custom visual and it uses the same scale everywhere.

## Colors

A deep forest and moss green palette from ellengreat.com on a cool, faintly sage-tinted neutral ground. Gold is used sparingly, and red appears only for losses.

### Primary
- **Ellen Great Forest** (forest): The top bar, public header, primary buttons, toasts, checkbox and radio accent colour, the active tab underline and the text of the active nav item. It is the brand's main colour in the chrome and the colour of every primary action.
- **Forest Hover** (forest-2): The hover state for primary buttons only.
- **Working Moss** (moss): Links, ghost-button text, the focus ring, input focus border, active nav icon. It shares its value with **Profit** (profit), which fills the profit segment of the build-up bar and colours positive amounts.

### Secondary
- **Overhead Gold** (gold): Used for overhead data, meaning the overhead segment of the build-up bar, its legend swatch and the MiniBar. Text placed on gold is a dark brown (#2b2205) for contrast.
- **Direct-Cost Slate** (slate): A grey-green used for the direct-cost segment of the build-up bar. White text on it passes 4.5:1.
- **Mist** (mist): Text selection background and the avatar disc in the top bar.

### Neutral
- **Sage Ground** (ground): The page background and the desktop sidebar.
- **Card White** (surface): Cards, inputs, secondary buttons, the active nav item and the active segmented button.
- **Quiet Fill** (surface-2): Table header background, row hover, disabled inputs.
- **Well** (surface-3): Default badge background, the empty track behind the build-up bar and MiniBar, the segmented control well.
- **Hairline** (line): Panel-head dividers, table row rules, tab baseline, ruled figure strips.
- **Strong Hairline** (line-strong): Input and secondary-button borders, scrollbar thumb.
- **Ink / Ink 2 / Ink 3** (ink, ink-2, ink-3): Primary text, secondary text (table headers, nav items, legend), and muted text (hints, sub-headings, figure labels, placeholder).
- **On Forest / On Forest 2** (on-forest, on-forest-2): Primary and secondary text on the forest top bar.

### Meaning
- **Loss Red** (loss) on **Loss Wash** (loss-wash): Losses, errors, danger buttons, invalid inputs, the hatched loss segment.
- **Warning Amber-Brown** (warn) on **Warn Wash** (warn-wash): Warning badges and banners, such as stale figures or corrections requested.
- **Info Blue** (info) on **Info Wash** (info-wash): Informational badges and banners only. It is never used as an action colour.
- **OK Wash** (ok-wash): Background of positive badges and OK banners.

### Tints
Each banner tone pairs its wash with a darker border and a deeper text colour in the same hue: **Error Border / Error Text** (error-border, error-text), **Warn Border / Warn Text** (warn-border, warn-text), **Info Border / Info Text** (info-border, info-text), **OK Border / OK Text** (ok-border, ok-text). **Danger Border** (danger-border) is the pale red edge of the danger button.

### Brand and Detail
- **EG Logo Green** (logo-fill): The monogram's own fill, from ellengreat.com/brand/mark.svg, used where the mark sits on a light ground (the sign-in page). On the forest top bar and public header the fill switches to **Logo Cream** (logo-cream). The gold edge stays in both.
- **On Gold** (on-gold): The dark brown text on the gold overhead segment.
- **Hover Hairline** (line-hover): Input border on hover, between line-strong and moss.
- **Press Shade** (press-shade): Black at 25%. Used for the top bar's bottom hairline shadow and the primary button's pressed inset.
- **Recalc Flash** (recalc-flash): Brand amber at 45%, the one-time highlight that fades from recalculated figures.

### Named Rules
**The Gold Means Overhead Rule.** Gold is a data colour for overhead. It is not a button colour, link colour or decorative accent. The only other gold in the build is the EG mark's edge and the brief amber flash on recalculated figures.

**The Fixed Meanings Rule.** Moss means profit and red means loss on every surface. A figure, badge or bar segment cannot use either colour for any other purpose.

## Typography

**Display Font:** Inter Variable (with system-ui, -apple-system, Segoe UI, Roboto fallback)
**Body Font:** Inter Variable (same stack)
**Label/Mono Font:** Inter for labels. A system monospace stack (ui-monospace, SFMono-Regular, Menlo, Consolas) is used only for one-time secrets such as 2FA keys.

**Character:** One neutral, highly legible UI face across the whole app. Hierarchy comes from weight and slight negative tracking rather than from a second typeface. Variable-weight steps (550, 650) give finer control than the usual regular/bold pair.

### Hierarchy
- **Display** (700, 2rem, -0.03em, tabular): The price total in the build-up card. It drops to 1.5rem below 900px.
- **Headline** (650, 1.5rem, line-height 1.2, -0.02em): Page titles (h1). The owner verdict line uses the same size at weight 700 and turns loss red when dishes lose money.
- **Title** (650, 1.25rem, line-height 1.25, -0.015em): Section titles (h2), sign-in card title, and key figure values in the figures strip (1rem on phones).
- **Subtitle** (600, 1rem, line-height 1.3): h3, dialog titles and empty-state titles. Card headers step down to 0.875rem at 650.
- **Body** (400, 0.875rem, line-height 1.45): All running text, table cells, inputs and buttons (buttons at 600). Explanatory paragraphs cap at 52–62ch.
- **Label** (600, 0.8125rem): Field labels, table headers, badges (550), legends, hints (400, muted).
- **Caption** (0.75rem): Sidebar group headings, account role, build-up tick labels, avatar initials.
- **Wordmark** (650, 0.9375rem, -0.01em): "Ellen Great" beside the mark in the top bar. **Wordmark Auth** (700, 1.125rem) is the same name on the sign-in page. Both are set in Inter, not the website's serif.

### Named Rules
**The Tabular Figures Rule.** Every money amount, quantity and percentage uses tabular numerals and right-aligns in tables and numeric inputs.

**The Sentence-Case Rule.** Headings, nav headings and table headers are sentence case at normal tracking. Hierarchy is carried by size and weight.

## Layout

The app shell is a grid: a sticky 56px forest top bar, then a 240px sticky sidebar beside a main column (24px 32px 72px padding, max 1360px). The sidebar holds global navigation (businesses, team, activity log, recent businesses). The sections of one business are horizontal tabs under the page header. Page headers put the title and subtitle at the left and status badges or the primary action at the right, aligned to the bottom edge.

Content stacks in 16px gaps (`stack`) or 8px gaps (`stack-sm`). Two-column areas use an auto-fit grid with 340px minimum columns, and forms use an auto-fit grid with 200px minimum columns and 14px/16px gaps. Cards use 18px padding. Key figures sit in an auto-fit strip with 150px minimum columns.

At 900px and below, the sidebar becomes a 300px (max 86vw) drawer that slides in from the left over a forest-tinted scrim, opened by a menu button in the top bar. The product name, account text and business label in the top bar are hidden. Main padding drops to 16px. Verdict rows go from two columns to one, and display and figure sizes step down one level. The public onboarding pages use a 1040px centred column under a plain forest header.

## Elevation & Depth

The system is a hybrid. Most of the hierarchy comes from tone: white cards sit on the sage ground, and the active nav item and active segmented button are white on that ground. Shadows are soft and green-tinted (rgba of forest). The standard card shadow combines a one-pixel drop with a hairline ring, so it works as a border and a lift together.

### Shadow Vocabulary
- **Card** (`box-shadow: 0 1px 2px rgba(26,46,26,0.06), 0 0 0 1px rgba(26,46,26,0.07)`): Every card, the standalone figures strip, the active nav item, the active segmented button, the QR frame.
- **Raised** (`box-shadow: 0 4px 12px rgba(26,46,26,0.08), 0 1px 3px rgba(26,46,26,0.08), 0 0 0 1px rgba(26,46,26,0.06)`): The sign-in card, which is the one card shown on its own on the ground.
- **Overlay** (`box-shadow: 0 24px 48px rgba(17,29,17,0.22), 0 4px 12px rgba(17,29,17,0.12)`): Dialogs, toasts and the open mobile drawer.
- **Top bar edge** (`box-shadow: 0 1px 0 rgba(0,0,0,0.25)`): The single hairline under the forest top bar.
- **Button bevel** (`box-shadow: inset 0 1px 0 rgba(255,255,255,0.12), 0 1px 2px rgba(17,29,17,0.25)`): Primary buttons only. On press it becomes an inset shadow and the button moves down 1px.

### Named Rules
**The No Card-in-Card Rule.** A figures strip placed inside a card loses its shadow and radius and becomes a band with hairlines above and below. Inside it, cells sit on a gap grid (20px column gap, 128px minimum columns, 12px vertical padding) with no dividers between them, so wrapped rows stay aligned.

## Shapes

Corners are gently rounded, and each radius matches the size of the element. Cards, dialogs and the sign-in card use 12px. Buttons, inputs, nav items, banners, toasts and the build-up track use 8px. File-picker buttons, segmented options and code blocks use 6px. MiniBars and legend swatches use 3px, and the MiniBar price tick 1px. The focus outline is drawn with a 4px corner. Badges are pills with a 6px dot in their text colour, and avatars are circles. Borders are 1px hairlines in `line` for structure, plus 2px underlines for the active tab. The EG monogram is the one sharp-cornered form. It is drawn with mitred joins and a gold stroke, and its fill is set to cream (#f5f0e8) on forest.

## Components

### Buttons
Solid and quiet, in the standard admin style.
- **Shape:** gently rounded (8px), 34px minimum height, 600 weight, 16px icons with a 6px gap.
- **Primary:** forest fill and border, white text, inner top highlight plus a 1px drop (button bevel).
- **Hover / Focus:** hover changes to forest-2 over 120ms with the ease-out curve. Pressing moves the button down 1px and insets the shadow. Focus uses the global 2px moss outline at 2px offset. Disabled is 50% opacity.
- **Secondary:** white with a strong hairline border and ink text, filling to surface-2 on hover.
- **Danger:** white with loss-red text and a pale red border, filling to loss-wash on hover.
- **Ghost:** transparent with moss text, 30px tall. On the forest bar the text is on-forest with a 10% white hover.
- **Small:** 28px tall, 0.8125rem.

### Chips (status badges)
- **Style:** pill (999px), 0.8125rem at 550, 3px 9px padding, with a 6px leading dot in currentColor.
- **State:** neutral (well and ink-2), good (ok-wash and moss), warn (warn-wash and warn), bad (loss-wash and loss), info (info-wash and info). Each status value has a fixed tone.

### Cards / Containers
- **Corner Style:** 12px.
- **Background:** surface white on the sage ground.
- **Shadow Strategy:** Card shadow (see Elevation & Depth).
- **Border:** none. The hairline ring in the shadow does that job. Headers are divided from bodies by a `line` rule.
- **Internal Padding:** 18px (header 14px 18px). Flush bodies hold edge-to-edge tables, and the table corners follow the card radius.

### Inputs / Fields
- **Style:** white, 1px strong-hairline border, 8px radius, 36px minimum height, 7px 10px padding, faint inner shadow. Labels sit above in 0.8125rem/600 ink. Hints and errors sit below in 0.8125rem. Numeric inputs right-align. Selects use a custom 16px chevron.
- **Focus:** the border turns moss and a 3px moss halo appears at 18% opacity.
- **Error / Disabled:** invalid fields get a loss-red border and a red halo on focus. Disabled fields fill with surface-2 and use muted text.

### Navigation
- **Top bar:** forest, 56px, holding the EG mark (20×28), the "Ellen Great" wordmark in Inter 650, the product name and current business as plain labels separated by 18%-white hairlines, and the account with a mist avatar at the right.
- **Sidebar:** items are 34px tall with an 18px lucide icon, ink-2 text at 550 and an 8px radius. Hover adds a 6% forest wash. The active item is a white card with the Card shadow, forest text and a moss icon. Group headings are caption size in ink-3.
- **Tabs:** ink-3 text at 550 on a hairline baseline. The active tab is forest with a 2px forest underline. The tab row scrolls horizontally on narrow screens with the scrollbar hidden.
- **Mobile:** the sidebar becomes a drawer (220ms ease-out slide, overlay shadow, 35% forest scrim).

### Tables
Header cells are surface-2, 0.8125rem/600 ink-2, with 9px 16px padding. Body cells have 11px 16px padding with hairline row rules and no rule after the last row. Clickable rows fill with surface-2 on hover. Numeric columns right-align with tabular figures.

### Banners, Toasts, Empty States
Banners use an 8px radius, a wash background, a tinted 1px border and darker text in the same hue (error, warn, info, ok). Toasts are forest blocks with an 8px radius and the Overlay shadow (loss red for errors) that rise in at the bottom centre over 240ms. Empty states are centred, with a 1rem/650 ink title, a muted paragraph up to 52ch and an optional button.

### Price Build-Up Bar (signature)
The bar is the one custom visual and the thing staff and owners read first on any priced item.
- **Scale:** the bar is scaled to the larger of the price and the full cost (direct plus overhead), so loss stays visible.
- **Track:** 40px tall, 8px radius, surface-3 well. Segments are laid end to end: direct cost in slate, overhead in gold (dark-brown text), profit in moss. Segments are separated by a 2px white inset and show 0.8125rem/650 white tabular values when wide enough.
- **Price tick:** a 2px ink rule that runs above the track and carries a caption-size "Price ₦…" label. Near the right edge the label flips to the inside. One bar shows one price. Today's price is never drawn as a second tick, because overhead is a share of the price and changes with it. It gets its own MiniBar built at that price instead.
- **Loss:** when cost exceeds price, the cost segments still run their full length and a loss overlay covers the overrun past the tick. The overlay is open 135° stripes (5px loss red, 5px transparent) inside a 2px inset loss-red outline, so the direct cost and overhead stay readable beneath it. A loss is never shown as a slice of the price.
- **Legend:** 10px swatches (3px radius) with ink-2 tabular amounts. The loss entry is loss red at 600.
- **Total:** the price sits above the bar at Display size with a muted label and margin.
- **MiniBar:** a 10px (or 12px full-width) version for list rows and verdict rows. It uses the same scale and colours, a 2px ink price tick with a 1px corner, open 3px/3px hatch stripes inside a 1px loss outline, and no labels. When today's price differs, it gets its own compact bar built at that price.
- **Motion:** segment widths animate over 500ms with the ease-out curve. Recalculated figures flash amber (rgba(232,201,106,0.45)) for 1.8s.

### Verdict and List Rows
Rows inside a card are divided by hairlines. A verdict row has the dish name, an earns/loses amount in moss or loss red at 650, a full-width MiniBar and a "Charge ₦…" line. List rows are at least 52px tall, with a 600 title, a muted 0.8125rem description and an 18px trailing chevron.

## Do's and Don'ts

### Do:
- **Do** use forest (#1a2e1a) for every primary button and for the top bar. There is one primary button per page header, at the right.
- **Do** set every money amount in Inter with tabular figures, right-aligned in tables and numeric inputs.
- **Do** show the price build-up bar (or its MiniBar) on every priced item, scaled to the larger of price and cost, with loss hatched past the price tick.
- **Do** lift cards with the Card shadow (hairline ring plus 1px drop) on the sage ground, and turn a figures strip inside a card into a ruled band.
- **Do** keep moss for profit and loss red (#b42318) for loss on every surface, paired with their washes for badges and banners.
- **Do** focus with a 2px moss outline (inputs use a moss border plus a 3px 18% moss halo).

### Don't:
- **Don't** use gold for buttons, links, focus or decoration. In data, gold means overhead.
- **Don't** introduce a blue primary or grey-only chrome. Info blue is for informational badges and banners only.
- **Don't** bring the website's Cormorant Garamond or DM Mono into the app. Inter is the only face (monospace only for secrets).
- **Don't** draw a loss as a slice inside the price. It runs hatched beyond the price tick.
- **Don't** nest a shadowed card inside another card.
- **Don't** use themed or metaphorical visual concepts. The look is the category standard in Ellen Great's colours and mark.
