# Food costing requests, payments and business creation

Development task B. A request for the Food Costing service made on ellengreat.com goes straight into this system, is reviewed here, paid through Paystack, and becomes a business account once the payment is verified.

```
ellengreat.com (Vercel)                         this system (Render)
───────────────────────                         ────────────────────
Food Costing form ──► /api/engagement ──signed──► POST /v1/intake/food-costing-requests
                      (saved first, in                    │  request FCR-00001, status New
                       fc_handoffs, then sent)            ▼
                                                 Requests section: review, approve (sets the fee),
                                                 send payment link ──► client opens /pay/<token>
                                                                              │
Paystack ◄────────────────────────── checkout, reference FCR-00001-1 ◄───────┘
   │ notification (one address per account: the website's)
   ▼
/api/webhook/paystack ──passed on untouched──► POST /v1/hooks/paystack
                                                          │ signature checked, then Paystack asked directly
                                                          ▼
                                                 Payment Confirmed ──► business created, Pending Review
```

## What each side does

**The website** remains where people find and ask for the service. For a food costing request it writes nothing to its general enquiries (`submissions`), creates no CRM contact and sends no admin email. It saves the request in `fc_handoffs`, sends it here signed with a shared secret, and sends it again later if this system could not be reached. Every other engagement request is handled exactly as before.

**This system** owns the request from then on: its reference, its status, the fee, the payment and the business.

## Statuses

| Status | How a request gets there |
|---|---|
| New Request | It arrives from the website |
| Under Review | A member of staff starts the review, or reopens a declined or withdrawn request |
| Awaiting Client Response | Staff are waiting to hear from the client |
| Approved | Staff approve it and set the fee. No business exists yet |
| Awaiting Payment | Staff send the client the payment link |
| Payment Confirmed | A payment is verified with Paystack. Nobody can set this by hand |
| Declined | Staff decline it, with a reason |
| Withdrawn | The client asked to stop |

Every change is kept in the request's history with who made it and when, and in the activity log.

## How a payment is verified

One function settles a payment (`checkPayment` in [apps/api/src/services/requests.ts](../apps/api/src/services/requests.ts)). Three things lead to it, and any of them is enough:

1. Paystack's notification, passed on by the website.
2. The client arriving back on the payment page.
3. A timer that asks Paystack every two minutes about payments still open.

Whichever comes first, the system asks Paystack itself about the reference and confirms only when all of these hold:

- Paystack reports the transaction as successful.
- The amount equals the fee exactly.
- The currency equals the fee's currency.
- The reference Paystack answers for is the one this system issued.
- The request is approved and awaiting payment.

A redirect, a message on the client's screen or a notification on its own never confirms anything. Money that arrives but fails a check (wrong amount, wrong currency, a request that was declined meanwhile, a second payment for a request already paid) is kept, marked "Needs attention" on the request, and announced to staff.

## What cannot be duplicated

| Repeated event | What stops a duplicate |
|---|---|
| The website sends the same request twice | `service_requests.external_id` is unique; the second send gets the existing reference back |
| Paystack sends the same notification again | The payment row is locked while it is settled; a settled payment is left alone. Each notification is stored once (`paystack_events.body_hash`) |
| Notification, return and timer arrive together | The same lock: exactly one confirms |
| Business creation is tried twice | `businesses.source_request_id` is unique: the database refuses a second business for a request |

## When something fails

| Situation | What happens |
|---|---|
| This system is unreachable when a request is made | The website keeps it and sends it again (next request, daily cron, or "Run now" in the website admin). The client still sees their confirmation |
| Paystack cannot be reached, or gives an incomplete answer | Nothing is concluded. The payment stays open and is asked about again by the timer |
| Payment verified, business creation fails | The payment stays confirmed. The reason is shown on the request, staff are told, and creation is retried by the timer and by "create the business now". The client is never asked to pay again |
| The contact email already signs in to another business | Creation is held with that reason. Correct the email on the request ("Correct details"), then retry |
| A notification names a payment this system does not know | Listed under "Payments that match no request" in the Requests section until someone records what was done |

## The business that is created

- Made from what the client sent: business name, contact name, email and phone. Type of business, number of menu items, the client's note and staff notes on the request are carried into the business's internal notes.
- It appears in the ordinary Businesses list, through the same creation code as "Add a business".
- Review status **Pending Review**. A reviewer checks the details, confirms the costing currency and marks it **Reviewed** (Overview tab).
- Its costing currency is the system default (Settings), whatever currency the fee was paid in.
- The Overview tab shows the request and the payment it came from.
- No onboarding link is sent. Onboarding is started by staff, as for any business.

"Add a business" is unchanged. A business added by hand starts as Reviewed.

## Business ID

Settings (Super Admin only) holds the format: a prefix, a separator, a number of digits and the next number. While the format is switched off, businesses are created without an ID. Once it is on, every new business gets the next ID, whether added by hand or created from a request. Changing the format affects only IDs issued afterwards; an ID already given never changes. Businesses created before the format was set can be given IDs in one step from the same page.

**No format has been chosen in the code.** It is off until the Super Admin saves the agreed one.

## Who can do what

Two rights on the Roles page, both on for Admins and off for Operators to begin with:

- **See food costing requests**: open the Requests section.
- **Handle food costing requests**: review, approve, decline, send the payment link, retry business creation.

Marking a business as reviewed needs "Create and edit business records". Settings is the Super Admin's.

## Setting it up

### 1. Database

Apply migrations 022 and 023 to Supabase as the owner before deploying (see [render.md](render.md), "Releasing a change that adds a migration").

### 2. This system (Render environment)

| Variable | Value |
|---|---|
| `PAYSTACK_SECRET_KEY` | The secret key of the Paystack account the website uses. Same account and same mode (test or live) as the website's key |
| `INTAKE_SECRET` | A random string of 32 characters or more: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `APP_BASE_URL` | Already set. The payment link and Paystack's return address are built from it |

Settings → Connections shows whether each is in place.

### 3. The website (Vercel environment)

| Variable | Value |
|---|---|
| `FC_SYSTEM_URL` | This system's address, no trailing slash, for example `https://app.ellengreat.com` |
| `FC_INTAKE_SECRET` | The same value as `INTAKE_SECRET` above |

Then run `npm run db:migrate` against the website's database (it adds the `fc_handoffs` table) and redeploy. Until both variables are set, food costing requests keep arriving in the website's general enquiries, so nothing is lost while this is being set up.

### 4. Paystack

Nothing changes in the dashboard. The webhook address stays `https://ellengreat.com/api/webhook/paystack`; the website passes on every notification whose reference begins `FCR-`. The currency of the fee must be one the Paystack account can charge.

### 5. Before clients use it

- **Email.** The acknowledgement, the payment link and the payment receipt are emails. While `MAIL_DRIVER` is `off`, staff copy the payment link from the screen and pass it on themselves.
- **Hosting plan.** On Render's free plan the service sleeps after 15 minutes: a request or notification arriving then waits about a minute, and the two-minute timer does not run while it sleeps. Use Starter or above.
- **The website's "coming soon" gate.** The Food Costing page is still behind it. Add `?preview=1` to the page address to use the form before launch; remove the gate (`initComingSoon` in `src/page.js` and `src/main.js`) to launch.

## Demonstration

With Paystack **test** keys on both sides.

1. Open `https://ellengreat.com/services/food-costing-pricing-profitability?preview=1`, press Get Started and submit the form.
2. In this system, open **Requests**. The request is there as New Request with its reference (FCR-…).
3. Check the website admin: no new enquiry, no admin email for it. Submit the general form on `/contact`: that one does arrive in the website admin as before.
4. Open the request. Press **Start review**, then **Approve** and enter the fee. The status is Approved; the Businesses list is unchanged.
5. Press **Send payment link**. The status is Awaiting Payment. Open the link (emailed, or copied from the screen).
6. Pay with a Paystack test card. You return to the payment page, which shows "Payment received".
7. Back on the request: status Payment Confirmed, the payment listed as "Paid and verified", and a link to the new business.
8. Open **Businesses**: the business is listed with its Business ID and "Pending review".
9. Open it. Check the details, confirm the costing currency, press **Mark as reviewed**.

To show the safeguards:

- **Repeated notification.** In the Paystack dashboard, resend the webhook for the transaction. The request still has one payment and one business.
- **Repeated request.** Covered by the automated tests (`the same request sent again is the same request`), since the form gives each submission its own id.
- **Creation failure.** Approve a request whose email already belongs to a business and pay it. The request reaches Payment Confirmed, shows "Needs attention" with the reason, and creates the business once the email is corrected and "create the business now" is pressed.
- **Manual creation.** Press **Add business**: it works as before and takes the next Business ID.

The same cases run automatically in [apps/api/test/task-b.test.ts](../apps/api/test/task-b.test.ts), against a stand-in for Paystack.
