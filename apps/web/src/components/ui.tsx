import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink, useLocation } from 'react-router';
import { ArrowLeft, ArrowRight, Eye, EyeOff } from 'lucide-react';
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

export const Input = ({ ref, ...p }: React.InputHTMLAttributes<HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> }) => <input {...p} ref={ref} className={['input', p.className].filter(Boolean).join(' ')} />;
/**
 * A password box with a button to show what was typed, so a slip can be seen and corrected
 * before submitting. It starts hidden, and goes back to hidden when the form is sent.
 */
export function PasswordInput(p: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const hide = () => setShown(false);
    form.addEventListener('submit', hide);
    return () => form.removeEventListener('submit', hide);
  }, []);
  return (
    <span className="input-affix">
      <Input {...p} ref={ref} type={shown ? 'text' : 'password'} spellCheck={false} autoCapitalize="none" autoCorrect="off" />
      <button type="button" className="input-toggle" aria-pressed={shown} aria-label={shown ? 'Hide password' : 'Show password'} title={shown ? 'Hide password' : 'Show password'}
        onClick={() => setShown((v) => !v)}>
        {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
      </button>
    </span>
  );
}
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
      // Costs, quantities and prices are never negative: digits and a single decimal point only.
      onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, '').replace(/^([^.]*\.)(.*)$/, (_m, a: string, b: string) => a + b.replace(/\./g, '')))}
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
  failed: 'bad', archived: undefined, deactivated: 'bad', disabled: 'bad', none: undefined, warning: 'warn', waived: 'info',
  not_started: undefined, retired: undefined, removed: 'bad', shared: 'good',
  // engagement statuses (spec 1.8)
  new_client: undefined, onboarding_initiated: 'info', information_pending: 'warn', information_submitted: 'info',
  under_internal_review: 'info', assessment_in_progress: 'info', internal_review_and_approval: 'info',
  ready_for_handover: 'good', client_workspace_activated: 'good', completed: 'good',
  info: 'info', target_achieved: 'good', above_target: 'good', below_target: 'warn',
  // food costing requests, their payments, and a business's review (task B)
  new: 'info', under_review: 'info', awaiting_client_response: 'warn', awaiting_payment: 'warn', payment_confirmed: 'good',
  declined: 'bad', withdrawn: undefined, initialised: 'info', success: 'good', flagged: 'bad', abandoned: undefined,
  pending_review: 'warn', reviewed: 'good',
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
  const ref = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  // On a phone the row scrolls sideways: keep the current section in view.
  useEffect(() => {
    ref.current?.querySelector('.active')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [pathname]);
  return (
    <nav className="tabs" aria-label="Sections" ref={ref}>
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
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={wide ? 'modal wide' : 'modal'} aria-labelledby={titleId} onClose={onClose} onCancel={onClose}>
      {open && (
        <>
          <div className="modal-head">
            <h3 id={titleId}>{title}</h3>
            <Button variant="ghost" onClick={onClose} aria-label="Close">Close</Button>
          </div>
          <div className="modal-body">{children}</div>
          {footer && <div className="modal-foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}

export function Figures({ items, nowrap }: { items: { label: string; value: ReactNode }[]; nowrap?: boolean }) {
  return (
    <dl className={nowrap ? 'figures wide' : 'figures'}>
      {items.map((i) => (
        <div key={i.label}>
          <dt>{i.label}</dt>
          <dd>{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ── Module cards ──────────────────────────────────────────────────────
export type ModuleTone = 'blue' | 'green' | 'purple' | 'orange' | 'teal' | 'indigo' | 'rose' | 'slate';
export type Module = { to: string; label: string; text: string; icon: ComponentType<{ 'aria-hidden'?: boolean }>; tone: ModuleTone };

/** A grid of tinted cards, one per place to go: an icon disc, the name, a line about it and an arrow. */
export function ModuleCards({ items, label = 'Modules' }: { items: Module[]; label?: string }) {
  return (
    <nav className="modules" aria-label={label}>
      {items.map(({ to, label, text, icon: Icon, tone }) => (
        <Link key={to} to={to} className={`module ${tone}`}>
          <span className="module-icon"><Icon aria-hidden /></span>
          <strong>{label}</strong>
          <span className="module-text">{text}</span>
          <span className="module-go" aria-hidden="true"><ArrowRight aria-hidden /></span>
        </Link>
      ))}
    </nav>
  );
}

// ── Page band ─────────────────────────────────────────────────────────
export type BandFigure = { label: string; value: ReactNode; note?: ReactNode; tone?: 'loss' };
type BandContent = {
  title: ReactNode;
  /** Colours the title red: an owner verdict that reports a loss. */
  loss?: boolean;
  sub?: ReactNode;
  back?: { to: string; label: string };
  badges?: ReactNode;
  actions?: ReactNode;
  figures?: BandFigure[];
  /** Counts of one kind, all set at the same size. */
  evenFigures?: boolean;
};

/**
 * undefined: no enclosing band, so a page draws its own.
 * null: an enclosing band exists but has not mounted yet.
 */
const BandSlot = createContext<HTMLElement | null | undefined>(undefined);
export const BandSlotProvider = BandSlot.Provider;

function FigureList({ figures, even }: { figures: BandFigure[]; even?: boolean }) {
  return (
    <dl className={even ? 'band-figures even' : 'band-figures'}>
      {figures.map((f) => (
        <div key={f.label}>
          <dt>{f.label}</dt>
          <dd className={f.tone}>{f.value}{f.note && <small>{f.note}</small>}</dd>
        </div>
      ))}
    </dl>
  );
}

function BandBody({ title, loss, sub, back, badges, actions, figures, evenFigures, level }: BandContent & { level: 1 | 2 }) {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <>
      {back && <Link to={back.to} className="band-back"><ArrowLeft aria-hidden />{back.label}</Link>}
      <div className="band-head">
        <div>
          <div className="band-title"><Heading className={loss ? 'loss' : figures && typeof title === 'string' && !back ? 'verdict' : undefined}>{title}</Heading>{badges}</div>
          {sub && <p className="sub">{sub}</p>}
        </div>
        {actions && <div className="row band-actions">{actions}</div>}
      </div>
      {figures && figures.length > 0 && <FigureList figures={figures} even={evenFigures} />}
    </>
  );
}

/** The head that opens every page: title, status, actions and the headline figures. */
export function PageBand({ tabs, slotRef, ...content }: BandContent & { tabs?: { to: string; label: string; end?: boolean }[]; slotRef?: (el: HTMLElement | null) => void }) {
  return (
    <header className="band">
      <BandBody {...content} level={1} />
      {slotRef && <div className="band-slot" ref={slotRef} />}
      {tabs && <Tabs items={tabs} />}
    </header>
  );
}

/** Headline counts a section adds to the band it sits under. Draws nothing where there is no band above it. */
export function BandFigures({ figures }: { figures: BandFigure[] }) {
  const slot = useContext(BandSlot);
  if (!slot || figures.length === 0) return null;
  return createPortal(<FigureList figures={figures} even />, slot);
}

/** A page's own heading and figures. Inside a business it joins that business's band; elsewhere it is the band. */
export function BandDetail(content: BandContent) {
  const slot = useContext(BandSlot);
  if (slot === undefined) return <PageBand {...content} />;
  if (slot === null) return null;
  return createPortal(<div className="band-detail"><BandBody {...content} level={2} /></div>, slot);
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
