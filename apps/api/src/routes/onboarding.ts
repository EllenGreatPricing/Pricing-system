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
import {
  ONBOARDING_FORMS, REGIONS, SECTIONS, SOURCES, UNLISTED, amount, buildRefs, entryProblem, monthName, profileCurrency, profilePrefill, resolveRef, reviewNotes, submissionProblems,
  type MasterRecord, type RefSource,
} from '../lib/onboarding-forms';
import { parseCsv } from '../lib/csv';
import { advanceEngagement, setEngagementWithin } from '../lib/engagement';
import type { Queryable } from '../db/types';
import { checkUpload } from '../lib/filetype';
import { syncOnboardingSafely, syncState } from '../services/onboarding-sync';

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
      waivedReason: s?.waived_reason ?? null, waivedAt: s?.waived_at ?? null, importedAt: s?.imported_at ?? null, syncedAt: s?.synced_at ?? null,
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

/** What an entry of a list is called, for the record of changes. */
const entryName = (r: Record<string, unknown>) => {
  const t = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
  const name = t(r.name) || t(r.ingredient) || t(r.product) || t(r.description) || t(r.category);
  return [name, /^\d{4}-\d{2}$/.test(t(r.period)) ? monthName(t(r.period)) : ''].filter(Boolean).join(', ') || 'An entry';
};
/**
 * What differs between two versions of a section's answers, in the form's own words: each
 * answer that changed, and each entry added to, changed in or taken out of a list.
 */
export function describeChange(section: string, before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const form = ONBOARDING_FORMS.find((f) => f.section === section);
  const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') : v === undefined || v === null || v === '' ? 'nothing' : String(v)).slice(0, 80);
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');
  const out: string[] = [];
  for (const f of form?.fields ?? []) {
    if (f.type !== 'list') {
      const given = (p: Record<string, unknown>) => (p[f.key] === 'Other' && p[`${f.key}Other`] ? p[`${f.key}Other`] : p[f.key]);
      if (!same(given(before), given(after))) out.push(`${f.label}: ${show(given(before))} → ${show(given(after))}`);
      continue;
    }
    const rows = (p: Record<string, unknown>) => (Array.isArray(p[f.key]) ? (p[f.key] as unknown[]).filter((r): r is Record<string, unknown> => !!r && typeof r === 'object') : []);
    const was = rows(before);
    const now = rows(after);
    const key = (r: Record<string, unknown>, i: number, all: Record<string, unknown>[]) => (all.every((x) => x.id) ? String(r.id) : `#${i}`);
    const old = new Map(was.map((r, i) => [key(r, i, was), r]));
    const kept = new Set<string>();
    for (const [i, r] of now.entries()) {
      const k = key(r, i, now);
      const prev = old.get(k);
      if (!prev) { out.push(`${f.label}: added ${entryName(r)}`); continue; }
      kept.add(k);
      const cols = (f.columns ?? []).filter((c) => !same(prev[c.key], r[c.key]) || (c.other && !same(prev[`${c.key}Other`], r[`${c.key}Other`])));
      if (cols.length) {
        out.push(`${f.label}: changed ${entryName(r)} (${cols.map((c) => (c.type === 'lines' ? c.label : `${c.label} ${show(prev[c.key])} → ${show(r[c.key])}`)).join('; ')})`);
      }
    }
    for (const [k, r] of old) if (!kept.has(k)) out.push(`${f.label}: took out ${entryName(r)}`);
  }
  return out.slice(0, 100).map((c) => c.slice(0, 400));
}

export const ALLOWED_MIME = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function onboardingRoutes(app: FastifyInstance, { storage, mailer, config }: AppDeps) {
  const ONB = { auth: 'onboarding' } as const;
  /** Today's date where the business is, as YYYY-MM-DD. */
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: config.APP_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  /**
   * Onboarding is the source of the costing records: what has just been submitted or saved is
   * written onto the business's ingredient, recipe, expense and other records straight away.
   */
  const passOn = (q: Queryable, req: FastifyRequest, force: string[] = []) => syncOnboardingSafely(q, req.businessId!, req.auditActor(), { force, today: today() });
  /**
   * Keeps this version of a section's answers: who did what, when, what the answers now are and
   * what changed from the version kept before. The team reads earlier submissions from here.
   */
  async function keepVersion(q: Queryable, req: FastifyRequest, section: string, action: string, note?: string) {
    const actor = req.auditActor();
    const now = (await q.query<{ status: string; payload: Record<string, unknown> | null }>('SELECT status, payload FROM submissions WHERE business_id = $1 AND section = $2', [req.businessId, section])).rows[0];
    if (!now) return;
    const last = (await q.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM onboarding_versions WHERE business_id = $1 AND section = $2 ORDER BY created_at DESC, id DESC LIMIT 1', [req.businessId, section])).rows[0];
    const changes = [...(note ? [note] : []), ...(last ? describeChange(section, last.payload ?? {}, now.payload ?? {}) : [])];
    const name = actor.actorType === 'staff' && actor.actorId
      ? (await q.query<{ full_name: string }>('SELECT full_name FROM staff_accounts WHERE id = $1', [actor.actorId])).rows[0]?.full_name ?? null : null;
    await q.query(
      `INSERT INTO onboarding_versions (business_id, section, action, actor_type, actor_id, actor_name, status, payload, changes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $5)`,
      [req.businessId, section, action, actor.actorType, actor.actorId, name, now.status, JSON.stringify(now.payload ?? {}), JSON.stringify(changes)]);
  }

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
      if (body.submit) {
        await passOn(q, req);
        await keepVersion(q, req, section, existing?.status === 'correction_requested' ? 'corrected' : existing?.status === 'submitted' ? 'changed' : 'submitted');
      }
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
      await passOn(q, req);
      for (const f of sending) await keepVersion(q, req, f.section, corrected.includes(f) ? 'corrected' : 'submitted');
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
      // A list already with the consultant has the new entry passed on with it.
      if (existing?.status === 'submitted') { await passOn(q, req); await keepVersion(q, req, section, 'changed'); }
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
      if (existing?.status === 'submitted') { await passOn(q, req); await keepVersion(q, req, section, 'changed'); }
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
      const b = (await q.query('SELECT business_type, operating_models, country, region, city, address, currency FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      return {
      submissions,
      // What the team needs to change an answer for the client: the client's own records for the
      // dropdowns, the states of each country, and what the business record already holds.
      refs, regions: REGIONS, prefill: { business_profile: profilePrefill(b ?? {}) },
      // The form itself, so answers are shown under the labels the client saw.
      forms: ONBOARDING_FORMS,
      // Per section: how many entries are in their module, and why any is not.
      sync: await syncState(q, req.businessId!),
      // Per section: yields flagged for internal review, and rows that cannot be passed on as they stand.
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
      await keepVersion(q, req, s.section, 'changes_requested', `Asked for: ${body.requestedChanges.slice(0, 300)}`);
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
      await passOn(q, req);
      await keepVersion(q, req, s.section, 'validated');
      return after;
    });
  });

  const SECTION = { auth: 'staff', right: 'onboarding.manage', business: { param: 'id' } } as const;
  const sectionParam = (req: { params: unknown }) => parse(z.object({ section: z.enum(SECTIONS) }), { section: (req.params as { section: string }).section }).section;

  /**
   * The team changes a section's answers for the client: a figure given over the phone, a typing
   * mistake, a section the client could not fill in. The section keeps the state it is in, so a
   * draft stays a draft and a validated section stays validated; one that is submitted or
   * validated must still be complete after the change. The change is passed on to the costing
   * modules at once: a new entry becomes a record, a changed entry changes its record, and the
   * costings that depend on it are recalculated. An approved costing keeps its approved version.
   * Every change is in the activity log with who made it and what was changed.
   */
  route(app, 'PUT', '/v1/businesses/:id/submissions/:section', SECTION, async (req) => {
    const section = sectionParam(req);
    const body = parse(z.object({ payload: z.record(z.unknown()), rowVersion: z.number().int().min(0).optional() }), req.body);
    const next = JSON.stringify(body.payload);
    if (next.length > 500_000) throw badRequest('This section is too large', { payload: 'Too large' });
    const form = ONBOARDING_FORMS.find((f) => f.section === section)!;
    return req.tx(async (q) => {
      const s = (await q.query('SELECT * FROM submissions WHERE business_id = $1 AND section = $2 FOR UPDATE', [req.businessId, section])).rows[0];
      if (s?.status === 'waived') throw conflict('This section is marked as not applicable. Require it again before changing its answers.', 'SECTION_WAIVED');
      // Someone else (the client, or a colleague) saved this section after it was opened here.
      // The version is the one read with the answers; 0 says the section had not been started.
      if (body.rowVersion !== undefined && body.rowVersion !== (s?.row_version ?? 0)) {
        throw conflict('This section was changed by someone else while you were editing it. Reload and try again.', 'STALE_VERSION');
      }
      if (s?.status === 'submitted' || s?.status === 'validated') {
        const hasDocument = (await q.query('SELECT 1 FROM documents WHERE business_id = $1 AND section = $2 AND deleted_at IS NULL LIMIT 1', [req.businessId, section])).rows.length > 0;
        const others = (await q.query('SELECT section, payload FROM submissions WHERE business_id = $1 AND section <> $2', [req.businessId, section])).rows;
        const refs = await loadRefs(q, req.businessId!, { ...answersOf(others), [section]: body.payload });
        const problems = submissionProblems(section, body.payload, hasDocument, refs);
        const list = Object.values(problems);
        if (list.length) throw badRequest(`This section is ${s.status}, so it must stay complete: ${list.join('; ')}.`, problems);
      }
      const after = s
        ? (await q.query('UPDATE submissions SET payload = $2 WHERE id = $1 RETURNING *', [s.id, next])).rows[0]
        : (await q.query(`INSERT INTO submissions (business_id, section, payload, status, created_by) VALUES ($1, $2, $3, 'pending', $4) RETURNING *`,
            [req.businessId, section, next, req.auditActor().actorId])).rows[0];
      if (!s) await setEngagementWithin(q, req.businessId!, 'information_pending', ['new_client', 'onboarding_initiated', 'information_pending']);
      // What changed, answer by answer. A list is recorded by its entries' names, not in full.
      const was = (s?.payload ?? {}) as Record<string, unknown>;
      const brief = (v: unknown) => (Array.isArray(v) && v.some((x) => x && typeof x === 'object')
        ? { entries: v.length, names: v.map((x) => String((x as Record<string, unknown>)?.name ?? (x as Record<string, unknown>)?.ingredient ?? (x as Record<string, unknown>)?.product ?? (x as Record<string, unknown>)?.description ?? '')).filter(Boolean).slice(0, 50) }
        : v ?? null);
      const changed = [...new Set([...Object.keys(was), ...Object.keys(body.payload)])].filter((k) => JSON.stringify(was[k] ?? '') !== JSON.stringify(body.payload[k] ?? ''));
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'submission.staff_edit', entity: 'submissions', entityId: after.id,
        before: { section, status: s?.status ?? 'not_started', ...Object.fromEntries(changed.map((k) => [k, brief(was[k])])) },
        after: { section, status: after.status, ...Object.fromEntries(changed.map((k) => [k, brief(body.payload[k])])) } });
      const sync = await passOn(q, req, [section]);
      await keepVersion(q, req, section, 'team_edit');
      const saved = (await q.query('SELECT * FROM submissions WHERE id = $1', [after.id])).rows[0];
      return { ...saved, sync };
    });
  });

  // ── Not applicable (fix list F2) ─────────────────────────────────────
  // A section that does not apply (a start-up has no sales history) is waived with a reason,
  // whether or not the client started it. A waived section counts as done for activation.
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
      await keepVersion(q, req, section, 'waived', `Not applicable: ${body.reason.slice(0, 300)}`);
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
      await keepVersion(q, req, section, 'required_again');
      return after;
    });
  });

  // ── Earlier submissions and changes ──────────────────────────────────
  // Every version kept of each section, newest first, for anyone who can open the business.
  route(app, 'GET', '/v1/businesses/:id/onboarding-history', { auth: 'staff', business: { param: 'id' } }, async (req) =>
    req.tx(async (q) => ({
      items: (await q.query(
        `SELECT id, section, action, actor_type, actor_name, status, changes, created_at FROM onboarding_versions WHERE business_id = $1 ORDER BY created_at DESC, id DESC LIMIT 300`,
        [req.businessId])).rows.map((v) => ({ ...v, title: ONBOARDING_FORMS.find((f) => f.section === v.section)?.title ?? v.section })),
    })),
  );
  /** The answers as they were in one version. */
  route(app, 'GET', '/v1/businesses/:id/onboarding-history/:version', { auth: 'staff', business: { param: 'id' } }, async (req) => {
    const { version } = parse(z.object({ version: z.string().uuid() }), { version: (req.params as { version: string }).version });
    return req.tx(async (q) => {
      const v = (await q.query('SELECT id, section, action, actor_type, actor_name, status, payload, changes, created_at FROM onboarding_versions WHERE id = $1 AND business_id = $2', [version, req.businessId])).rows[0];
      if (!v) throw notFound('Version');
      return v;
    });
  });

  // ── Onboarding into the costing modules (spec 1.2, 1.7, 1.21; phase 2A) ──
  // This happens by itself whenever information is submitted or saved. Here the team asks for
  // it: after restoring a record, say, or for a business onboarded before this was automatic.
  // The answer is where the connection stands: what is in each module, and what is not and why.
  route(app, 'POST', '/v1/businesses/:id/onboarding-import', { auth: 'staff', right: 'onboarding.manage', business: { param: 'id' } }, async (req) =>
    req.tx(async (q) => {
      const result = await passOn(q, req);
      if (!result.failed && result.sections.length === 0) throw conflict('There is nothing to pass on yet: no section has been submitted by the client or saved by the team', 'NOTHING_TO_IMPORT');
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
