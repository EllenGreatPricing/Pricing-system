import { useState } from 'react';
import { Banner, Button } from './ui';

/**
 * Fix list U1: what happened to an email, said plainly. When it went out, the screen says
 * so; when it did not (email is switched off or failed), the screen says that too and
 * shows the link to copy and pass on by hand. Never "emailed" unless it was.
 */
export function LinkNotice({
  emailDelivered,
  sentTo,
  url,
  what,
  validFor,
}: {
  emailDelivered: boolean;
  sentTo?: string | null;
  /** The link to pass on when no email went out. Null when the API kept it back because the email arrived. */
  url?: string | null;
  /** "onboarding link", "set-password link" */
  what: string;
  /** "14 days", "72 hours" */
  validFor?: string;
}) {
  if (emailDelivered) {
    return <Banner tone="ok">The {what} was emailed to {sentTo ?? 'the recipient'}{validFor ? `. It works for ${validFor}` : ''}.</Banner>;
  }
  return (
    <Banner tone="warn">
      <div className="stack">
        <span>
          No email was sent{sentTo ? ` to ${sentTo}` : ''}: this system is not sending email at the moment. Copy the {what} below and pass it on
          yourself{validFor ? `. It works for ${validFor}` : ''}.
        </span>
        {url && <CopyField value={url} label={what} />}
      </div>
    </Banner>
  );
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="row">
      <input className="input" readOnly value={value} aria-label={label} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1, minWidth: 0 }} />
      <Button
        variant="secondary"
        size="small"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            /* the field is selectable: copy by hand */
          }
        }}
      >
        {copied ? 'Copied' : 'Copy link'}
      </Button>
    </div>
  );
}
