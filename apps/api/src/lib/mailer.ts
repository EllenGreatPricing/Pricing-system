import nodemailer from 'nodemailer';
import type { Config } from '../config';

/** `html` is optional: a message without it goes out as plain text only. */
export type Mail = { to: string; template: string; subject: string; text: string; html?: string };

/**
 * What happened to a message. Only `sent` means it left for the recipient's inbox;
 * screens word themselves from this and never say "emailed" otherwise.
 */
export type MailResult = { status: 'sent' | 'failed' | 'skipped'; delivered: boolean };

export interface Mailer {
  /** Whether this system sends email at all. False means links are copied from the screen. */
  readonly enabled: boolean;
  send(mail: Mail): Promise<MailResult>;
}

const SENT: MailResult = { status: 'sent', delivered: true };
const SKIPPED: MailResult = { status: 'skipped', delivered: false };
const FAILED: MailResult = { status: 'failed', delivered: false };

/**
 * Development and test mailer: keeps an outbox in memory and logs the subject line.
 * Nothing leaves the machine, so it reports messages as not delivered unless a test
 * asks it to stand in for a working provider.
 */
export class OutboxMailer implements Mailer {
  outbox: Mail[] = [];
  enabled: boolean;
  constructor(
    private log: (m: string) => void = () => {},
    opts: { delivers?: boolean } = {},
  ) {
    this.enabled = opts.delivers ?? false;
  }
  async send(mail: Mail) {
    this.outbox.push(mail);
    this.log(`[mail] to=${mail.to} template=${mail.template} subject="${mail.subject}"`);
    return this.enabled ? SENT : SKIPPED;
  }
}

/** Email switched off on purpose (MAIL_DRIVER=off): staff copy each link from the screen. */
export class OffMailer implements Mailer {
  readonly enabled = false;
  async send() {
    return SKIPPED;
  }
}

/** Any provider that speaks SMTP (Brevo, Postmark, SES, Resend, Google Workspace...). */
export class SmtpMailer implements Mailer {
  readonly enabled = true;
  private transport: nodemailer.Transporter;
  constructor(
    private opts: { host: string; port: number; secure: boolean; user?: string; password?: string; from: string; support?: string },
    private onError: (err: unknown, mail: Mail) => void = () => {},
  ) {
    this.transport = nodemailer.createTransport({
      host: opts.host,
      port: opts.port,
      secure: opts.secure,
      auth: opts.user ? { user: opts.user, pass: opts.password ?? '' } : undefined,
    });
  }
  async send(mail: Mail) {
    try {
      await this.transport.sendMail({
        from: this.opts.from, to: mail.to, subject: mail.subject, text: mail.text + footer(this.opts.support),
        ...(mail.html ? { html: mail.html + htmlFooter(this.opts.support) } : {}),
        // The sender is a no-reply address: a reply goes to the support contact when it is an email address.
        ...(this.opts.support && EMAIL.test(this.opts.support) ? { replyTo: this.opts.support } : {}),
      });
      return SENT;
    } catch (err) {
      // A failed message never fails the action that triggered it: the caller shows the link instead.
      this.onError(err, mail);
      return FAILED;
    }
  }
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
/** Every email says where to get help, since nobody reads the sending address. */
export const footer = (support: string | undefined) =>
  `\n\n--\nEllen Great. This address does not receive replies. ${support ? `For help, contact ${support}.` : 'For help, contact your Ellen Great consultant.'}`;
const htmlFooter = (support: string | undefined) =>
  `<p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#434f47;border-top:1px solid #d9dfd8;margin:24px 0 0;padding-top:12px;max-width:600px;">${
    footer(support).replace(/^\s*--\s*/, '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
  }</p>`;

export function createMailer(cfg: Config, log: { info(m: string): void; error(o: unknown, m: string): void }): Mailer {
  if (cfg.MAIL_DRIVER === 'smtp') {
    return new SmtpMailer(
      { host: cfg.SMTP_HOST!, port: cfg.SMTP_PORT, secure: cfg.SMTP_SECURE ?? cfg.SMTP_PORT === 465, user: cfg.SMTP_USER, password: cfg.SMTP_PASSWORD, from: cfg.MAIL_FROM!, support: cfg.SUPPORT_CONTACT },
      (err, mail) => log.error({ err, template: mail.template }, 'email could not be sent'),
    );
  }
  if (cfg.MAIL_DRIVER === 'off') return new OffMailer();
  return new OutboxMailer((m) => log.info(m));
}
