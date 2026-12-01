import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app';
import { route } from '../guard';
import { audit } from '../lib/audit';
import { parse } from '../lib/validate';
import { SIGNED_URL_TTL_SECONDS } from '../lib/storage';
import { AppError, badRequest, conflict, notFound } from '../errors';

/**
 * TODO(spec): replace with the onboarding sections and fields from the specification.
 * Payloads are stored as JSON and validated loosely here; costing data is entered
 * properly in the Phase 2 modules after activation.
 */
type Col = { key: string; label: string; type?: 'text' | 'number' | 'month' };
type FormField =
  | { key: string; label: string; type: 'text' | 'textarea' | 'number'; hint?: string }
  | { key: string; label: string; type: 'list'; columns: Col[]; hint?: string };

export const ONBOARDING_FORMS: { section: string; title: string; intro: string; fields: FormField[] }[] = [
  {
    section: 'business_profile', title: 'Business profile', intro: 'Tell us how the business trades today.',
    fields: [
      { key: 'tradingName', label: 'Trading name', type: 'text' },
      { key: 'address', label: 'Address', type: 'textarea' },
      { key: 'businessType', label: 'Type of business', type: 'text', hint: 'For example: restaurant, bakery, catering, food truck' },
      { key: 'openingHours', label: 'Opening hours', type: 'text' },
      { key: 'staffCount', label: 'Number of staff', type: 'number' },
    ],
  },
  {
    section: 'menu_products', title: 'Menu and products', intro: 'List everything you sell, with today’s selling price.',
    fields: [{ key: 'products', label: 'Products', type: 'list', columns: [
      { key: 'name', label: 'Product' }, { key: 'category', label: 'Category' },
      { key: 'portionSize', label: 'Portion size' }, { key: 'currentPrice', label: 'Selling price (₦)', type: 'number' },
    ] }],
  },
  {
    section: 'ingredients_suppliers', title: 'Ingredients and suppliers', intro: 'Use the pack size and price from your latest purchase.',
    fields: [
      { key: 'ingredients', label: 'Ingredients', type: 'list', columns: [
        { key: 'name', label: 'Ingredient' }, { key: 'packSize', label: 'Pack size', hint: 'e.g. 25 kg' } as Col,
        { key: 'price', label: 'Price paid (₦)', type: 'number' }, { key: 'supplier', label: 'Supplier' },
      ] },
      { key: 'suppliers', label: 'Suppliers', type: 'list', columns: [{ key: 'name', label: 'Supplier' }, { key: 'phone', label: 'Phone' }] },
    ],
  },
  {
    section: 'operating_costs', title: 'Operating costs', intro: 'Regular costs that are not ingredients: rent, power, salaries, fuel.',
    fields: [{ key: 'expenses', label: 'Monthly costs', type: 'list', columns: [
      { key: 'description', label: 'Cost' }, { key: 'category', label: 'Category' }, { key: 'monthlyAmount', label: 'Per month (₦)', type: 'number' },
    ] }],
  },
  {
    section: 'sales_history', title: 'Sales history', intro: 'The last three months are enough to start.',
    fields: [
      { key: 'monthlyRevenue', label: 'Revenue by month', type: 'list', columns: [{ key: 'month', label: 'Month', type: 'month' }, { key: 'revenue', label: 'Revenue (₦)', type: 'number' }] },
      { key: 'productSales', label: 'Units sold by product', type: 'list', columns: [{ key: 'product', label: 'Product' }, { key: 'month', label: 'Month', type: 'month' }, { key: 'qtySold', label: 'Units sold', type: 'number' }] },
    ],
  },
];
const SECTIONS = ONBOARDING_FORMS.map((f) => f.section) as [string, ...string[]];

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
      const b = (await q.query('SELECT business_name FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      const submissions = (
        await q.query('SELECT id, section, payload, status, requested_changes, submitted_at, updated_at FROM submissions WHERE business_id = $1', [req.businessId])
      ).rows;
      const documents = (
        await q.query('SELECT id, filename, mime, size, section, created_at FROM documents WHERE business_id = $1 AND deleted_at IS NULL', [req.businessId])
      ).rows;
      return { businessName: b?.business_name, forms: ONBOARDING_FORMS, submissions, documents };
    }),
  );

  route(app, 'PUT', '/v1/onboarding/submissions/:section', ONB, async (req) => {
    const { section } = parse(z.object({ section: z.enum(SECTIONS) }), req.params);
    const body = parse(z.object({ payload: z.record(z.unknown()), submit: z.boolean().default(false) }), req.body);
    if (JSON.stringify(body.payload).length > 500_000) throw badRequest('Submission is too large', { payload: 'Too large' });
    return req.tx(async (q) => {
      const existing = (await q.query('SELECT id, status FROM submissions WHERE business_id = $1 AND section = $2 FOR UPDATE', [req.businessId, section])).rows[0];
      if (existing?.status === 'validated') throw conflict('This section has been validated and can no longer be changed', 'ALREADY_VALIDATED');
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
          `SELECT count(*) FILTER (WHERE status IN ('submitted','validated'))::int AS submitted FROM submissions WHERE business_id = $1`,
          [req.businessId],
        )
      ).rows[0]!;
      const next = counts.submitted >= SECTIONS.length ? 'submitted' : 'onboarding_in_progress';
      await q.query(
        `UPDATE businesses SET engagement_status = $2 WHERE id = $1
         AND engagement_status IN ('onboarding_sent','onboarding_in_progress','correction_requested','submitted')`,
        [req.businessId, next],
      );
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: body.submit ? 'submission.submit' : 'submission.save', entity: 'submissions', entityId: row.id });
      return row;
    });
  });

  route(app, 'POST', '/v1/onboarding/documents', ONB, async (req, reply) => {
    const file = await req.file({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
    if (!file) throw badRequest('Attach a file', { file: 'Required' });
    if (!ALLOWED_MIME.has(file.mimetype)) throw badRequest('This file type is not accepted', { file: file.mimetype });
    const data = await file.toBuffer();
    if (file.file.truncated) throw new AppError(413, 'FILE_TOO_LARGE', 'Files must be 10 MB or smaller');
    const sectionField = file.fields.section as { value?: string } | undefined;
    const section = sectionField?.value && SECTIONS.includes(sectionField.value) ? sectionField.value : null;
    const filename = file.filename.replace(/[^\w.\- ]/g, '_').slice(0, 200) || 'upload';
    const key = `businesses/${req.businessId}/documents/${randomUUID()}`;
    await storage.put(key, data);
    const row = await req.tx(async (q) => {
      const d = (
        await q.query(
          `INSERT INTO documents (business_id, storage_key, filename, mime, size, section, uploaded_by, uploaded_by_type)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'onboarding') RETURNING id, filename, mime, size, section, created_at`,
          [req.businessId, key, filename, file.mimetype, data.length, section, req.auditActor().actorId],
        )
      ).rows[0];
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'document.upload', entity: 'documents', entityId: d.id, after: d });
      return d;
    });
    return reply.code(201).send(row);
  });

  // ── Staff review ─────────────────────────────────────────────────────
  route(app, 'GET', '/v1/businesses/:id/submissions', { auth: 'staff', business: { param: 'id' } }, async (req) =>
    req.tx(async (q) => ({
      submissions: (await q.query('SELECT * FROM submissions WHERE business_id = $1 ORDER BY section', [req.businessId])).rows,
      documents: (await q.query('SELECT id, filename, mime, size, section, uploaded_by_type, created_at, deleted_at FROM documents WHERE business_id = $1 ORDER BY created_at', [req.businessId])).rows,
    })),
  );

  const SUBMISSION = { auth: 'staff', business: { param: 'id', entity: 'submissions' } } as const;

  route(app, 'POST', '/v1/submissions/:id/request-correction', SUBMISSION, async (req) => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ requestedChanges: z.string().min(1).max(5000) }), req.body);
    return req.tx(async (q) => {
      const s = (await q.query('SELECT * FROM submissions WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!s) throw notFound('Submission');
      if (s.status !== 'submitted') throw conflict(`Only submitted sections can be returned (this one is ${s.status})`, 'INVALID_TRANSITION');
      const after = (await q.query(`UPDATE submissions SET status = 'correction_requested', requested_changes = $2 WHERE id = $1 RETURNING *`, [id, body.requestedChanges])).rows[0];
      await q.query(`UPDATE businesses SET engagement_status = 'correction_requested' WHERE id = $1`, [req.businessId]);
      const b = (await q.query('SELECT contact_email, business_name FROM businesses WHERE id = $1', [req.businessId])).rows[0];
      // Client-facing text only: the requested changes, never internal notes.
      await mailer.send({ to: b.contact_email, template: 'correction_requested', subject: `Changes requested for ${b.business_name}`,
        text: `Please update the "${s.section}" section of your onboarding: ${body.requestedChanges}` });
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'submission.request_correction', entity: 'submissions', entityId: id, before: { status: s.status }, after: { status: after.status } });
      return after;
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
      const open = (await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM submissions WHERE business_id = $1 AND status <> 'validated'`, [req.businessId])).rows[0]!.n;
      await q.query(`UPDATE businesses SET engagement_status = $2 WHERE id = $1`, [req.businessId, open === 0 ? 'validated' : 'under_review']);
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'submission.validate', entity: 'submissions', entityId: id });
      return after;
    });
  });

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

  route(app, 'POST', '/v1/documents/:id/delete', { auth: 'staff', business: { param: 'id', entity: 'documents' } }, async (req) => {
    const { id } = req.params as { id: string };
    return req.tx(async (q) => {
      const d = (await q.query('UPDATE documents SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id, deleted_at', [id])).rows[0];
      if (!d) throw notFound('Document');
      await audit(q, { ...req.auditActor(), businessId: req.businessId, action: 'document.soft_delete', entity: 'documents', entityId: id });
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
