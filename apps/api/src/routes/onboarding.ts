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
import { costPerStandardUnit } from '@egf/engine';
import {
  ONBOARDING_FORMS, REGIONS, SECTIONS, amount, countryName, planIngredient, planPackaging, planProfile, planYield, profileCurrency, profilePrefill,
  reviewNotes, submissionProblems,
} from '../lib/onboarding-forms';
import { advanceEngagement, setEngagementWithin } from '../lib/engagement';
import { recalculate } from '../services/recalculate';
import type { Queryable } from '../db/types';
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
        `SELECT business_name, client_name, contact_email, contact_phone, business_code, currency, business_type, operating_models, country, region, city, address
           FROM businesses WHERE id = $1`, [req.businessId])).rows[0];
      const submissions = (
        await q.query('SELECT id, section, payload, status, requested_changes, submitted_at, updated_at FROM submissions WHERE business_id = $1', [req.businessId])
      ).rows;
      const documents = (
        await q.query('SELECT id, filename, mime, size, section, created_at FROM documents WHERE business_id = $1 AND deleted_at IS NULL AND client_visible', [req.businessId])
      ).rows;
      const profile = submissions.find((s) => s.section === 'business_profile')?.payload as Record<string, unknown> | undefined;
      return {
        businessName: b?.business_name,
        business: { businessName: b?.business_name, clientName: b?.client_name, contactEmail: b?.contact_email, contactPhone: b?.contact_phone, businessCode: b?.business_code },
        // Prices in the form are labelled with the costing currency the client has chosen, or the one on record.
        currency: (profile && profileCurrency(profile)) || b?.currency || 'NGN',
        prefill: { business_profile: profilePrefill(b ?? {}) },
        regions: REGIONS,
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
        const problems = submissionProblems(section, body.payload, hasDocument);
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
      const answers = Object.fromEntries(submissions.map((s) => [s.section, s.payload as Record<string, unknown>]));
      return {
      submissions,
      // The form itself, so answers are shown under the labels the client saw.
      forms: ONBOARDING_FORMS,
      // Per section: yields flagged for internal review, and rows that cannot be carried over as they stand.
      reviewNotes: Object.fromEntries(submissions.map((s) => [s.section, reviewNotes(s.section, s.payload ?? {}, answers)])),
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
      // Yield information attaches to ingredients, so it waits until the ingredient list is in the workspace.
      if (subs.some((s) => s.section === 'ingredient_yield') && !subs.some((s) => s.section === 'ingredients')) {
        const list = (await q.query(`SELECT status, imported_at FROM submissions WHERE business_id = $1 AND section = 'ingredients'`, [bid])).rows[0];
        if (!list?.imported_at && list?.status !== 'waived') {
          subs = subs.filter((s) => s.section !== 'ingredient_yield');
          if (subs.length === 0) throw conflict('Yield information is carried over with the ingredient list, or after it. Validate the ingredient section first.', 'NOTHING_TO_IMPORT');
        }
      }
      if (subs.length === 0) throw conflict('There is nothing new to import: sections must be validated, and each is imported once', 'NOTHING_TO_IMPORT');
      const payload = (section: string) => subs.find((s) => s.section === section)?.payload as Record<string, unknown> | undefined;
      const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
      const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
      const month = (v: unknown) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(text(v)) ? text(v) : null);
      const created = { profile: 0, ingredients: 0, yields: 0, yieldFlags: 0, packaging: 0, products: 0, expenses: 0, revenueMonths: 0, salesLines: 0 };
      const skipped: { section: string; item: string; reason: string }[] = [];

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
        const ing = await insertIngredient(q, bid, actor, plan.input);
        await recalculate(q, bid, { entity: 'ingredient', id: ing.id });
        created.ingredients++;
      }

      // Yield: onto the ingredient it names. A measured yield is worked out here from the two
      // quantities; where the client has no figures the ingredient is flagged for the team.
      for (const row of list(payload('ingredient_yield')?.yields)) {
        const y = planYield(row);
        if (!y.ingredient || !y.response || y.response === 'not_applicable') continue;
        const skip = (reason: string) => skipped.push({ section: 'ingredient_yield', item: y.ingredient, reason });
        const ing = (await q.query(
          'SELECT id, yield_pct, usable_qty FROM ingredients WHERE business_id = $1 AND lower(name) = lower($2) AND archived_at IS NULL ORDER BY created_at LIMIT 1 FOR UPDATE', [bid, y.ingredient])).rows[0];
        if (!ing) { skip(`There is no ingredient with this name in the workspace${y.yieldPct ? '' : '. Once it is added, its yield still needs deciding: the client had no figures'}`); continue; }
        if (ing.yield_pct !== null || ing.usable_qty !== null) { skip('This ingredient already has a yield recorded, which was left as it is'); continue; }
        const note = y.notes ? `Client note on yield: ${y.notes}` : null;
        if (y.yieldPct) {
          await q.query(
            `UPDATE ingredients SET yield_pct = $2, yield_method = 'measured', costing_method = 'yield_adjusted', yield_review = NULL, notes = left(concat_ws(E'\n', notes, $3::text), 2000) WHERE id = $1`,
            [ing.id, y.yieldPct, note]);
          await recalculate(q, bid, { entity: 'ingredient', id: ing.id });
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
          `INSERT INTO packaging_items (business_id, name, category, purchase_unit, pack_count, units_per_pack, price, cost_per_unit, usual_qty, usual_per, notes, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [bid, k.name, k.category, k.purchaseUnit, k.packCount, k.unitsPerPack, k.price, each.value.toFixed(6), k.usualQty, k.usualPer, k.notes, actor]);
        created.packaging++;
      }

      // Products: a recipe shell with today's selling price. It has no cost until ingredients are added.
      for (const row of list(payload('menu_products')?.products)) {
        const name = text(row.name);
        if (!name) continue;
        if ((await q.query('SELECT 1 FROM recipes WHERE business_id = $1 AND lower(name) = lower($2)', [bid, name])).rows.length) {
          skipped.push({ section: 'menu_products', item: name, reason: 'A product with this name already exists' });
          continue;
        }
        const r = (
          await q.query(
            `INSERT INTO recipes (business_id, name, category, portion_size, expected_output, expected_saleable_output, notes, created_by)
             VALUES ($1, $2, $3, $4, 1, 1, 'From onboarding', $5) RETURNING id`,
            [bid, name.slice(0, 200), text(row.category).slice(0, 100) || null, text(row.portionSize).slice(0, 100) || null, actor],
          )
        ).rows[0];
        const current = amount(row.currentPrice);
        if (current !== null && Number(current) > 0) {
          await q.query(`INSERT INTO pricing (business_id, recipe_id, current_price, created_by) VALUES ($1, $2, $3, $4)`, [bid, r.id, current, actor]);
        }
        await recalculate(q, bid, { entity: 'recipe', id: r.id });
        created.products++;
      }

      // Monthly revenue: never overwrites a month staff have already entered.
      const months: string[] = [];
      for (const row of list(payload('sales_history')?.monthlyRevenue)) {
        const m = month(row.month);
        const revenue = amount(row.revenue);
        if (!m || revenue === null) { if (text(row.month) || text(row.revenue)) skipped.push({ section: 'sales_history', item: text(row.month) || 'Revenue row', reason: 'Month or revenue is not readable' }); continue; }
        months.push(m);
        const ins = await q.query(`INSERT INTO revenue_periods (business_id, period, revenue, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT (business_id, period) DO NOTHING RETURNING id`, [bid, m, revenue, actor]);
        if (ins.rows.length) created.revenueMonths++;
        else skipped.push({ section: 'sales_history', item: m, reason: 'Revenue is already recorded for this month' });
      }
      // Sales by product: carried into Sales once, matched to a product by name. A line already
      // recorded for the same product and month is left alone (no double counting).
      for (const row of list(payload('sales_history')?.productSales)) {
        const product = text(row.product);
        if (!product) continue;
        const m = month(row.month);
        const qty = amount(row.qtySold);
        const revenue = amount(row.revenue);
        const skip = (reason: string) => skipped.push({ section: 'sales_history', item: `${product}${m ? ` (${m})` : ''}`, reason });
        if (!m) { skip('Month is missing or not readable'); continue; }
        if (qty === null) { skip('Units sold are missing or not a number'); continue; }
        if (revenue === null) { skip('Units sold were given without revenue; enter this line under Sales'); continue; }
        if ((await q.query(`SELECT 1 FROM sales_summaries WHERE business_id = $1 AND period = $2 AND lower(product_name) = lower($3) AND voided_at IS NULL`, [bid, m, product])).rows.length) {
          skip('Sales are already recorded for this product and month'); continue;
        }
        await insertSale(q, bid, actor, { period: m, productName: product.slice(0, 200), qtySold: qty, revenue });
        created.salesLines++;
      }

      // Operating costs: a monthly figure, recorded for each month that has revenue. Classification is the consultant's call.
      if (payload('operating_costs')) {
        const target = months.length ? [...new Set(months)] : (await q.query<{ p: string }>(`SELECT to_char(now(), 'YYYY-MM') AS p`)).rows.map((r) => r.p);
        for (const row of list(payload('operating_costs')?.expenses)) {
          const description = text(row.description);
          if (!description) continue;
          const monthly = amount(row.monthlyAmount);
          if (monthly === null) { skipped.push({ section: 'operating_costs', item: description, reason: 'Amount is missing or not a number' }); continue; }
          for (const m of target) {
            await q.query(
              `INSERT INTO expenses (business_id, description, category, amount, monthly_amount, period, classification, cost_behaviour, notes, created_by)
               VALUES ($1, $2, $3, $4, $4, $5, 'overhead', 'unclassified', 'From onboarding', $6)`,
              [bid, description.slice(0, 200), text(row.category).slice(0, 100) || null, monthly, m, actor],
            );
            created.expenses++;
          }
        }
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
