export type Mail = { to: string; template: string; subject: string; text: string };

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/**
 * Development and test mailer: keeps an outbox in memory and logs. Swap for a
 * provider-backed mailer (SES, Postmark, Resend...) in staging/production.
 */
export class OutboxMailer implements Mailer {
  outbox: Mail[] = [];
  constructor(private log: (m: string) => void = () => {}) {}
  async send(mail: Mail) {
    this.outbox.push(mail);
    this.log(`[mail] to=${mail.to} template=${mail.template} subject="${mail.subject}"`);
  }
}
