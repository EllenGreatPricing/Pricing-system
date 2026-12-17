import type { Config } from '../config';
import { withContext } from '../db/context';
import type { Database } from '../db/types';
import type { Mailer } from '../lib/mailer';
import { notifyStaff, sendEmail } from '../lib/notify';
import { audit } from '../lib/audit';

/** Reminders go out at these many days before the end date; 0 is the day access ends. */
export const REMINDER_DAYS = [30, 14, 7, 1, 0] as const;

/**
 * Daily job (fix list M9, spec 1.16): reminds staff and the client of a licence ending within
 * 30 days, once per step in REMINDER_DAYS, and says so once more when access has ended.
 * Safe to run as often as you like: each step is sent once per licence, and setting the
 * licence again starts the steps over.
 */
export async function runLicenceReminders(db: Database, mailer: Mailer, config: Config, today?: string) {
  return withContext(db, { role: 'super_admin', actorId: null, businessId: null }, async (q) => {
    const rows = (
      await q.query<{ id: string; business_id: string; business_name: string; contact_email: string; expires_on: string; days: number; last_reminder_days: number | null }>(
        `SELECT l.id, l.business_id, b.business_name, b.contact_email, to_char(l.expires_on, 'YYYY-MM-DD') AS expires_on,
                (l.expires_on - d.today)::int AS days, l.last_reminder_days
         FROM licences l JOIN businesses b ON b.id = l.business_id,
              (SELECT COALESCE($1::date, (now() AT TIME ZONE $2)::date) AS today) d
         WHERE l.status = 'active' AND b.workspace_status IN ('active', 'suspended')
           AND l.expires_on BETWEEN d.today - 7 AND d.today + 30`,
        [today ?? null, config.APP_TIMEZONE],
      )
    ).rows;
    const sent: { businessId: string; step: number }[] = [];
    for (const l of rows) {
      // The smallest step the licence has reached: 20 days left is the 30-day reminder.
      const step = l.days <= 0 ? 0 : REMINDER_DAYS.filter((d) => d > 0 && d >= l.days).at(-1)!;
      if (l.last_reminder_days !== null && l.last_reminder_days <= step) continue;
      const ended = step === 0;
      await notifyStaff(q, {
        event: ended ? 'licence_expired' : 'licence_expiring', businessId: l.business_id, audience: ['team', 'super_admin'],
        payload: { businessName: l.business_name, expiresOn: l.expires_on, daysLeft: Math.max(l.days, 0) },
      });
      await sendEmail(q, mailer, {
        to: l.contact_email, template: ended ? 'licence_expired' : 'licence_expiring', businessId: l.business_id,
        subject: ended ? `Your ${l.business_name} workspace access has ended` : `Your ${l.business_name} workspace access ends on ${l.expires_on}`,
        text: ended
          ? `Access to your workspace ended on ${l.expires_on}. Contact your consultant to renew it.`
          : `Access to your workspace ends on ${l.expires_on} (${l.days} day${l.days === 1 ? '' : 's'} from now). Contact your consultant to renew it.`,
        payload: { expiresOn: l.expires_on, daysLeft: Math.max(l.days, 0) },
      });
      await q.query('UPDATE licences SET last_reminder_days = $2 WHERE id = $1', [l.id, step]);
      await audit(q, { actorType: 'system', actorId: null, businessId: l.business_id, action: 'licence.reminder', entity: 'licences', entityId: l.id, after: { step, expiresOn: l.expires_on } });
      sent.push({ businessId: l.business_id, step });
    }
    return sent;
  });
}

/** Runs the reminders now and then every hour; each step goes out once, so the hour only bounds the delay. */
export function scheduleLicenceReminders(db: Database, mailer: Mailer, config: Config, log: (err: unknown) => void) {
  const run = () => runLicenceReminders(db, mailer, config).catch(log);
  void run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
