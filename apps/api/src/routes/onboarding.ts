import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppDeps } from '../app';
import { route } from '../guard';
import { audit } from '../lib/audit';
import { parse } from '../lib/validate';
import { notifyStaff, sendEmail } from '../lib/notify';
import { SIGNED_URL_TTL_SECONDS } from '../lib/storage';
import { AppError, badRequest, conflict, notFound } from '../errors';
import { D, costPerStandardUnit } from '@egf/engine';
import {
  ONBOARDING_FORMS, REGIONS, SECTIONS, SOURCES, UNLISTED, amount, buildRefs, entryProblem, monthName, planDirectCost, planExpenses, planIngredient, planPackaging, planProfile,
  planProjection, planRecipe, planSale, planYield, profileCurrency, profilePrefill, resolveRef, reviewNotes, submissionProblems, type MasterRecord, type RefSource,
} from '../lib/onboarding-forms';
import { parseCsv } from '../lib/csv';
import { flagRatesFor } from '../services/overhead';
import { advanceEngagement, setEngagementWithin } from '../lib/engagement';
import { recalculate } from '../services/recalculate';
import type { Queryable } from '../db/types';
import { canMeasure, packUnitsOf, recordCosting } from '../lib/ingredient-costing';
import { insertIngredient } from './costing';
import { insertSale } from './analysis';
import { checkUpload } from '../lib/filetype';

export { ONBOARDING_FORMS, SECTIONS, submissionProblems };

/**
 * Where each section of the full list stands. A section nobody has started has no row, so
 * it is reported here as not_started instead of being left out (fix list F2).
 */
export async function sectionStates(q: Queryable, businessId: string) {
  const rows = (await q.query('SELECT * FROM submissions WHERE business_id = $1', [businessId])).rows;
  return ONBOARDING_FORMS.map((f) => {
    const s = rows.find((r) => r.section === f.section);
    return {
      section: f.section, title: f.title, status: (s?.status ?? 'not_started') as string, submissionId: (s?.id ?? null) as string | null,
      submittedAt: s?.submitted_at ?? null, validatedAt: s?.validated_at ?? null, requestedChanges: s?.requested_changes ?? null,
      waivedReason: s?.waived_reason ?? null, waivedAt: s?.waived_at ?? null, importedAt: s?.imported_at ?? null,
    };
  });
}
const DONE = new Set(['validated', 'waived']);

const MASTER_TABLE: Record<RefSource, string> = { ingredients: 'ingredients', packaging: 'packaging_items', recipes: 'recipes' };
/**
 * What a recipe's dropdowns offer: this business's ingredient, packaging and product records,
 * together with the entries in its own onboarding answers. Nothing of any other business.
 */
async function loadRefs(q: Queryable, businessId: string, answers: Record<string, Record<string, unknown> | undefined>) {
  const master = {} as Record<RefSource, MasterRecord[]>;
  for (const source of Object.keys(SOURCES) as RefSource[]) {
    master[source] = (await q.query<MasterRecord>(
      `SELECT id, name, onboarding_ref${source === 'packaging' ? ', usual_qty::text, usual_per' : ''} FROM ${MASTER_TABLE[source]} WHERE business_id = $1 AND archived_at IS NULL`, [businessId])).rows;
  }
  return buildRefs(answers, master);
}
const answersOf = (submissions: { section: string; payload: unknown }[]) =>
  Object.fromEntries(submissions.map((s) => [s.section, (s.payload ?? {}) as Record<string, unknown>]));

/**
 * What stands between each section and submission, section by section. A section never opened
 * is checked as an empty answer, so an optional one is ready and a required one says what it needs.
 */
async function outstanding(q: Queryable, businessId: string, submissions: { section: string; status: string; payload: unknown }[], refs: Awaited<ReturnType<typeof loadRefs>>) {
  const withFile = new Set((await q.query<{ section: string }>(
    'SELECT DISTINCT section FROM documents WHERE business_id = $1 AND section IS NOT NULL AND deleted_at IS NULL', [businessId])).rows.map((r) => r.section));
  const out: Record<string, string[]> = {};
  for (const section of SECTIONS) {
    const s = submissions.find((x) => x.section === section);
    out[section] = s && DONE.has(s.status) ? [] : Object.values(submissionProblems(section, (s?.payload ?? {}) as Record<string, unknown>, withFile.has(section), refs));
  }
  return out;
}

/**
 * The engagement as the client is told it. The team's own status (spec 1.8) moves as they work:
 * validating sections, building the costing, preparing and approving the report. Each of those
 * is shown to the client under one of seven plain statuses. A section sent back for changes
 * reads as "Additional Information Required" until the client has sent it again.
 */
export const CLIENT_STATUSES = [
  { key: 'onboarding_in_progress', label: 'Onboarding in Progress', from: ['new_client', 'onboarding_initiated', 'information_pending'] },
  { key: 'onboarding_submitted', label: 'Onboarding Submitted', from: ['information_submitted'] },
  { key: 'under_review', label: 'Under Review', from: ['under_internal_review'] },
  { key: 'costing_in_progress', label: 'Costing in Progress', from: ['assessment_in_progress'] },
  { key: 'report_preparation', label: 'Report Preparation', from: ['internal_review_and_approval', 'ready_for_handover'] },
  { key: 'completed', label: 'Completed', from: ['client_workspace_activated', 'completed'] },
] as const;
export function clientStatus(engagement: string | null | undefined, changesRequested: boolean) {
  const at = Math.max(0, CLIENT_STATUSES.findIndex((s) => (s.from as readonly string[]).includes(engagement ?? '')));
  const steps = CLIENT_STATUSES.map((s) => s.label);
  return changesRequested
    ? { key: 'additional_information_required', label: 'Additional Information Required', step: at, steps }
    : { key: CLIENT_STATUSES[at]!.key, label: CLIENT_STATUSES[at]!.label, step: at, steps };
}

/** Onboarding is completed the first time every section is with the consultant: the countdown stops there, and the moment is kept. */
const markCompleted = (q: Queryable, businessId: string) =>
  q.query('UPDATE businesses SET onboarding_submitted_at = now() WHERE id = $1 AND onboarding_submitted_at IS NULL', [businessId]);

/** Every section is validated or waived: those who activate workspaces are told (spec 1.16). */
async function workspaceReady(q: Queryable, businessId: string, actorId: string | null) {
  const b = (await q.query('SELECT business_name, workspace_status FROM businesses WHERE id = $1', [businessId])).rows[0];
  if (b?.workspace_status !== 'pending') return;
  await notifyStaff(q, { event: 'workspace_ready', businessId, audience: ['team', 'super_admin'], exclude: actorId, payload: { businessName: b.business_name } });
}
/** Sections still standing between this business and activation. */
export const sectionsOutstanding = async (q: Queryable, businessId: string) =>
  (await sectionStates(q, businessId)).filter((s) => !DONE.has(s.status));

export const ALLOWED_MIME = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function onboardingRoutes(app: FastifyInstance, { storage, mailer }: AppDeps) {
  const ONB = { auth: 'onboarding' } as const;

  // ── Client side (onboarding link token in X-Onboarding-Token) ────────
  route(app, 'GET', '/v1/onboarding/forms', ONB, async (req) =>
    req.tx(async (q) => {
      // What the business record already holds: shown to the client, and the starting answers for the profile.
      const b = (await q.query(
        `SELECT business_name, client_name, contact_email, contact_phone, business_code, currency, business_type, operating_models, country, region, city, address,
                onboarding_days, onboarding_started_at, onboarding_due_at, onboarding_submitted_at, onboarding_client_note, onboarding_deadline_log, engagement_status,
                delivery_due_on::text AS delivery_due_on, now() AS server_now
           FROM businesses WHERE id = $1`, [req.businessId])).rows[0];
      const submissions = (
        await q.query('SELECT id, section, payload, status, requested_changes, submitted_at, updated_at FROM submissions WHERE business_id = $1', [req.businessId])
      ).rows;
      const documents = (
        await q.query('SELECT id, filename, mime, size, section, created_at FROM documents WHERE business_id = $1 AND deleted_at IS NULL AND client_visible', [req.businessId])
      ).rows;
      const profile = submissions.find((s) => s.section === 'business_profile')?.payload as Record<string, unknown> | undefined;
      const refs = await loadRefs(q, req.businessId!, answersOf(submissions));
      return {
        businessName: b?.business_name,
        business: { businessName: b?.business_name, clientName: b?.client_name, contactEmail: b?.contact_email, contactPhone: b?.contact_phone, businessCode: b?.business_code },
        // Prices in the form are labelled with the costing currency the client has chosen, or the one on record.
        currency: (profile && profileCurrency(profile)) || b?.currency || 'NGN',
        prefill: { business_profile: profilePrefill(b ?? {}) },
        regions: REGIONS,
        // The client's own ingredients, packaging and products, for the dropdowns that pick from them.
        refs,
        // The countdown: the days given, when the client started, the stored deadline and when they
        // submitted. `now` is the server's clock, so the time remaining never depends on the client's device.
        timeline: {
          days: b?.onboarding_days ?? null, startedAt: b?.onboarding_started_at ?? null, dueAt: b?.onboarding_due_at ?? null,
          submittedAt: b?.onboarding_submitted_at ?? null, deliveryDueOn: b?.delivery_due_on ?? null, note: b?.onboarding_client_note ?? null, now: b?.server_now,
          // The client is told that the deadline moved and to when, not the team's reason for it.
          deadlineChanges: ((b?.onboarding_deadline_log ?? []) as { at: string; to: string }[]).map((c) => ({ at: c.at, to: c.to })),
        },
        // Where the engagement stands, in the client's words. It follows the team's own work.
        engagement: clientStatus(b?.engagement_status, submissions.some((s) => s.status === 'correction_requested')),
        // What each section still needs before it can be sent, for the review page. A section the
        // consultant has checked or waived needs nothing.
        problems: await outstanding(q, req.businessId!, submissions, refs),
        forms: ONBOARDING_FORMS, submissions, documents,
      };
    }),
  );

  route(app, 'PUT', '/v1/onboarding/submissions/:section', ONB, async (req) => {
    const { section } = parse(z.object({ section: z.enum(SECTIONS) }), req.params);
    const body = parse(z.object({ payload: z.record(z.unknown()), submit: z.boolean().default(false) }), req.body);
    if (JSON.stringify(body.payload).length > 500_000) throw badRequest('Submission is too large', { payload: 'Too large' });
    return req.tx(async (q) => {
      const existing = (await q.query('SELECT id, status FROM submissions WHERE business_id = $1 AND section = $2 FOR UPDATE', [req.businessId, section])).rows[0];
      if (existing?.status === 'validated') throw conflict('This section has been validated and can no longer be changed', 'ALREADY_VALIDATED');
      if (existing?.status === 'waived') throw conflict('This section has been marked as not applicable to your business. Contact your consultant if that is wrong.', 'SECTION_WAIVED');
      if (body.submit) {
        const hasDocument = (await q.query('SELECT 1 FROM documents WHERE business_id = $1 AND section = $2 AND deleted_at IS NULL LIMIT 1', [req.businessId, section])).rows.length > 0;
        const others = (await q.query('SELECT section, payload FROM submissions WHERE business_id = $1 AND section <> $2', [req.businessId, section])).rows;
        const refs = await loadRefs(q, req.businessId!, { ...answersOf(others), [section]: body.payload });
        const problems = submissionProblems(section, body.payload, hasDocument, refs);
        const list = Object.values(problems);
        if (list.length) {
          throw badRequest(`This section is not ready to submit: ${list.join('; ')}. Save it as a draft and come back to it.`, problems);
        }
      }
      const status = body.submit ? 'submitted' : existing?.status === 'correction_requested' ? 'correction_requested' : 'pending';
      const row = (
        await q.query(
          `INSERT INTO submissions (business_id, section, payload, status, submitted_at)
           VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'submitted' THEN now() END)
           ON CONFLICT (business_id, section) DO UPDATE SET payload = EXCLUDED.payload, status = EXCLUDED.status,
             submitted_at = COALESCE(EXCLUDED.submitted_at, submissions.submitted_at)
           RETURNING id, section, payload, status, requested_changes, submitted_at, row_version`,
          [req.businessId, section, JSON.stringify(body.payload), status],
        )
      ).rows[0];
      const counts = (
        await q.query<{ submitted: number }>(
          `SELECT count(*) FILTER (WHERE status IN ('submitted','validated','waived'))::int AS submitted FROM submissions WHERE business_id = $1 AND section = ANY($2::text[])`,
          [req.businessId, SECTIONS],
        )
      ).rows[0]!;
      const next = counts.submitted >= SECTIONS.length ? 'information_submitted' : 'information_pending';
      if (counts.submitted >= SECTIONS.length) await markCompleted(q, req.businessId!);
      await setEngagementWithin(q, req.businessId!, next, ['new_client', 'onboarding_initiated', 'information_pending', 'information_submitted']);
      if (body.submit) {
        const form = ONBOARDING_FORMS.find((f) => f.section === section)!;
        await notifyStaff(q, { event: existing?.status === 'correction_requested' ? 'correction_submitted' : 'information_submitted', businessId: req.businessId!,
          audience: ['team'], payload: { section, sectionTitle: form.title } });
        // Spec 1.16 "information submission received": one confirmation to the client once every
        // section is in (and again after a requested correction), not one email per section.
        if (counts.submitted >= SECTIONS.length) {
          const b = (await q.query('SELECT contact_email, business_name FROM businesses WHERE id = $1', [req.businessId])).rows[0];
          if (b?.contact_email) {
            await sendEmail(q, mailer, {
              to: b.contact_email, template: 'submission_received', subject: `We have your information for ${b.business_name}`,
              text: existing?.status === 'correction_requested'
                ? `Thank you. We have received your corrected "${form.title}" section. Your consultant will review it and contact you if anything else is needed.`
                : 'Thank you. We have received all your onboarding information. Your consultant will review it and contact you if anything else is needed.',
              businessId: req.businessId, payload: { section },
            });
          }
        }
      }
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: body.submit ? 'submission.submit' : 'submission.save', entity: 'submissions', entityId: row.id });
      return row;
    });
  });

  /**
   * The client chooses Get Started: the countdown begins, once. The deadline is the start plus
   * the days this client was given, and is stored, so closing the page or coming back later
   * never restarts it. Called again, it changes nothing.
   */
  route(app, 'POST', '/v1/onboarding/start', ONB, async (req) =>
    req.tx(async (q) => {
      const started = (await q.query(
        `UPDATE businesses SET onboarding_started_at = now(),
           onboarding_due_at = CASE WHEN onboarding_days IS NOT NULL THEN now() + make_interval(days => onboarding_days) END
         WHERE id = $1 AND onboarding_started_at IS NULL RETURNING onboarding_started_at, onboarding_due_at`, [req.businessId])).rows[0];
      if (started) {
        await setEngagementWithin(q, req.businessId!, 'information_pending', ['new_client', 'onboarding_initiated']);
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'onboarding.start', entity: 'businesses', entityId: req.businessId, after: started });
      }
      const b = (await q.query('SELECT onboarding_started_at, onboarding_due_at FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      return { startedAt: b.onboarding_started_at, dueAt: b.onboarding_due_at };
    }),
  );

  /**
   * The client's one submission, from the review page: every section that is not already with
   * the consultant is sent together, or none is. A section left empty is sent empty where the
   * form allows that. Sending does not validate anything: each section still waits for review.
   */
  route(app, 'POST', '/v1/onboarding/submit', ONB, async (req) =>
    req.tx(async (q) => {
      const subs = (await q.query('SELECT id, section, status, payload FROM submissions WHERE business_id = $1 FOR UPDATE', [req.businessId])).rows;
      const refs = await loadRefs(q, req.businessId!, answersOf(subs));
      const problems = await outstanding(q, req.businessId!, subs, refs);
      const blocked = ONBOARDING_FORMS.filter((f) => problems[f.section]!.length > 0);
      if (blocked.length) {
        throw badRequest(`Some sections are not ready to submit: ${blocked.map((f) => f.title).join(', ')}. Complete them, then submit again.`,
          Object.fromEntries(blocked.map((f) => [f.section, problems[f.section]!.join('; ')])));
      }
      const sending = ONBOARDING_FORMS.filter((f) => !['submitted', 'validated', 'waived'].includes(subs.find((s) => s.section === f.section)?.status ?? ''));
      if (!sending.length) throw conflict('Your information has already been submitted', 'ALREADY_SUBMITTED');
      const corrected = sending.filter((f) => subs.find((s) => s.section === f.section)?.status === 'correction_requested');
      for (const f of sending) {
        const row = (await q.query(
          `INSERT INTO submissions (business_id, section, payload, status, submitted_at) VALUES ($1, $2, '{}'::jsonb, 'submitted', now())
           ON CONFLICT (business_id, section) DO UPDATE SET status = 'submitted', submitted_at = now() RETURNING id`,
          [req.businessId, f.section])).rows[0];
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'submission.submit', entity: 'submissions', entityId: row.id });
      }
      await setEngagementWithin(q, req.businessId!, 'information_submitted', ['new_client', 'onboarding_initiated', 'information_pending', 'information_submitted']);
      await markCompleted(q, req.businessId!);
      // The team hears once about a first submission, and section by section about corrections.
      const first = sending.filter((f) => !corrected.includes(f));
      if (first.length) {
        await notifyStaff(q, { event: 'information_submitted', businessId: req.businessId!, audience: ['team'],
          payload: first.length === 1 ? { section: first[0]!.section, sectionTitle: first[0]!.title } : { section: 'all', sectionTitle: `${first.length} onboarding sections` } });
      }
      for (const f of corrected) {
        await notifyStaff(q, { event: 'correction_submitted', businessId: req.businessId!, audience: ['team'], payload: { section: f.section, sectionTitle: f.title } });
      }
      const b = (await q.query('SELECT contact_email, business_name FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      if (b?.contact_email) {
        await sendEmail(q, mailer, {
          to: b.contact_email, template: 'submission_received', subject: `We have your information for ${b.business_name}`,
          text: first.length
            ? 'Thank you. We have received your onboarding information. It will now be reviewed by Ellen Great Consulting, and we will contact you if anything else is needed. Receiving your information does not mean your food costing has been completed or approved.'
            : `Thank you. We have received your corrected information (${corrected.map((f) => f.title).join(', ')}). It will be reviewed, and we will contact you if anything else is needed.`,
          businessId: req.businessId, payload: { sections: sending.map((f) => f.section) },
        });
      }
      return { submitted: sending.map((f) => f.section) };
    }),
  );

  /**
   * An ingredient or packaging item that turns out to be missing while a recipe is being
   * entered is added to its own section from there: one more entry in that section's list, not
   * a second copy kept with the recipe. The section keeps its status, so a list already sent
   * for review stays sent, with the new entry in it.
   */
  route(app, 'POST', '/v1/onboarding/submissions/:section/items', ONB, async (req, reply) => {
    const { section } = parse(z.object({ section: z.enum(['ingredients', 'packaging']) }), req.params);
    const body = parse(z.object({ row: z.record(z.string().max(1000)) }), req.body);
    const form = ONBOARDING_FORMS.find((f) => f.section === section)!;
    const field = form.fields.find((f) => f.type === 'list')!;
    const row = await req.tx(async (q) => {
      const existing = (await q.query('SELECT id, status, payload FROM submissions WHERE business_id = $1 AND section = $2 FOR UPDATE', [req.businessId, section])).rows[0];
      if (existing?.status === 'validated' || existing?.status === 'waived') {
        throw conflict(`Your ${form.title.toLowerCase()} has already been checked by your consultant, so nothing can be added to it here. Ask your consultant to add this one for you.`, 'ALREADY_VALIDATED');
      }
      const payload = (existing?.payload ?? {}) as Record<string, unknown>;
      const rows = Array.isArray(payload[field.key]) ? (payload[field.key] as unknown[]) : [];
      const problem = entryProblem(section, body.row, rows);
      if (problem) throw badRequest(problem, { row: problem });
      const added: Record<string, string> = { ...body.row, id: body.row.id || randomUUID() };
      const next = JSON.stringify({ ...payload, [field.key]: [...rows, added] });
      if (next.length > 500_000) throw badRequest('This list is too large', { row: 'Too large' });
      const saved = existing
        ? (await q.query('UPDATE submissions SET payload = $2 WHERE id = $1 RETURNING id', [existing.id, next])).rows[0]
        : (await q.query(`INSERT INTO submissions (business_id, section, payload, status) VALUES ($1, $2, $3, 'pending') RETURNING id`, [req.businessId, section, next])).rows[0];
      if (!existing) await setEngagementWithin(q, req.businessId!, 'information_pending', ['new_client', 'onboarding_initiated', 'information_pending']);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'submission.add_item', entity: 'submissions', entityId: saved.id, after: { section, name: added.name } });
      return added;
    });
    return reply.code(201).send({ section, row });
  });

  /**
   * Sales records read from a spreadsheet, so a client with months of figures does not type them
   * one by one. Each row becomes one more entry in the list, checked exactly as a typed one is. A
   * product is matched to the client's own products by name; one that matches nothing is kept
   * under the name given and flagged for internal review. If any row is wrong, nothing is added.
   */
  const UPLOAD_COLUMNS: Record<string, string[]> = {
    period: ['period', 'reporting period', 'reporting_period', 'month'],
    product: ['product', 'product name', 'product_name'],
    qtySold: ['quantity_sold', 'quantity sold', 'qty_sold', 'quantity'],
    revenue: ['revenue', 'total sales revenue', 'total_sales_revenue', 'sales revenue'],
  };
  route(app, 'POST', '/v1/onboarding/submissions/:section/import', ONB, async (req, reply) => {
    const { section } = parse(z.object({ section: z.enum(['sales_history']) }), req.params);
    if (typeof req.body !== 'string') throw badRequest('Send the file as text/csv');
    const { header, rows } = parseCsv(req.body);
    const form = ONBOARDING_FORMS.find((f) => f.section === section)!;
    const field = form.fields.find((f) => f.upload)!;
    const absent = Object.entries(UPLOAD_COLUMNS).filter(([, names]) => !names.some((n) => header.includes(n))).map(([, names]) => names[0]);
    if (absent.length) throw badRequest(`The file needs a first row naming its columns: ${field.upload!.columns.join(', ')}. Missing: ${absent.join(', ')}.`, { file: 'Missing columns' });
    if (rows.length === 0 || rows.length > 2000) throw badRequest('The file needs between 1 and 2,000 rows under its heading row', { file: 'No rows' });
    const cell = (r: Record<string, string>, key: string) => UPLOAD_COLUMNS[key]!.map((n) => r[n]).find((v) => v !== undefined && v !== '') ?? '';
    const result = await req.tx(async (q) => {
      const subs = (await q.query('SELECT id, section, status, payload FROM submissions WHERE business_id = $1 FOR UPDATE', [req.businessId])).rows;
      const existing = subs.find((s) => s.section === section);
      if (existing?.status === 'validated' || existing?.status === 'waived') {
        throw conflict(`Your ${form.title.toLowerCase()} has already been checked by your consultant, so nothing can be added to it here.`, 'ALREADY_VALIDATED');
      }
      const refs = await loadRefs(q, req.businessId!, answersOf(subs));
      const payload = (existing?.payload ?? {}) as Record<string, unknown>;
      const current = Array.isArray(payload[field.key]) ? (payload[field.key] as Record<string, unknown>[]) : [];
      const added: Record<string, string>[] = [];
      const errors: { row: number; problem: string }[] = [];
      let blank = 0;
      rows.forEach((r, i) => {
        const product = cell(r, 'product');
        const qtySold = cell(r, 'qtySold');
        const revenue = cell(r, 'revenue');
        // A row of the template that was never filled in: a product with no figures.
        if (!qtySold && !revenue) { blank++; return; }
        const known = resolveRef(refs.recipes, '', product);
        // A date in the period column (2026-11-01) means its month.
        const row = { product: known?.name ?? product, productId: known?.value ?? UNLISTED, qtySold: amount(qtySold) ?? qtySold, revenue: amount(revenue) ?? revenue, period: cell(r, 'period').slice(0, 7) };
        const problem = entryProblem(section, row, [...current, ...added], refs);
        if (problem) errors.push({ row: i + 2, problem });
        else added.push(row);
      });
      if (errors.length) return { errors };
      if (!added.length) throw badRequest('No row in the file has a quantity sold or a revenue figure, so there was nothing to add', { file: 'No figures' });
      const next = JSON.stringify({ ...payload, none: '', [field.key]: [...current, ...added] });
      if (next.length > 500_000) throw badRequest('This list is too large', { file: 'Too large' });
      const saved = existing
        ? (await q.query('UPDATE submissions SET payload = $2 WHERE id = $1 RETURNING id', [existing.id, next])).rows[0]
        : (await q.query(`INSERT INTO submissions (business_id, section, payload, status) VALUES ($1, $2, $3, 'pending') RETURNING id`, [req.businessId, section, next])).rows[0];
      if (!existing) await setEngagementWithin(q, req.businessId!, 'information_pending', ['new_client', 'onboarding_initiated', 'information_pending']);
      const unmatched = [...new Set(added.filter((r) => r.productId === UNLISTED).map((r) => r.product))];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'submission.import', entity: 'submissions', entityId: saved.id, after: { section, added: added.length, unmatched: unmatched.length } });
      return { added: added.length, unmatched, blank, rows: [...current, ...added] };
    });
    if ('errors' in result) {
      return reply.code(400).send({ code: 'IMPORT_INVALID', message: `${result.errors!.length} ${result.errors!.length === 1 ? 'row has a problem' : 'rows have problems'}, so nothing was added. Correct the file and upload it again.`, rows: result.errors });
    }
    return reply.code(201).send(result);
  });

  /**
   * One upload path for the onboarding link, the client portal (fix list L16) and staff (U9):
   * size, type and contents are checked the same way, and the team is told.
   */
  async function receiveDocument(req: FastifyRequest, uploadedByType: 'onboarding' | 'client' | 'staff') {
    const file = await req.file({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
    if (!file) throw badRequest('Attach a file', { file: 'Required' });
    if (!ALLOWED_MIME.has(file.mimetype)) throw badRequest('This file type is not accepted', { file: file.mimetype });
    const data = await file.toBuffer();
    if (file.file.truncated) throw new AppError(413, 'FILE_TOO_LARGE', 'Files must be 10 MB or smaller');
    const wrong = checkUpload(file.filename, file.mimetype, data);
    if (wrong) throw badRequest(wrong, { file: file.filename });
    const sectionField = file.fields.section as { value?: string } | undefined;
    const section = sectionField?.value && SECTIONS.includes(sectionField.value) ? sectionField.value : null;
    // A staff upload is internal unless the uploader shares it now; the client's own are always theirs to see.
    const shareField = file.fields.clientVisible as { value?: string } | undefined;
    const clientVisible = uploadedByType !== 'staff' || shareField?.value === 'true';
    const filename = file.filename.replace(/[^\w.\- ]/g, '_').slice(0, 200) || 'upload';
    const key = `businesses/${req.businessId}/documents/${randomUUID()}`;
    await storage.put(key, data);
    return req.tx(async (q) => {
      const d = (
        await q.query(
          `INSERT INTO documents (business_id, storage_key, filename, mime, size, section, uploaded_by, uploaded_by_type, client_visible, shared_by, shared_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $8 = 'staff' AND $9 THEN $7::uuid END, CASE WHEN $8 = 'staff' AND $9 THEN now() END)
           RETURNING id, filename, mime, size, section, uploaded_by_type, client_visible, created_at`,
          [req.businessId, key, filename, file.mimetype, data.length, section, req.auditActor().actorId, uploadedByType, clientVisible],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'document.upload', entity: 'documents', entityId: d.id, after: d });
      await notifyStaff(q, { event: 'document_uploaded', businessId: req.businessId!, audience: ['team'], exclude: req.auditActor().actorId, payload: { documentId: d.id, filename: d.filename } });
      return d;
    });
  }

  route(app, 'POST', '/v1/onboarding/documents', ONB, async (req, reply) => reply.code(201).send(await receiveDocument(req, 'onboarding')));
  // Staff add a document for the business, such as an invoice handed over in person (U9).
  route(app, 'POST', '/v1/businesses/:id/documents', { auth: 'staff', right: 'documents.manage', business: { param: 'id' } }, async (req, reply) =>
    reply.code(201).send(await receiveDocument(req, 'staff')));
  // After activation the client keeps a document list and can add to it (L16). Staff uploads
  // appear only once shared; the database enforces this too (migration 014).
  route(app, 'POST', '/v1/me/documents', { auth: 'client', clientRight: 'client.documents' }, async (req, reply) => reply.code(201).send(await receiveDocument(req, 'client')));
  route(app, 'GET', '/v1/me/documents', { auth: 'client' }, async (req) =>
    req.tx(async (q) => ({
      items: (await q.query(
        `SELECT id, filename, mime, size, section, uploaded_by_type, created_at FROM documents WHERE business_id = $1 AND deleted_at IS NULL AND client_visible ORDER BY created_at DESC`,
        [req.businessId])).rows,
    })));

  // ── Staff review ─────────────────────────────────────────────────────
  route(app, 'GET', '/v1/businesses/:id/submissions', { auth: 'staff', business: { param: 'id' } }, async (req) =>
    req.tx(async (q) => {
      const submissions = (await q.query('SELECT * FROM submissions WHERE business_id = $1 ORDER BY section', [req.businessId])).rows;
      const answers = answersOf(submissions);
      const refs = await loadRefs(q, req.businessId!, answers);
      return {
      submissions,
      // The form itself, so answers are shown under the labels the client saw.
      forms: ONBOARDING_FORMS,
      // Per section: yields flagged for internal review, and rows that cannot be carried over as they stand.
      reviewNotes: Object.fromEntries(submissions.map((s) => [s.section, reviewNotes(s.section, s.payload ?? {}, answers, refs)])),
      // Every section of the form, started or not, in form order.
      sections: await sectionStates(q, req.businessId!),
      documents: (await q.query('SELECT id, filename, mime, size, section, uploaded_by_type, client_visible, shared_by, shared_at, created_at, deleted_at, deleted_by FROM documents WHERE business_id = $1 ORDER BY created_at', [req.businessId])).rows,
      };
    }),
  );

  const SUBMISSION = { auth: 'staff', right: 'onboarding.manage', business: { param: 'id', entity: 'submissions' } } as const;

  route(app, 'POST', '/v1/submissions/:id/request-correction', SUBMISSION, async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ requestedChanges: z.string().min(1).max(5000) }), req.body);
    return req.tx(async (q) => {
      const s = (await q.query('SELECT * FROM submissions WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!s) throw notFound('Submission');
      if (s.status !== 'submitted') throw conflict(`Only submitted sections can be returned (this one is ${s.status})`, 'INVALID_TRANSITION');
      const after = (await q.query(`UPDATE submissions SET status = 'correction_requested', requested_changes = $2 WHERE id = $1 RETURNING *`, [id, body.requestedChanges])).rows[0];
      await setEngagementWithin(q, req.businessId!, 'information_pending', ['onboarding_initiated', 'information_pending', 'information_submitted', 'under_internal_review']);
      const b = (await q.query('SELECT contact_email, business_name FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      // Client-facing text only: the requested changes, never internal notes.
      const mail = await sendEmail(q, mailer, { to: b.contact_email, template: 'correction_requested', subject: `Changes requested for ${b.business_name}`,
        text: `Please update the "${ONBOARDING_FORMS.find((f) => f.section === s.section)?.title ?? s.section}" section of your onboarding: ${body.requestedChanges}`, businessId: req.businessId, payload: { section: s.section } });
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'submission.request_correction', entity: 'submissions', entityId: id, before: { status: s.status }, after: { status: after.status } });
      return { ...after, emailDelivered: mail.delivered, sentTo: b.contact_email };
    });
  });

  route(app, 'POST', '/v1/submissions/:id/validate', SUBMISSION, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const s = (await q.query('SELECT * FROM submissions WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!s) throw notFound('Submission');
      if (s.status !== 'submitted') throw conflict(`Only submitted sections can be validated (this one is ${s.status})`, 'INVALID_TRANSITION');
      const after = (
        await q.query(`UPDATE submissions SET status = 'validated', validated_by = $2, validated_at = now(), requested_changes = NULL WHERE id = $1 RETURNING *`, [id, req.auditActor().actorId])
      ).rows[0];
      const open = (await sectionsOutstanding(q, req.businessId!)).length;
      await advanceEngagement(q, req.businessId!, open === 0 ? 'assessment_in_progress' : 'under_internal_review');
      if (open === 0) await workspaceReady(q, req.businessId!, req.auditActor().actorId);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'submission.validate', entity: 'submissions', entityId: id });
      return after;
    });
  });

  // ── Not applicable (fix list F2) ─────────────────────────────────────
  // A section that does not apply (a start-up has no sales history) is waived with a reason,
  // whether or not the client started it. A waived section counts as done for activation.
  const SECTION = { auth: 'staff', right: 'onboarding.manage', business: { param: 'id' } } as const;
  const sectionParam = (req: { params: unknown }) => parse(z.object({ section: z.enum(SECTIONS) }), { section: (req.params as { section: string }).section }).section;

  route(app, 'POST', '/v1/businesses/:id/submissions/:section/waive', SECTION, async (req) => {
    const section = sectionParam(req);
    const body = parse(z.object({ reason: z.string().trim().min(3, 'Give a reason').max(1000) }), req.body);
    return req.tx(async (q) => {
      const s = (await q.query('SELECT * FROM submissions WHERE business_id = $1 AND section = $2 FOR UPDATE', [req.businessId, section])).rows[0];
      if (s?.status === 'validated') throw conflict('This section is already validated', 'INVALID_TRANSITION');
      if (s?.status === 'waived') throw conflict('This section is already marked as not applicable', 'INVALID_TRANSITION');
      const actor = req.auditActor().actorId;
      const after = s
        ? (await q.query(`UPDATE submissions SET status = 'waived', waived_reason = $2, waived_by = $3, waived_at = now(), requested_changes = NULL WHERE id = $1 RETURNING *`, [s.id, body.reason, actor])).rows[0]
        : (await q.query(
            `INSERT INTO submissions (business_id, section, status, waived_reason, waived_by, waived_at, created_by)
             VALUES ($1, $2, 'waived', $3, $4, now(), $4) RETURNING *`, [req.businessId, section, body.reason, actor])).rows[0];
      const states = await sectionStates(q, req.businessId!);
      if (states.every((x) => DONE.has(x.status))) {
        await advanceEngagement(q, req.businessId!, 'assessment_in_progress');
        await workspaceReady(q, req.businessId!, actor);
      }
      else if (states.every((x) => x.status === 'submitted' || DONE.has(x.status))) {
        await setEngagementWithin(q, req.businessId!, 'information_submitted', ['new_client', 'onboarding_initiated', 'information_pending']);
      }
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'submission.waive', entity: 'submissions', entityId: after.id,
        before: { status: s?.status ?? 'not_started' }, after: { status: 'waived', section, reason: body.reason } });
      return after;
    });
  });

  route(app, 'POST', '/v1/businesses/:id/submissions/:section/unwaive', SECTION, async (req) => {
    const section = sectionParam(req);
    return req.tx(async (q) => {
      const s = (await q.query('SELECT * FROM submissions WHERE business_id = $1 AND section = $2 FOR UPDATE', [req.businessId, section])).rows[0];
      if (!s || s.status !== 'waived') throw conflict('This section is not marked as not applicable', 'INVALID_TRANSITION');
      const b = (await q.query('SELECT workspace_status FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      if (b.workspace_status !== 'pending') throw conflict('Onboarding is closed: this workspace is already activated', 'INVALID_TRANSITION');
      // Whatever the client had entered is still there; the section goes back to them as a draft.
      const after = (await q.query(`UPDATE submissions SET status = 'pending', waived_reason = NULL, waived_by = NULL, waived_at = NULL WHERE id = $1 RETURNING *`, [s.id])).rows[0];
      await setEngagementWithin(q, req.businessId!, 'information_pending', ['information_submitted', 'under_internal_review', 'assessment_in_progress']);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'submission.unwaive', entity: 'submissions', entityId: s.id,
        before: { status: 'waived', reason: s.waived_reason }, after: { status: 'pending', section } });
      return after;
    });
  });

  // ── Carry validated onboarding answers into the workspace (spec 1.2, 1.7, 1.21) ──
  // So nobody retypes what the client already submitted. Each section is imported once;
  // rows that cannot be read safely are listed in `skipped` and left for staff, never guessed.
  route(app, 'POST', '/v1/businesses/:id/onboarding-import', { auth: 'staff', right: 'onboarding.manage', business: { param: 'id' } }, async (req) =>
    req.tx(async (q) => {
      const bid = req.businessId!;
      const actor = req.auditActor().actorId;
      let subs = (await q.query(`SELECT id, section, payload FROM submissions WHERE business_id = $1 AND status = 'validated' AND imported_at IS NULL FOR UPDATE`, [bid])).rows;
      const skipped: { section: string; item: string; reason: string }[] = [];
      // A section that attaches to another waits for it: yield for the ingredient list, recipes for
      // the ingredient and packaging lists, direct costs and sales for the products they belong to.
      const all = (await q.query('SELECT section, status, payload, imported_at FROM submissions WHERE business_id = $1', [bid])).rows;
      const titleOf = (section: string) => ONBOARDING_FORMS.find((f) => f.section === section)?.title ?? section;
      const WAITS: [string, string[]][] = [['ingredient_yield', ['ingredients']], ['recipes', ['ingredients', 'packaging']], ['direct_costs', ['recipes']], ['sales_history', ['recipes']]];
      for (const [section, needs] of WAITS) {
        if (!subs.some((s) => s.section === section)) continue;
        const missing = needs.filter((n) => {
          const dep = all.find((x) => x.section === n);
          return !subs.some((s) => s.section === n) && !dep?.imported_at && dep?.status !== 'waived';
        });
        if (!missing.length) continue;
        subs = subs.filter((s) => s.section !== section);
        const reason = `${titleOf(section)} is carried over with ${missing.map(titleOf).join(' and ')}, or after. Validate ${missing.length === 1 ? 'that section' : 'those sections'} first, then carry over again.`;
        if (subs.length === 0) throw conflict(reason, 'NOTHING_TO_IMPORT');
        skipped.push({ section, item: 'Whole section', reason });
      }
      if (subs.length === 0) throw conflict('There is nothing new to import: sections must be validated, and each is imported once', 'NOTHING_TO_IMPORT');
      const payload = (section: string) => subs.find((s) => s.section === section)?.payload as Record<string, unknown> | undefined;
      const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
      const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
      const month = (v: unknown) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(text(v)) ? text(v) : null);
      const created = {
        profile: 0, ingredients: 0, yields: 0, yieldFlags: 0, packaging: 0, products: 0, recipeLines: 0, packagingLines: 0, directCosts: 0,
        expenses: 0, projectedExpenses: 0, revenueMonths: 0, salesLines: 0, salesUnmatched: 0, projections: 0,
      };
      /** The entry's id, kept on the record made from it (migration 025). */
      const ref = (row: Record<string, unknown>) => text(row.id) || null;
      /**
       * The record a pick points at: the record itself, the record made from the picked entry,
       * or one with the entry's name (as it is now, or as it was when picked).
       */
      const linked = async (source: RefSource, id: string, name: string) => {
        const { section, field } = SOURCES[source];
        const entry = id ? list((all.find((x) => x.section === section)?.payload as Record<string, unknown> | undefined)?.[field]).find((r) => text(r.id) === id) : undefined;
        const names = [...new Set([text(entry?.name), name].filter(Boolean).map((n) => n.toLowerCase()))];
        return (await q.query(
          `SELECT * FROM ${MASTER_TABLE[source]} WHERE business_id = $1 AND archived_at IS NULL AND (id::text = $2 OR onboarding_ref = $2 OR lower(name) = ANY($3::text[]))
            ORDER BY (id::text = $2) DESC, (onboarding_ref IS NOT DISTINCT FROM $2) DESC, created_at LIMIT 1`, [bid, id, names])).rows[0];
      };

      // Business profile: onto the business record itself, never a second record. An answer the
      // client left out leaves what is already there.
      const profile = payload('business_profile');
      if (profile) {
        const p = planProfile(profile);
        const before = (await q.query('SELECT business_type, operating_models, country, region, city, address, currency FROM businesses WHERE id = $1 FOR UPDATE', [bid])).rows[0];
        const after = (await q.query(
          `UPDATE businesses SET business_type = COALESCE($2, business_type),
                  operating_models = CASE WHEN cardinality($3::text[]) > 0 THEN $3::text[] ELSE operating_models END,
                  country = COALESCE($4, country), region = COALESCE($5, region), city = COALESCE($6, city), address = COALESCE($7, address),
                  currency = COALESCE($8, currency)
            WHERE id = $1 RETURNING business_type, operating_models, country, region, city, address, currency`,
          [bid, p.business_type, p.operating_models, p.country, p.region, p.city, p.address, p.currency])).rows[0];
        await audit(q, { ...req.auditActor(), businessId: bid, action: 'business.profile_from_onboarding', entity: 'businesses', entityId: bid, before, after });
        created.profile = 1;
        if (text(profile.currency) && !p.currency) skipped.push({ section: 'business_profile', item: 'Costing currency', reason: 'Not a recognised currency, so the costing currency was left as it is' });
      }

      // Ingredients: into Ingredient Management, one record per name. 2 bags of 25 kg become
      // two packs of 25 kg, costed per gram.
      for (const row of list(payload('ingredients')?.ingredients)) {
        const plan = planIngredient(row);
        if (!plan.name) continue;
        const skip = (reason: string) => skipped.push({ section: 'ingredients', item: plan.name, reason });
        if (!plan.input) { skip(plan.problem!); continue; }
        if ((await q.query('SELECT 1 FROM ingredients WHERE business_id = $1 AND lower(name) = lower($2)', [bid, plan.name])).rows.length) { skip('An ingredient with this name already exists'); continue; }
        const { row: ing } = await insertIngredient(q, bid, actor, plan.input);
        if (ref(row)) await q.query('UPDATE ingredients SET onboarding_ref = $2 WHERE id = $1', [ing.id, ref(row)]);
        created.ingredients++;
      }

      // Yield: onto the ingredient it names. A measured yield is worked out here from the two
      // quantities; where the client has no figures the ingredient is flagged for the team.
      for (const row of list(payload('ingredient_yield')?.yields)) {
        const y = planYield(row);
        if (!y.ingredient || !y.response || y.response === 'not_applicable') continue;
        const skip = (reason: string) => skipped.push({ section: 'ingredient_yield', item: y.ingredient, reason });
        const ing = (await q.query(
          'SELECT * FROM ingredients WHERE business_id = $1 AND lower(name) = lower($2) AND archived_at IS NULL ORDER BY created_at LIMIT 1 FOR UPDATE', [bid, y.ingredient])).rows[0];
        if (!ing) { skip(`There is no ingredient with this name in the workspace${y.yieldPct ? '' : '. Once it is added, its yield still needs deciding: the client had no figures'}`); continue; }
        if (ing.yield_pct !== null || ing.usable_qty !== null) { skip('This ingredient already has a yield recorded, which was left as it is'); continue; }
        const note = y.notes ? `Client note on yield: ${y.notes}` : null;
        if (y.yieldPct) {
          await q.query(
            `UPDATE ingredients SET yield_pct = $2, yield_method = 'measured', costing_method = 'yield_adjusted', yield_review = NULL, notes = left(concat_ws(E'\n', notes, $3::text), 2000) WHERE id = $1`,
            [ing.id, y.yieldPct, note]);
          await recalculate(q, bid, { entity: 'ingredient', id: ing.id });
          await recordCosting(q, ing.id, actor, null, ing);
          created.yields++;
        } else {
          await q.query(`UPDATE ingredients SET yield_review = 'needed', notes = left(concat_ws(E'\n', notes, $2::text), 2000) WHERE id = $1`, [ing.id, note]);
          created.yieldFlags++;
          if (y.problem) skip(`${y.problem}. The ingredient is flagged for a yield decision`);
        }
      }

      // Packaging: into the business's packaging records, kept apart from ingredients.
      for (const row of list(payload('packaging')?.items)) {
        const plan = planPackaging(row);
        if (!plan.name) continue;
        const skip = (reason: string) => skipped.push({ section: 'packaging', item: plan.name, reason });
        if (!plan.input) { skip(plan.problem!); continue; }
        if ((await q.query('SELECT 1 FROM packaging_items WHERE business_id = $1 AND lower(name) = lower($2) AND archived_at IS NULL', [bid, plan.name])).rows.length) { skip('A packaging item with this name already exists'); continue; }
        const k = plan.input;
        const each = costPerStandardUnit(k.price, k.packCount, k.unitsPerPack);
        if (!each.ok) { skip(each.errors.map((e) => e.message).join('; ')); continue; }
        await q.query(
          `INSERT INTO packaging_items (business_id, name, category, purchase_unit, pack_count, units_per_pack, price, cost_per_unit, usual_qty, usual_per, notes, created_by, onboarding_ref)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [bid, k.name, k.category, k.purchaseUnit, k.packCount, k.unitsPerPack, k.price, each.value.toFixed(6), k.usualQty, k.usualPer, k.notes, actor, ref(row)]);
        created.packaging++;
      }

      // Recipes: a product with its batch, its ingredient lines and its packaging, each line tied
      // to the ingredient or packaging record it was picked from, and today's selling price. A
      // line that cannot be tied or measured is listed for the team; the rest of the product stands.
      for (const row of list(payload('recipes')?.recipes)) {
        const plan = planRecipe(row);
        if (!plan.name) continue;
        const skip = (reason: string) => skipped.push({ section: 'recipes', item: plan.name, reason });
        if (!plan.input) { skip(plan.problem!); continue; }
        if ((await q.query('SELECT 1 FROM recipes WHERE business_id = $1 AND lower(name) = lower($2)', [bid, plan.name])).rows.length) { skip('A product with this name already exists'); continue; }
        const p = plan.input;
        const r = (await q.query(
          `INSERT INTO recipes (business_id, name, category, portion_size, expected_output, expected_saleable_output, output_unit, notes, onboarding_ref, created_by,
             production_unit, batch_size, batch_unit, portion_qty, portion_unit)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $7, $11, $12, $13, $14) RETURNING id`,
          [bid, p.name, p.category, p.portionSize, p.expectedOutput, p.expectedSaleableOutput, p.outputUnit, p.notes, plan.id || null, actor,
            p.batchSize, p.batchUnit, p.portionQty, p.portionUnit])).rows[0];
        for (const [position, l] of plan.lines.entries()) {
          const ing = await linked('ingredients', l.id, l.name);
          if (!ing) { skip(`Ingredient “${l.name}” is not in the workspace, so its line was left out. Add the ingredient, then the line.`); continue; }
          if (!l.qty || Number(l.qty) <= 0) { skip(`Ingredient “${ing.name}” has no quantity, so its line was left out`); continue; }
          // The unit the client measures in must be one this ingredient can be costed from.
          const unit = packUnitsOf(ing).find((u) => u.name.toLowerCase() === l.unit)?.name ?? l.unit;
          if (!canMeasure(ing, unit, l.qty)) {
            skip(`Ingredient “${ing.name}” is measured in ${l.unitLabel || 'an unknown unit'} in this recipe but costed per ${ing.standard_unit}, so its line was left out. Add it with a quantity that can be converted.`);
            continue;
          }
          await q.query('INSERT INTO recipe_lines (business_id, recipe_id, ingredient_id, qty, unit, created_by, position) VALUES ($1, $2, $3, $4, $5, $6, $7)', [bid, r.id, ing.id, l.qty, unit, actor, position]);
          created.recipeLines++;
        }
        for (const k of plan.packaging) {
          const pack = await linked('packaging', k.id, k.name);
          if (!pack) { skip(`Packaging item “${k.name}” is not in the workspace, so it was left out`); continue; }
          if (!k.qty || Number(k.qty) <= 0) { skip(`Packaging item “${pack.name}” has no quantity, so it was left out`); continue; }
          // A recipe's costs are for the batch: so many for each product sold is that many times the saleable output.
          const qty = k.per === 'product' ? new D(k.qty).times(p.expectedSaleableOutput).toDecimalPlaces(6).toString() : k.qty;
          await q.query(
            `INSERT INTO direct_cost_items (business_id, recipe_id, kind, description, qty, unit_cost, packaging_item_id, created_by) VALUES ($1, $2, 'packaging', $3, $4, $5, $6, $7)`,
            [bid, r.id, pack.name, qty, new D(pack.cost_per_unit).toFixed(4), pack.id, actor]);
          created.packagingLines++;
        }
        if (p.currentPrice) await q.query(`INSERT INTO pricing (business_id, recipe_id, current_price, created_by) VALUES ($1, $2, $3, $4)`, [bid, r.id, p.currentPrice, actor]);
        for (const note of plan.attention) skip(note);
        await recalculate(q, bid, { entity: 'recipe', id: r.id });
        created.products++;
      }

      // Other direct production costs: onto the product each belongs to, as a direct cost of one
      // batch. They never go into the operating expenses, which is where overhead is worked out from.
      for (const row of list(payload('direct_costs')?.costs)) {
        const cost = planDirectCost(row);
        if (!cost.description) continue;
        const skip = (reason: string) => skipped.push({ section: 'direct_costs', item: cost.description, reason });
        if (!cost.input) { skip(cost.problem!); continue; }
        const recipe = await linked('recipes', cost.productId, cost.productName);
        if (!recipe) { skip(`Product “${cost.productName}” is not in the workspace, so this cost has nothing to attach to. Add it on the product under Recipes.`); continue; }
        await q.query(
          `INSERT INTO direct_cost_items (business_id, recipe_id, kind, description, qty, unit_cost, created_by) VALUES ($1, $2, $3, $4, 1, $5, $6)`,
          [bid, recipe.id, cost.input.kind, cost.input.description, cost.input.amount, actor]);
        if (cost.notes) await q.query(`UPDATE recipes SET notes = left(concat_ws(E'\n', notes, $2::text), 2000) WHERE id = $1`, [recipe.id, `Client note on “${cost.description}”: ${cost.notes}`]);
        await recalculate(q, bid, { entity: 'recipe', id: recipe.id });
        created.directCosts++;
      }

      // Total revenue by month, as the provisional form asked for it. The specified form asks for
      // sales by product only, so this reads answers saved before it. Never overwrites a month
      // staff have already entered.
      for (const row of list(payload('sales_history')?.monthlyRevenue)) {
        const m = month(row.month);
        const revenue = amount(row.revenue);
        if (!m || revenue === null) { if (text(row.month) || text(row.revenue)) skipped.push({ section: 'sales_history', item: text(row.month) || 'Revenue row', reason: 'Month or revenue is not readable' }); continue; }
        const ins = await q.query(`INSERT INTO revenue_periods (business_id, period, revenue, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT (business_id, period) DO NOTHING RETURNING id`, [bid, m, revenue, actor]);
        if (ins.rows.length) created.revenueMonths++;
        else skipped.push({ section: 'sales_history', item: m, reason: 'Revenue is already recorded for this month' });
      }

      // Product sales: actual figures, into Sales, each tied to the product the client picked (by
      // its id, then its name). A product that is none of theirs still goes in, as "Not matched",
      // which keeps it out of the product analysis until the team has looked at it. A line already
      // recorded for the same product and month is left alone (no double counting).
      for (const row of list(payload('sales_history')?.productSales)) {
        const sale = planSale(row);
        if (!sale.product) continue;
        const skip = (reason: string) => skipped.push({ section: 'sales_history', item: `${sale.product}${sale.period ? ` (${monthName(sale.period)})` : ''}`, reason });
        if (sale.problem) { skip(`${sale.problem}. Enter this line on the Sales tab`); continue; }
        const recipe = await linked('recipes', sale.productId, sale.product);
        const productName = (recipe?.name as string | undefined) ?? sale.product;
        if ((await q.query(`SELECT 1 FROM sales_summaries WHERE business_id = $1 AND period = $2 AND lower(product_name) = lower($3) AND voided_at IS NULL`, [bid, sale.period, productName])).rows.length) {
          skip('Sales are already recorded for this product and month'); continue;
        }
        await insertSale(q, bid, actor, { period: sale.period!, productName, qtySold: sale.qtySold!, revenue: sale.revenue!, ...(recipe ? { productId: recipe.id as string } : {}) });
        created.salesLines++;
        if (!recipe) {
          created.salesUnmatched++;
          skip('Not one of the products in the workspace. For internal review: the line is on the Sales tab as “Not matched”. Match it to a product there, or add the product.');
        }
      }

      // Operating expenses the business has actually had: onto the Overhead tab, with the amount
      // and payment frequency the client gave and the comparable monthly figure beside them.
      // Whether each is fixed or variable is left unset: that is the team's decision.
      const told = new Set<string>();
      for (const e of planExpenses(payload('operating_costs')?.expenses)) {
        const skip = (reason: string) => skipped.push({ section: 'operating_costs', item: `${e.name}${e.period ? ` (${monthName(e.period)})` : ''}`, reason });
        if (!e.amount || !e.period || !e.frequency || !e.monthlyAmount) { skip(`${e.problem}. Enter it on the Overhead tab with the frequency that fits`); continue; }
        await q.query(
          `INSERT INTO expenses (business_id, description, category, amount, monthly_amount, period, frequency, classification, cost_behaviour, notes, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'overhead', 'unclassified', $8, $9)`,
          [bid, e.name, e.category, e.amount, e.monthlyAmount, e.period, e.frequency, `From onboarding: paid ${e.frequencyLabel.toLowerCase()}.${e.notes ? ` Client note: ${e.notes}` : ''}`.slice(0, 2000), actor]);
        await flagRatesFor(q, bid, [e.period], e.frequency);
        created.expenses++;
        if (e.repeated && e.frequency !== 'monthly' && !told.has(e.name.toLowerCase())) {
          told.add(e.name.toLowerCase());
          skip('Given for more than one month with a recurring frequency, so the later months count the entries together. Retire the earlier ones if the later one replaces them.');
        }
      }
      // Expenses the client only expects: into the projected expenses, never the expenses above.
      for (const e of planExpenses(payload('operating_costs')?.projected)) {
        const skip = (reason: string) => skipped.push({ section: 'operating_costs', item: `${e.name}${e.period ? ` (${monthName(e.period)})` : ''}, projected`, reason });
        if (!e.amount || !e.period) { skip(e.problem!); continue; }
        await q.query(
          `INSERT INTO projected_expenses (business_id, description, category, amount, frequency, monthly_amount, period, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [bid, e.name, e.category, e.amount, e.frequencyLabel.slice(0, 100) || 'Not given', e.monthlyAmount, e.period, e.notes || null, actor]);
        created.projectedExpenses++;
        if (!e.monthlyAmount) skip(`${e.problem}. It is kept with the projected expenses, without a monthly figure`);
      }

      // Projected business figures: a table of their own, for a projected overhead rate. Nothing
      // here touches revenue by month, sales or expenses, which hold what actually happened.
      for (const row of list(payload('projected_figures')?.figures)) {
        const p = planProjection(row);
        if (!p.period && !p.revenue && !p.expenses) continue;
        const skip = (reason: string) => skipped.push({ section: 'projected_figures', item: p.period ? monthName(p.period) : 'Projection', reason });
        if (p.problem) { skip(p.problem); continue; }
        const ins = await q.query(
          `INSERT INTO projected_figures (business_id, period, monthly_revenue, monthly_expenses, assumptions, created_by) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (business_id, period) DO NOTHING RETURNING id`, [bid, p.period, p.revenue, p.expenses, p.notes || null, actor]);
        if (ins.rows.length) created.projections++;
        else skip('Projected figures are already recorded for this month');
      }

      await q.query('UPDATE submissions SET imported_at = now() WHERE id = ANY($1::uuid[])', [subs.map((s) => s.id)]);
      const result = { sections: subs.map((s) => s.section), created, skipped };
      await audit(q, { ...req.auditActor(), businessId: bid, action: 'onboarding.import', entity: 'submissions', after: result });
      return result;
    }),
  );

  // ── Documents ────────────────────────────────────────────────────────
  route(app, 'GET', '/v1/documents/:id/download-url',
    { auth: 'staff_or_client', business: { param: 'id', entity: 'documents' }, clientGate: 'read' },
    async (req) => {
      const { id } = req.params as { id: string };
      return req.tx(async (q) => {
        // RLS: a client asking for another tenant's document gets no row → 404.
        const d = (await q.query('SELECT id, storage_key, filename FROM documents WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
        if (!d) throw notFound('Document');
        await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'document.download_url', entity: 'documents', entityId: id });
        return { url: storage.signedUrl(d.storage_key, SIGNED_URL_TTL_SECONDS, d.filename), expiresInSeconds: SIGNED_URL_TTL_SECONDS };
      });
    });

  // Share a document with the client, or take it back. Only staff uploads can be hidden:
  // what the client sent is already theirs.
  route(app, 'POST', '/v1/documents/:id/visibility', { auth: 'staff', right: 'documents.manage', business: { param: 'id', entity: 'documents' } }, async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ clientVisible: z.boolean() }), req.body);
    return req.tx(async (q) => {
      const before = (await q.query('SELECT id, filename, uploaded_by_type, client_visible FROM documents WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id])).rows[0];
      if (!before) throw notFound('Document');
      if (before.uploaded_by_type !== 'staff') throw conflict('The client uploaded this document, so it is always visible to them', 'CLIENT_DOCUMENT');
      if (before.client_visible === body.clientVisible) return before;
      const d = (await q.query(
        `UPDATE documents SET client_visible = $2, shared_by = CASE WHEN $2 THEN $3::uuid END, shared_at = CASE WHEN $2 THEN now() END
         WHERE id = $1 RETURNING id, filename, uploaded_by_type, client_visible, shared_by, shared_at`,
        [id, body.clientVisible, req.auditActor().actorId])).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: body.clientVisible ? 'document.share' : 'document.unshare', entity: 'documents', entityId: id,
        before: { client_visible: before.client_visible }, after: { client_visible: d.client_visible, filename: d.filename } });
      return d;
    });
  });

  route(app, 'POST', '/v1/documents/:id/delete', { auth: 'staff', right: 'documents.manage', business: { param: 'id', entity: 'documents' } }, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const d = (await q.query('UPDATE documents SET deleted_at = now(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id, filename, deleted_at', [id, req.auditActor().actorId])).rows[0];
      if (!d) throw notFound('Document');
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'document.soft_delete', entity: 'documents', entityId: id, after: { filename: d.filename } });
      return d;
    });
  });

  // U7: a document removed by mistake comes back. SuperAdmin only, and in the log with who removed it.
  route(app, 'POST', '/v1/documents/:id/restore', { auth: 'staff', roles: ['super_admin'], business: { param: 'id', entity: 'documents' } }, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const before = (await q.query('SELECT id, filename, deleted_at, deleted_by FROM documents WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!before) throw notFound('Document');
      if (!before.deleted_at) throw conflict('This document has not been removed', 'INVALID_TRANSITION');
      const d = (await q.query('UPDATE documents SET deleted_at = NULL, deleted_by = NULL WHERE id = $1 RETURNING id, filename, deleted_at', [id])).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'document.restore', entity: 'documents', entityId: id,
        before: { deleted_at: before.deleted_at, deleted_by: before.deleted_by }, after: { filename: d.filename } });
      return d;
    });
  });

  // Signed-URL file server (LocalStorage). The signature is the authorisation.
  route(app, 'GET', '/v1/files', { auth: 'public' }, async (req, reply) => {
    const query = parse(z.object({ key: z.string(), exp: z.coerce.number(), sig: z.string(), name: z.string().optional() }), req.query);
    if (!storage.verify(query.key, query.exp, query.sig)) throw new AppError(403, 'LINK_EXPIRED', 'This download link is invalid or has expired');
    const data = await storage.get(query.key).catch(() => {
      throw notFound('File');
    });
    const name = (query.name ?? 'download').replace(/[^\w.\- ]/g, '_');
    return reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="${name}"`)
      .header('Cache-Control', 'private, no-store')
      .send(data);
  });
}
