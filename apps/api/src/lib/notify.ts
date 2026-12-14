import type { Queryable } from '../db/types';
import type { Mail, Mailer, MailResult } from './mailer';

/**
 * Sends an email and records what happened to it in `notifications` (spec 1.16).
 * The payload is shown to staff later, so it never carries a link, a token or internal notes.
 */
export async function sendEmail(
  q: Queryable,
  mailer: Mailer,
  mail: Mail & { businessId?: string | null; payload?: Record<string, unknown> },
): Promise<MailResult> {
  const { businessId, payload, ...message } = mail;
  const result = await mailer.send(message);
  await q.query(
    `INSERT INTO notifications (recipient_type, recipient, business_id, template, payload, status, sent_at)
     VALUES ('email', $1, $2, $3, $4, $5, CASE WHEN $5 = 'sent' THEN now() END)`,
    [mail.to, businessId ?? null, mail.template, JSON.stringify({ subject: mail.subject, ...(payload ?? {}) }), result.status],
  );
  return result;
}
