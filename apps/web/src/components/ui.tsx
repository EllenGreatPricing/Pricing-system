import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink } from 'react-router';
import { errorMessage } from '../lib/api';
import { humanize } from '../lib/format';

export function Button({
  variant = 'primary',
  size,
  busy,
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; size?: 'small'; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      aria-busy={busy || undefined}
      className={['btn', variant !== 'primary' && variant, size, rest.className].filter(Boolean).join(' ')}
    >
      {children}
    </button>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {error ? <span className="error">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

export const Input = (p: React.InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={['input', p.className].filter(Boolean).join(' ')} />;
export const Textarea = (p: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className="input" />;
export const Select = (p: React.SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className="input" />;

/** Numeric text input: keeps the exact typed decimal as a string. */
export function NumberInput({ value, onChange, ...rest }: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> & { value: string; onChange: (v: string) => void }) {
  return (
    <input
      {...rest}
      className="input num"
      inputMode="decimal"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/[^\d.\-]/g, ''))}
    />
  );
}

export function Panel({ title, actions, children, flush }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean }) {
  return (
    <section className="panel">
      {(title || actions) && (
        <div className="panel-head">
          {typeof title === 'string' ? <h3>{title}</h3> : title}
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      <div className={flush ? 'panel-body flush' : 'panel-body'}>{children}</div>
    </section>
  );
}

const TONES: Record<string, 'good' | 'warn' | 'bad' | 'info' | undefined> = {
  active: 'good', validated: 'good', released: 'good', approved: 'good', profit: 'good', done: 'good', submitted: 'info',
  review: 'info', running: 'info', queued: 'info', pending: 'warn', draft: undefined, correction_requested: 'warn',
  suspended: 'warn', break_even: 'warn', stale: 'warn', invited: 'warn', expired: 'bad', rejected: 'bad', loss: 'bad',
  failed: 'bad', archived: undefined, deactivated: 'bad', disabled: 'bad', none: undefined,
};

export function Status({ value, label }: { value: string | null | undefined; label?: string }) {
  if (!value) return <span className="muted">—</span>;
  const tone = TONES[value];
  return <span className={['badge', tone].filter(Boolean).join(' ')}>{label ?? humanize(value)}</span>;
}

export function Banner({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode }) {
  return <div className={`banner ${tone}`} role={tone === 'error' ? 'alert' : undefined}>{children}</div>;
}

export function ErrorBanner({ error }: { error: unknown }) {
  if (!error) return null;
  return <Banner tone="error">{errorMessage(error)}</Banner>;
}

/** Engine errors stored on a row (calc_errors), shown as direction, not mood. */
export function CalcErrors({ errors }: { errors: { code: string; message: string }[] | null | undefined }) {
  if (!errors || errors.length === 0) return null;
  return (
    <Banner tone="warn">
      These figures could not be calculated:
      <ul>{errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul>
    </Banner>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <p className="muted" role="status">{label}</p>;
}

export function Tabs({ items }: { items: { to: string; label: string; end?: boolean }[] }) {
  return (
    <nav className="tabs" aria-label="Sections">
      {items.map((i) => (
        <NavLink key={i.to} to={i.to} end={i.end} className={({ isActive }) => (isActive ? 'active' : undefined)}>
          {i.label}
        </NavLink>
      ))}
    </nav>
  );
}

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={wide ? 'modal wide' : 'modal'} onClose={onClose} onCancel={onClose}>
      {open && (
        <>
          <div className="modal-head">
            <h3>{title}</h3>
            <Button variant="ghost" onClick={onClose} aria-label="Close">Close</Button>
          </div>
          <div className="modal-body">{children}</div>
          {footer && <div className="modal-foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}

export function Figures({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="figures">
      {items.map((i) => (
        <div key={i.label}>
          <dt>{i.label}</dt>
          <dd>{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ── Toasts ────────────────────────────────────────────────────────────
type Toast = { id: number; text: string; tone: 'ok' | 'error' };
const ToastCtx = createContext<(text: string, tone?: 'ok' | 'error') => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: 'ok' | 'error' = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={t.tone === 'error' ? 'toast error' : 'toast'}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);
