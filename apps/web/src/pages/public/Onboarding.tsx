import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, ArrowRight, Bell, Building2, CalendarClock, Check, ChefHat, ChevronDown, CircleCheck, CircleHelp, ClipboardCheck, Clock3, Crown, FileText, Info, LayoutDashboard, LifeBuoy, Lightbulb, Lock, LogOut, Menu, Pencil, Save, Scale, Search, Settings as SettingsIcon, Store, TrendingUp, X } from 'lucide-react';
import { api, ApiError, errorMessage } from '../../lib/api';
import { date, dateTime, setCurrency } from '../../lib/format';
import { BrandMark } from '../../components/Brand';
import { supportText, useAppConfig } from '../../lib/config';
import { Banner, Button, ErrorBanner, Loading, Select, useToast } from '../../components/ui';
import { ConfirmField, ItemsField, ScalarField } from './onboarding/fields';
import {
  clockAt, isComplete, isSent, OTHER, sectionState, stagesOf, STATE_LABEL, str, summarise, toPayload, toRow, toValues,
  type Clock, type Timeline, type Ctx, type Doc, type Form, type FormField, type FormsResponse, type OnRecord, type Row, type SectionState, type Submission, type Values,
} from './onboarding/model';

// The form is drawn from the definition the API sends (apps/api/src/lib/onboarding-forms.ts).
// This file is the portal around it: the welcome page, the section menu, the header with the
// client's progress, each section's page, the review before submission and the confirmation.

const TOKEN_KEY = 'egf.onboarding';
const VIEW_KEY = 'egf.onboarding.view';
const TAGLINE = 'Building the Engine Behind Operational Excellence for Food Businesses';
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.csv,.xlsx,.docx';
const MIME_OK = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const MAX_BYTES = 10 * 1024 * 1024;
// Browsers disagree about a file's type (Windows calls a .csv an Excel file, or gives no type),
// so the extension decides, and the upload is labelled with the type that extension means.
const TYPE_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const typeOf = (file: File) => TYPE_BY_EXT[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? (MIME_OK.has(file.type) ? file.type : null);

/** Take the token out of the address bar on first load so it is not left in history or screenshots. */
function useOnboardingToken(): string | null {
  return useMemo(() => {
    const url = new URL(window.location.href);
    // New links carry the token in the path (/onboard/<token>); older ones as ?token=.
    const inPath = /^\/onboard\/([\w-]{20,})\/?$/.exec(url.pathname)?.[1] ?? null;
    const fromUrl = inPath ?? url.searchParams.get('token');
    if (fromUrl) {
      try {
        // A link opened afresh starts at the welcome page, whatever page was open before.
        if (sessionStorage.getItem(TOKEN_KEY) !== fromUrl) sessionStorage.removeItem(VIEW_KEY);
        sessionStorage.setItem(TOKEN_KEY, fromUrl);
      } catch {
        /* storage blocked: keep using the in-memory value */
      }
      url.searchParams.delete('token');
      window.history.replaceState(null, '', (inPath ? '/onboard' : url.pathname) + url.search + url.hash);
      return fromUrl;
    }
    try {
      return sessionStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  }, []);
}

/** Which page of the portal is open: the welcome, a section, the documents, the review or the confirmation. */
type View = string;
const WELCOME = 'welcome', OVERVIEW = 'dashboard', DOCUMENTS = 'documents', REVIEW = 'review', BUSINESS = 'business', NOTICES = 'notifications', SUPPORT = 'support', SETTINGS = 'settings';
/** Parts of the client portal that open once their results exist. They are named in the menu, and closed until then. */
const LATER = ['Food Costing', 'Reports', 'Price Management'];
const storedView = () => { try { return sessionStorage.getItem(VIEW_KEY); } catch { return null; } };

type Leave = (how: 'continue' | 'switch') => Promise<boolean>;
type SectionHandle = { leave: Leave };

export function Onboarding() {
  const token = useOnboardingToken();
  const q = useQuery({
    queryKey: ['onboarding', token],
    queryFn: () => api<FormsResponse>('/v1/onboarding/forms', { onboardingToken: token!, auth: false }),
    enabled: !!token,
    retry: false,
  });
  const [view, setViewState] = useState<View>(() => storedView() ?? WELCOME);
  const [menu, setMenu] = useState(false);
  const [loggedOut, setLoggedOut] = useState(false);
  const section = useRef<SectionHandle>(null);
  const config = useAppConfig();
  const qc = useQueryClient();
  // The countdown begins once, when the client chooses Get Started. Asking again changes nothing.
  const start = useMutation({
    mutationFn: () => api('/v1/onboarding/start', { method: 'POST', onboardingToken: token!, auth: false, body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['onboarding', token] }),
  });
  const now = useServerNow(q.data?.timeline.now, q.dataUpdatedAt);

  if (loggedOut) return <LoggedOut />;
  if (!token) return <LinkProblem reason="missing" />;
  if (q.error) {
    if (q.error instanceof ApiError && (q.error.status === 401 || q.error.status === 403)) {
      return <LinkProblem reason={q.error.status === 403 ? 'closed' : 'invalid'} />;
    }
    return <Plain><ErrorBanner error={q.error} /></Plain>;
  }
  if (!q.data) return <Plain><Loading /></Plain>;

  const { forms, submissions, documents, businessName, business, prefill, regions, refs, timeline, problems, engagement } = q.data;
  // Every price in the form is labelled in the costing currency the client chose (or the one on record).
  setCurrency(q.data.currency);
  const bySection = new Map(submissions.map((s) => [s.section, s]));
  const stateOf = (f: Form) => sectionState(bySection.get(f.section), problems[f.section]);
  const states = forms.map(stateOf);
  const complete = states.filter(isComplete).length;
  const allSent = states.every(isSent);
  const changes = forms.filter((_, i) => states[i] === 'changes');
  const steps = [...forms.map((f) => f.section), DOCUMENTS, REVIEW];
  // Before the client has started, the link opens on the welcome page. After that, on their dashboard.
  const open = !timeline.startedAt ? WELCOME : [OVERVIEW, BUSINESS, NOTICES, SUPPORT, SETTINGS, ...steps].includes(view) ? view : OVERVIEW;
  const current = forms.find((f) => f.section === open);

  const show = (next: View) => {
    try { if (next === WELCOME) sessionStorage.removeItem(VIEW_KEY); else sessionStorage.setItem(VIEW_KEY, next); } catch { /* ignore */ }
    setViewState(next);
    setMenu(false);
    window.scrollTo({ top: 0 });
  };
  /** Moves to another page. A section saves what was typed first, and may refuse to be left. */
  const go = async (next: View, how: 'continue' | 'switch' = 'switch') => {
    if (next === open) return setMenu(false);
    if (section.current && !(await section.current.leave(how))) return;
    show(next);
  };
  const after = (step: string) => steps[steps.indexOf(step) + 1] ?? REVIEW;
  const before = (step: string) => steps[steps.indexOf(step) - 1] ?? OVERVIEW;
  /** Where "Get Started" leads: the first section that still needs something, or the review. */
  const resume = (changes[0] ?? forms.find((_, i) => !isComplete(states[i]!)))?.section ?? (allSent ? OVERVIEW : REVIEW);
  const clock = clockAt(timeline, now);
  const requests = changes.map((f) => ({ form: f, text: bySection.get(f.section)?.requested_changes ?? null }));
  const notices = noticesOf(timeline, requests);
  const summaries = <SectionSummaries forms={forms} states={states} bySection={bySection} problems={problems} documents={documents} onEdit={(sec) => go(sec)} />;
  const percent = Math.round((complete / forms.length) * 100);

  const ctx: Ctx = {
    token, forms, regions,
    options: (source) => refs[source] ?? [],
    entries: (sec, field) => {
      const rows = bySection.get(sec)?.payload?.[field];
      return Array.isArray(rows) ? (rows as Row[]) : [];
    },
    refs: (from) => {
      const rows = bySection.get(from.section)?.payload?.[from.field];
      return Array.isArray(rows) ? [...new Set(rows.map((r) => str((r as Record<string, unknown>)?.[from.column]).trim()).filter(Boolean))] : [];
    },
  };

  if (open === WELCOME) {
    return <Welcome businessName={businessName} timeline={timeline} clock={clock} complete={complete} total={forms.length} allSent={allSent} changes={changes.length}
      started={submissions.length > 0} busy={start.isPending} error={start.error}
      onStart={async () => { try { await start.mutateAsync(); show(submissions.length ? OVERVIEW : resume); } catch { /* shown on the page */ } }} />;
  }

  /**
   * Leaves the portal on this device: the link is forgotten here, so the next person at this
   * screen cannot open it. Everything saved stays saved, and the link itself still works.
   */
  const logOut = async () => {
    if (section.current && !(await section.current.leave('switch'))) return;
    try { sessionStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(VIEW_KEY); } catch { /* ignore */ }
    qc.removeQueries({ queryKey: ['onboarding', token] });
    setLoggedOut(true);
  };
  // What the header search looks through: the pages of the portal, the nine sections, and every
  // record the client has saved (an ingredient, a product, an expense), which opens its section.
  const searchItems: SearchItem[] = [
    { label: 'Dashboard', hint: 'Page', to: OVERVIEW }, { label: 'My Business', hint: 'Page', to: BUSINESS }, { label: 'Notifications', hint: 'Page', to: NOTICES },
    { label: 'Support', hint: 'Page', to: SUPPORT }, { label: 'Settings', hint: 'Page', to: SETTINGS },
    { label: 'Supporting Documents', hint: 'Onboarding', to: DOCUMENTS }, { label: 'Review and Submit', hint: 'Onboarding', to: REVIEW },
    ...forms.map((f, i) => ({ label: f.title, hint: `Section ${i + 1}`, to: f.section })),
    ...forms.flatMap((f) => summarise(f, bySection.get(f.section)?.payload).flatMap((l) => (l.names ?? []).map((name) => ({ label: name, hint: f.title, to: f.section })))),
    ...documents.map((d) => ({ label: d.filename, hint: 'Document', to: DOCUMENTS })),
  ];
  const inOnboarding = steps.includes(open);
  const toOnboarding = steps.includes(resume) ? resume : REVIEW;
  const initials = businessName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
  const item = (key: string, label: string, sub: string, Icon: typeof Bell, current: boolean, to: string = key) => (
    <button key={key} type="button" className="onb-step" aria-current={current ? 'page' : undefined} onClick={() => go(to)}>
      <span className="onb-step-mark plain"><Icon aria-hidden /></span>
      <span className="onb-step-text"><span>{label}</span><small>{sub}</small></span>
    </button>
  );
  return (
    <div className="onb" data-menu={menu || undefined}>
      <aside className="onb-rail" aria-label="Client portal">
        <div className="onb-rail-head">
          <span className="brand"><BrandMark /><span className="brand-text"><span className="brand-name">Ellen Great</span><span className="brand-product">Consulting</span></span></span>
          <button type="button" className="icon-btn onb-menu-close" aria-label="Close the menu" onClick={() => setMenu(false)}><X aria-hidden /></button>
        </div>
        <p className="onb-rail-line">{TAGLINE}</p>
        <nav className="onb-steps" aria-label="Portal">
          {item(OVERVIEW, 'Dashboard', engagement.label, LayoutDashboard, open === OVERVIEW)}
          {item('onboarding', 'Onboarding', allSent ? 'Submitted' : `${percent}% complete`, ClipboardCheck, inOnboarding, toOnboarding)}
          {LATER.map((label) => (
            <div key={label} className="onb-step locked" aria-disabled="true">
              <span className="onb-step-mark plain"><Lock aria-hidden /></span>
              <span className="onb-step-text"><span>{label}</span><small>Not yet available</small></span>
            </div>
          ))}
          {item(BUSINESS, 'My Business', 'Your saved details', Building2, open === BUSINESS)}
          {item(NOTICES, 'Notifications', notices.length ? `${notices.length} ${notices.length === 1 ? 'message' : 'messages'}` : 'No messages', Bell, open === NOTICES)}
          {item(SUPPORT, 'Support', 'Get help', LifeBuoy, open === SUPPORT)}
          {item(SETTINGS, 'Settings', 'Your details and access', SettingsIcon, open === SETTINGS)}
          <div className="onb-rail-sep" role="presentation" />
          <button type="button" className="onb-step" onClick={logOut}>
            <span className="onb-step-mark plain"><LogOut aria-hidden /></span>
            <span className="onb-step-text"><span>Log Out</span></span>
          </button>
        </nav>
        <div className="onb-help">
          <LifeBuoy aria-hidden />
          <div><strong>Need help?</strong><span>Our support team is here for you.</span></div>
          <button type="button" className="btn small" onClick={() => go(SUPPORT)}>Contact Us<ArrowRight aria-hidden /></button>
        </div>
      </aside>
      <button type="button" className="onb-scrim" aria-label="Close the menu" tabIndex={menu ? 0 : -1} onClick={() => setMenu(false)} />

      <div className="onb-main">
        <header className="onb-top">
          <button type="button" className="icon-btn onb-menu" aria-label="Open the menu" aria-expanded={menu} onClick={() => setMenu(true)}><Menu aria-hidden /></button>
          <span className="onb-top-icon" aria-hidden="true"><Store /></span>
          <div className="onb-top-name">
            <strong>Welcome, {businessName}!</strong>
            <span>Your food costing journey, all in one place.</span>
          </div>
          <PortalSearch items={searchItems} onGo={(v) => go(v)} />
          <button type="button" className="icon-btn onb-bell" aria-label={`Notifications${requests.length ? `: ${requests.length} need your attention` : ''}`} onClick={() => go(NOTICES)}>
            <Bell aria-hidden />{requests.length > 0 && <span className="icon-count">{requests.length}</span>}
          </button>
          <TopChip clock={clock} />
          <AccountMenu initials={initials} name={business.clientName?.trim().split(/\s+/)[0] || businessName} business={businessName} email={business.contactEmail}
            onOpen={(v) => go(v)} onLogOut={logOut} />
        </header>
        {inOnboarding && (
          <div className="onb-lead">
            <div className="onb-banner">
              <span className="onb-banner-icon" aria-hidden="true"><ClipboardCheck /></span>
              <div><strong>Welcome to Your Business Onboarding</strong><span>Complete the sections at your own pace and save your progress.</span></div>
              <span className="onb-banner-step">{current ? `Step ${forms.indexOf(current) + 1} of ${forms.length}` : open === DOCUMENTS ? 'Supporting Documents' : 'Review and Submit'}</span>
            </div>
            <Stepper forms={forms} states={states} open={open} onGo={(v) => go(v)} extras={{ documents: documents.length, allSent }} />
          </div>
        )}

        {current ? (
          <SectionForm key={current.section} ref={section} token={token} form={current} number={forms.indexOf(current) + 1} total={forms.length}
            submission={bySection.get(current.section)} prefill={prefill[current.section]} onRecord={current.section === 'business_profile' ? business : undefined}
            hasDocument={documents.some((d) => d.section === current.section)} ctx={ctx}
            nextTitle={forms[forms.indexOf(current) + 1]?.title ?? 'Supporting Documents'}
            onPrevious={() => go(before(current.section))} onContinue={() => go(after(current.section), 'continue')} />
        ) : open === DOCUMENTS ? (
          <Documents token={token} forms={forms} documents={documents} onPrevious={() => go(before(DOCUMENTS))} onContinue={() => go(REVIEW)} />
        ) : open === OVERVIEW ? (
          <Dashboard forms={forms} states={states} engagement={engagement} timeline={timeline} clock={clock} percent={percent} complete={complete} total={forms.length}
            outstanding={forms.map((f, i) => ({ form: f, state: states[i]!, needs: states[i] === 'changes' ? bySection.get(f.section)?.requested_changes ?? null : problems[f.section]?.[0] ?? null })).filter((o) => !isComplete(o.state))}
            notices={notices} stages={stagesOf(timeline, Object.fromEntries(forms.map((f, i) => [f.section, states[i]!])), allSent)} allSent={allSent}
            onOpen={(v) => go(v)} onContinue={() => go(resume)} />
        ) : open === BUSINESS ? (
          <MyBusiness business={business} summaries={summaries} />
        ) : open === NOTICES ? (
          <Notifications notices={notices} onOpen={(v) => go(v)} />
        ) : open === SETTINGS ? (
          <SettingsPage business={business} contact={supportText(config.data)} onLogOut={logOut} />
        ) : open === SUPPORT ? (
          <Support contact={supportText(config.data)} />
        ) : (
          <Review token={token} forms={forms} states={states} bySection={bySection} problems={problems} documents={documents} timeline={timeline}
            onEdit={(s) => go(s)} onPrevious={() => go(DOCUMENTS)} onSubmitted={() => show(OVERVIEW)} />
        )}
      </div>
    </div>
  );
}

// ── Welcome ──────────────────────────────────────────────────────────────────

/**
 * The server's time, kept moving. The time remaining is worked out from the stored deadline and
 * the server's clock, with the client's device used only to count the seconds since the page
 * was last read, so a wrong date on a phone does not change the countdown.
 */
function useServerNow(serverNow: string | undefined, readAt: number): number {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const offset = serverNow ? new Date(serverNow).getTime() - readAt : 0;
  return Math.max(tick, readAt) + offset;
}

/** Days, hours and minutes remaining, as three figures. */
function Countdown({ clock, size }: { clock: Extract<Clock, { status: 'running' }>; size?: 'large' | 'hero' }) {
  const parts: [number, string][] = [[clock.days, clock.days === 1 ? 'day' : 'days'], [clock.hours, clock.hours === 1 ? 'hour' : 'hours'], [clock.minutes, clock.minutes === 1 ? 'minute' : 'minutes']];
  if (size === 'hero') {
    // The dashboard counts the seconds too. Only days, hours and minutes are read out, so a screen reader is not interrupted every second.
    const shown: [number, string][] = [[clock.days, 'Days'], [clock.hours, 'Hours'], [clock.minutes, 'Minutes'], [clock.seconds, 'Seconds']];
    return (
      <div className={clock.soon ? 'countdown-hero soon' : 'countdown-hero'} role="timer" aria-label={`Time remaining: ${parts.map(([n, l]) => `${n} ${l}`).join(', ')}`}>
        {shown.map(([n, label]) => <span key={label} aria-hidden="true"><b>{String(n).padStart(2, '0')}</b><small>{label}</small></span>)}
      </div>
    );
  }
  return (
    <div className={['countdown-set', size, clock.soon && 'soon'].filter(Boolean).join(' ')} role="timer"
      aria-label={`Time remaining: ${parts.map(([n, l]) => `${n} ${l}`).join(', ')}`}>
      {parts.map(([n, label]) => <span key={label} aria-hidden="true"><b>{n}</b><small>{label}</small></span>)}
    </div>
  );
}

/** The first page a client sees: who it is for, what to do, and one button. The detail is in the invitation email. */
function Welcome({ businessName, timeline, clock, complete, total, allSent, changes, started, busy, error, onStart }: {
  businessName: string; timeline: Timeline; clock: Clock; complete: number; total: number; allSent: boolean; changes: number; started: boolean;
  busy: boolean; error: unknown; onStart: () => void;
}) {
  const message = allSent
    ? 'Your onboarding has been completed and your information is with Ellen Great Consulting for review. You can view your submission status and timeline at any time.'
    : changes
      ? `Your consultant has asked for changes in ${changes === 1 ? 'one section' : `${changes} sections`}. Please update ${changes === 1 ? 'it' : 'them'} and submit again.`
      : started
        ? 'Welcome back. Your progress has been saved, so you can carry on from where you stopped.'
        : 'This is your personal onboarding portal. Here you give us the information we need for your food costing and pricing assessment, one section at a time.';
  const facts = [
    clock.status === 'not_started' && timeline.days
      ? <div key="period"><CalendarClock aria-hidden /><dt>Your onboarding period</dt><dd>{timeline.days} {timeline.days === 1 ? 'day' : 'days'}, counted from when you choose Get Started</dd></div> : null,
    clock.status === 'running' ? <div key="due"><CalendarClock aria-hidden /><dt>Submission deadline</dt><dd>{dateTime(timeline.dueAt)}</dd></div> : null,
    clock.status === 'reached' ? <div key="reached"><AlertCircle aria-hidden /><dt>Onboarding Deadline Reached</dt><dd>{dateTime(timeline.dueAt)}</dd></div> : null,
    clock.status === 'completed' ? <div key="done"><CircleCheck aria-hidden /><dt>Onboarding completed</dt><dd>Submitted {dateTime(timeline.submittedAt)}</dd></div> : null,
    timeline.deliveryDueOn ? <div key="delivery"><CircleCheck aria-hidden /><dt>Results scheduled for delivery by</dt><dd>{date(timeline.deliveryDueOn)}</dd></div> : null,
  ].filter(Boolean);
  return (
    <div className="onb-welcome">
      <aside className="auth-side">
        <span className="auth-brand"><BrandMark /><span><strong>Ellen Great Consulting</strong><span>Client onboarding</span></span></span>
        <p className="auth-line">{TAGLINE}</p>
      </aside>
      <main className="onb-welcome-main">
        <div className="onb-welcome-in">
          <p className="eyebrow">Food costing engagement</p>
          <h1>Welcome,<br />{businessName}</h1>
          <p className="lead">{message}</p>
          {facts.length > 0 && <dl className="onb-facts">{facts}</dl>}
          {clock.status === 'running' && <Countdown clock={clock} size="large" />}
          {started && !allSent && (
            <div className="onb-progress wide" role="progressbar" aria-label="Onboarding progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={complete}
              aria-valuetext={`${complete} of ${total} sections complete`}>
              <div className="onb-progress-text"><span>{complete} of {total} sections complete</span></div>
              <div className="onb-progress-bar"><i style={{ width: `${(complete / total) * 100}%` }} /></div>
            </div>
          )}
          {!!error && <ErrorBanner error={error} />}
          <div>
            <Button className="large" busy={busy} onClick={onStart}>
              {allSent ? 'View Your Onboarding' : changes ? 'Make the Changes' : started ? 'Continue' : 'Get Started'}<ArrowRight aria-hidden />
            </Button>
          </div>
          <p className="muted small">
            You can save your progress and return with this same link.{timeline.days && !allSent ? ' The time allowed keeps running while you are away; your invitation email explains the engagement terms.' : ''}
          </p>
        </div>
      </main>
    </div>
  );
}

// ── Dashboard ────────────────────────────────────────────────────────────────

const STAGE_LABEL = { completed: 'Completed', ongoing: 'Ongoing', outstanding: 'Outstanding' } as const;
type Engagement = FormsResponse['engagement'];
type Notice = { title: string; text?: string; at?: string | null; tone?: 'warn'; open?: string };

/**
 * What the client should know, newest first where a time is known: requests for more
 * information, an update written by the team, changes to the deadline, and the milestones.
 */
function noticesOf(timeline: Timeline, changes: { form: Form; text: string | null }[]): Notice[] {
  const dated: Notice[] = [
    ...timeline.deadlineChanges.map((c) => ({ title: 'Your submission deadline was changed', text: `The deadline is now ${dateTime(c.to)}.`, at: c.at })),
    ...(timeline.submittedAt ? [{ title: 'Your onboarding information was submitted', text: 'It is with Ellen Great Consulting for review.', at: timeline.submittedAt }] : []),
    ...(timeline.startedAt ? [{ title: 'Onboarding started', at: timeline.startedAt }] : []),
  ].sort((a, b) => new Date(b.at!).getTime() - new Date(a.at!).getTime());
  return [
    ...changes.map(({ form, text }): Notice => ({ title: `Additional information requested: ${form.title}`, text: text ?? 'Your consultant has asked for changes in this section.', tone: 'warn', open: form.section })),
    ...(timeline.note ? [{ title: 'Update from Ellen Great Consulting', text: timeline.note }] : []),
    ...dated,
  ];
}

function NoticeList({ notices, onOpen }: { notices: Notice[]; onOpen: (view: string) => void }) {
  if (!notices.length) return <p className="records-empty">No notifications or messages yet. Updates from Ellen Great Consulting appear here.</p>;
  return (
    <ul className="notices">
      {notices.map((n, i) => (
        <li key={i} data-tone={n.tone}>
          <div>
            <strong>{n.title}</strong>
            {n.text && <p style={{ whiteSpace: 'pre-wrap' }}>{n.text}</p>}
            {n.at && <small>{dateTime(n.at)}</small>}
          </div>
          {n.open && <Button variant="secondary" size="small" onClick={() => onOpen(n.open!)}>Open section</Button>}
        </li>
      ))}
    </ul>
  );
}

/** The engagement's status, and the steps it moves through, as the team's work advances it. */
function EngagementStatus({ engagement }: { engagement: Engagement }) {
  const extra = engagement.key === 'additional_information_required';
  return (
    <section className="onb-card stack">
      <div className="row-between">
        <h2>Engagement status</h2>
        <span className={`badge status-badge ${extra ? 'warn' : engagement.key === 'completed' ? 'good' : 'info'}`}>{engagement.label}</span>
      </div>
      <ol className="status-steps" aria-label="Stages of your engagement">
        {engagement.steps.map((label, i) => (
          <li key={label} data-state={i < engagement.step ? 'completed' : i === engagement.step ? 'ongoing' : 'outstanding'} aria-current={i === engagement.step ? 'step' : undefined}>
            <span className="stage-mark">{i < engagement.step ? <Check aria-hidden /> : i + 1}</span>
            <span>{label}</span>
          </li>
        ))}
      </ol>
      <p className="muted small">Your status is updated by Ellen Great Consulting as your engagement progresses.</p>
    </section>
  );
}

type SearchItem = { label: string; hint: string; to: string };

/**
 * The header search: type part of a name, pick it, go there. It looks through the portal's
 * pages, the sections and the client's own saved records, all already on the page, so nothing
 * is asked of the server. Arrow keys move, Enter opens, Escape closes.
 */
function PortalSearch({ items, onGo }: { items: SearchItem[]; onGo: (view: string) => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const q = query.trim().toLowerCase();
  const shown = q ? items.filter((i) => `${i.label} ${i.hint}`.toLowerCase().includes(q)).slice(0, 8) : [];
  const close = () => { setOpen(false); setQuery(''); };
  const pick = (i: SearchItem) => { close(); onGo(i.to); };
  useEffect(() => {
    if (open) listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [current, open]);
  return (
    <div className="shell-search combo onb-search" role="search" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <Search aria-hidden />
      <input
        className="input" type="search" role="combobox" aria-label="Search your portal" aria-expanded={open && !!q} aria-controls={listId} aria-autocomplete="list"
        autoComplete="off" placeholder="Search your portal…" value={query}
        onFocus={() => setOpen(true)}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); setCurrent(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setCurrent((i) => Math.min(shown.length - 1, i + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setCurrent((i) => Math.max(0, i - 1)); }
          else if (e.key === 'Enter' && shown[current]) { e.preventDefault(); pick(shown[current]); }
          else if (e.key === 'Escape' && (open || query)) { e.preventDefault(); close(); }
        }}
      />
      {open && q && (
        <ul id={listId} role="listbox" ref={listRef} className="combo-list" tabIndex={-1}>
          {shown.length === 0 && <li className="combo-empty">Nothing matches “{query.trim()}”</li>}
          {shown.map((i, n) => (
            <li key={`${i.to}:${i.label}:${n}`} role="option" aria-selected={n === current} data-active={n === current}
              onMouseEnter={() => setCurrent(n)} onMouseDown={(e) => { e.preventDefault(); pick(i); }}>
              {i.label}<span>{i.hint}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Who the portal belongs to, at the right of the header. Opens a short menu: My Business, Settings, Log Out. */
function AccountMenu({ initials, name, business, email, onOpen, onLogOut }: {
  initials: string; name: string; business: string; email: string | null; onOpen: (view: string) => void; onLogOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const choose = (act: () => void) => () => { setOpen(false); act(); };
  return (
    <div className="account" ref={ref}>
      <button type="button" className="account-btn" aria-expanded={open} aria-controls={menuId} aria-label={`Account: ${name}`} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden="true">{initials}</span>
        <span>Hello, {name}</span>
        <ChevronDown aria-hidden />
      </button>
      {open && (
        <div className="account-menu" id={menuId}>
          <div className="account-who"><strong>{business}</strong>{email && <span>{email}</span>}</div>
          <button type="button" onClick={choose(() => onOpen(BUSINESS))}><Building2 aria-hidden />My Business</button>
          <button type="button" onClick={choose(() => onOpen(SETTINGS))}><SettingsIcon aria-hidden />Settings</button>
          <button type="button" onClick={choose(onLogOut)}><LogOut aria-hidden />Log Out</button>
        </div>
      )}
    </div>
  );
}

/** What the chip in the header says about the time: how long is left, or where onboarding stands. */
function TopChip({ clock }: { clock: Clock }) {
  if (clock.status === 'not_started' || clock.status === 'no_deadline') return null;
  let text = ['Onboarding', 'Submitted'];
  if (clock.status === 'reached') text = ['Onboarding', 'Deadline Reached'];
  else if (clock.status === 'running') {
    const { days, hours, minutes } = clock;
    text = ['Onboarding ends', days ? `in ${days} ${days === 1 ? 'day' : 'days'}` : hours ? `in ${hours} ${hours === 1 ? 'hour' : 'hours'}` : `in ${minutes} min`];
  }
  return (
    <span className={['onb-chip', clock.status === 'reached' || (clock.status === 'running' && clock.soon) ? 'warn' : ''].filter(Boolean).join(' ')}>
      <CalendarClock aria-hidden /><span>{text[0]}<br />{text[1]}</span>
    </span>
  );
}

/**
 * The nine sections in a row, each completed, current or still to do, joined by a line. On the
 * onboarding pages it is also the way between sections, with the documents and the review after them.
 */
function Stepper({ forms, states, open, onGo, extras }: {
  forms: Form[]; states: SectionState[]; open?: string; onGo: (view: string) => void; extras?: { documents: number; allSent: boolean };
}) {
  const ref = useRef<HTMLOListElement>(null);
  // On a narrow screen the row scrolls sideways: keep the current section in view.
  useEffect(() => { ref.current?.querySelector('[aria-current]')?.scrollIntoView({ inline: 'center', block: 'nearest' }); }, [open]);
  // Without a section open (the dashboard), the one being worked on is the first not yet complete.
  const at = open && forms.some((f) => f.section === open) ? open : open ? null : forms.find((_, i) => !isComplete(states[i]!))?.section ?? null;
  return (
    <ol className="stepper" ref={ref} aria-label="Onboarding sections">
      {forms.map((f, i) => {
        const s = states[i]!;
        return (
          <li key={f.section} data-done={isComplete(s) || undefined} data-state={s}>
            <button type="button" aria-current={f.section === at ? 'step' : undefined} title={STATE_LABEL[s]} onClick={() => onGo(f.section)}>
              <span className="stepper-mark">{isComplete(s) ? <Check aria-hidden /> : s === 'changes' ? <AlertCircle aria-hidden /> : i + 1}</span>
              <span className="stepper-label">{f.title}</span>
              <span className="visually-hidden">: {STATE_LABEL[s]}</span>
            </button>
          </li>
        );
      })}
      {extras && (
        <>
          <li data-done={extras.documents > 0 || undefined} className="extra">
            <button type="button" aria-current={open === DOCUMENTS ? 'step' : undefined} onClick={() => onGo(DOCUMENTS)}>
              <span className="stepper-mark"><FileText aria-hidden /></span><span className="stepper-label">Supporting Documents</span>
            </button>
          </li>
          <li data-done={extras.allSent || undefined} className="extra">
            <button type="button" aria-current={open === REVIEW ? 'step' : undefined} onClick={() => onGo(REVIEW)}>
              <span className="stepper-mark">{extras.allSent ? <Check aria-hidden /> : <ClipboardCheck aria-hidden />}</span><span className="stepper-label">Review and Submit</span>
            </button>
          </li>
        </>
      )}
    </ol>
  );
}

/** Results that come later, named on the dashboard without any figure until the real one exists. */
const INSIGHTS: [string, string, typeof Bell][] = [
  ['Food Costing', 'Your food cost, once your costing is complete', ChefHat],
  ['Profit Analysis', 'Your profit margin, product by product', TrendingUp],
  ['Break-Even Point', 'The monthly sales you need to break even', Scale],
  ['Latest Report', 'Your reports from Ellen Great Consulting', FileText],
];

/**
 * The client's home in the portal: the deadline and progress, the nine sections, where things
 * stand and what to do next, what comes later, the engagement's details, and messages. While
 * onboarding is open it leads with onboarding; once everything is submitted it confirms that.
 */
function Dashboard({ forms, states, engagement, timeline, clock, percent, complete, total, outstanding, notices, stages, allSent, onOpen, onContinue }: {
  forms: Form[]; states: SectionState[]; engagement: Engagement; timeline: Timeline; clock: Clock; percent: number; complete: number; total: number;
  outstanding: { form: Form; state: SectionState; needs: string | null }[]; notices: Notice[];
  stages: ReturnType<typeof stagesOf>; allSent: boolean; onOpen: (view: string) => void; onContinue: () => void;
}) {
  const asked = outstanding.find((o) => o.state === 'changes');
  const status = clock.status === 'completed' && !asked
    ? { tone: 'good', title: 'Your onboarding has been successfully completed!', action: ['View What You Submitted', BUSINESS] as const, body: (
        <>
          <p>Thank you for providing the information required for your food costing engagement with Ellen Great Consulting.</p>
          <p>Your submitted information will now proceed for review. We will communicate any additional information or clarification required and keep you informed of the next steps.</p>
          <p>You can continue to access your onboarding portal to view your submission status and progress.</p>
        </>
      ) }
    : asked
      ? { tone: 'warn', title: 'Additional Information Required', action: [`Open ${asked.form.title}`, asked.form.section] as const,
          body: <p>{asked.needs ?? 'Your consultant has asked for changes.'} Please update the section and submit it again.</p> }
      : clock.status === 'reached'
        ? { tone: 'warn', title: 'Onboarding Deadline Reached', action: ['Continue Onboarding', null] as const,
            body: <p>Everything you have saved is kept, and you can still complete and submit your information. Ellen Great Consulting will review the situation and contact you. Any additional charges or revised delivery dates follow your agreed engagement terms.</p> }
        : { tone: 'good', title: 'Your Onboarding is on Track!', action: [complete ? 'Continue Onboarding' : 'Begin Onboarding', null] as const,
            body: <p>You can complete the remaining sections and submit your information within the given timeframe.</p> };
  return (
    <div className="onb-section">
      <div className="onb-page dash">
        <section className="dash-hero" aria-label="Onboarding deadline and progress">
          <div className="dash-hero-clock">
            <Clock3 aria-hidden />
            <div>
              <h2>{clock.status === 'completed' ? 'Onboarding Submitted' : 'Onboarding Deadline'}</h2>
              {clock.status === 'running' ? <Countdown clock={clock} size="hero" />
                : <p className="dash-hero-state">{clock.status === 'completed' ? dateTime(timeline.submittedAt) : clock.status === 'reached' ? 'Deadline Reached' : 'To be confirmed'}</p>}
            </div>
          </div>
          <div className="dash-hero-progress">
            <h2>Progress</h2>
            <strong>{percent}%</strong>
            <div className="onb-progress-bar" role="progressbar" aria-label="Onboarding progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></div>
            <span>{complete} of {total} sections complete</span>
          </div>
          <dl className="dash-hero-dates">
            <div><dt>Started</dt><dd>{timeline.startedAt ? dateTime(timeline.startedAt) : 'Not started'}</dd></div>
            <div><dt>Deadline</dt><dd>{timeline.dueAt ? dateTime(timeline.dueAt) : 'To be confirmed'}</dd></div>
            {timeline.submittedAt && clock.status !== 'completed' && <div><dt>Submitted</dt><dd>{dateTime(timeline.submittedAt)}</dd></div>}
          </dl>
        </section>

        <section className="onb-card stepper-card"><Stepper forms={forms} states={states} onGo={onOpen} /></section>

        <section className="onb-card dash-status" data-tone={status.tone}>
          <span className="dash-status-mark">{status.tone === 'good' ? <Check aria-hidden /> : <AlertCircle aria-hidden />}</span>
          <div className="dash-status-text"><h2>{status.title}</h2>{status.body}</div>
          <Button className="large" onClick={() => (status.action[1] ? onOpen(status.action[1]) : onContinue())}>{status.action[0]}<ArrowRight aria-hidden /></Button>
        </section>

        <section className="onb-card stack">
          <div className="row-between"><h2>Your Business Insights</h2><span className="muted small">Available when your results are ready</span></div>
          <div className="insights">
            {INSIGHTS.map(([title, text, Icon]) => (
              <div key={title} className="insight" aria-disabled="true">
                <Icon aria-hidden />
                <div><strong>{title}</strong><span>{text}</span></div>
                <span className="badge"><Lock aria-hidden />Not yet available</span>
              </div>
            ))}
          </div>
        </section>

        <div className="dash-row three">
          <section className="onb-card stack">
            <h2>Your Engagement Details</h2>
            <dl className="kv">
              <dt>Service</dt><dd>Food Costing Assessment</dd>
              <dt>Start date</dt><dd>{timeline.startedAt ? date(timeline.startedAt) : 'Not started'}</dd>
              <dt>Deadline</dt><dd>{timeline.dueAt ? date(timeline.dueAt) : 'To be confirmed'}</dd>
              {timeline.deliveryDueOn && <><dt>Results by</dt><dd>{date(timeline.deliveryDueOn)}</dd></>}
              <dt>Status</dt><dd><span className={`badge ${engagement.key === 'additional_information_required' ? 'warn' : engagement.key === 'completed' ? 'good' : 'info'}`}>{engagement.label}</span></dd>
            </dl>
            {!allSent && <Guide>Please complete your onboarding within the specified timeframe to ensure timely delivery.</Guide>}
          </section>
          <section className="onb-card stack quick">
            <h2>Quick Actions</h2>
            <ul>
              {!allSent && <li><button type="button" onClick={onContinue}><ClipboardCheck aria-hidden />Continue Onboarding</button></li>}
              <li><button type="button" onClick={() => onOpen(BUSINESS)}><Building2 aria-hidden />View My Business</button></li>
              <li><button type="button" onClick={() => onOpen(SUPPORT)}><LifeBuoy aria-hidden />Contact Support</button></li>
              {['Update Ingredient Prices', 'Request Price Change', 'View Your Reports'].map((l) => (
                <li key={l}><button type="button" disabled title="Opens when your results are ready"><Lock aria-hidden />{l}</button></li>
              ))}
            </ul>
          </section>
          <section className="onb-card licence">
            <h2><Crown aria-hidden />Your Licence</h2>
            <strong>Not yet active</strong>
            <p>Your access licence begins when your results are delivered and your workspace is opened. Its dates will show here.</p>
          </section>
        </div>

        <div className="dash-row two">
          <section className="onb-card stack">
            <h2>Outstanding information</h2>
            {outstanding.length === 0 ? (
              <p className="records-empty">{allSent ? 'Nothing is outstanding. Everything has been submitted.' : 'Every section is complete. Go to Review and Submit to send your information.'}</p>
            ) : (
              <ul className="notices">
                {outstanding.map(({ form, state, needs }) => (
                  <li key={form.section} data-tone={state === 'changes' ? 'warn' : undefined}>
                    <div><strong>{form.title}</strong><p>{needs ?? (state === 'not_started' ? 'Nothing is required here. Open it and continue to confirm.' : 'Open this section to finish it.')}</p></div>
                    <Button variant="secondary" size="small" aria-label={`Open ${form.title}`} onClick={() => onOpen(form.section)}>Open</Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="onb-card stack">
            <div className="row-between">
              <h2>Notifications and messages</h2>
              {notices.length > 3 && <Button variant="ghost" size="small" onClick={() => onOpen(NOTICES)}>View all</Button>}
            </div>
            <NoticeList notices={notices.slice(0, 3)} onOpen={onOpen} />
          </section>
        </div>

        <EngagementStatus engagement={engagement} />

        <section className="onb-card stack-lg">
          <h2>Your onboarding timeline</h2>
          <ol className="timeline-stages">
            {stages.map((st, i) => (
              <li key={st.title} data-state={st.state}>
                <span className="stage-mark">{st.state === 'completed' ? <Check aria-hidden /> : i + 1}</span>
                <span className="stage-text">
                  {st.goTo ? <button type="button" className="link" onClick={() => onOpen(st.goTo!)}>{st.title}</button> : <strong>{st.title}</strong>}
                  <small>{st.detail ?? STAGE_LABEL[st.state]}</small>
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}

// ── My Business, Notifications, Support ──────────────────────────────────────

/** The business's saved details and everything given during onboarding, to look at whenever the client wishes. */
function MyBusiness({ business, summaries }: { business: OnRecord; summaries: ReactNode }) {
  return (
    <div className="onb-section">
      <div className="onb-page">
        <PageHead eyebrow="Your portal" title="My Business">
          <p>The details Ellen Great Consulting holds for your business, and the information you have given. A section your consultant has checked can no longer be changed here, so figures already used in your costing are not altered.</p>
        </PageHead>
        <AlreadyOnRecord b={business} />
        {summaries}
      </div>
    </div>
  );
}

function Notifications({ notices, onOpen }: { notices: Notice[]; onOpen: (view: string) => void }) {
  return (
    <div className="onb-section">
      <div className="onb-page">
        <PageHead eyebrow="Your portal" title="Notifications">
          <p>Messages and requests from Ellen Great Consulting, and the milestones of your onboarding.</p>
        </PageHead>
        <section className="onb-card"><NoticeList notices={notices} onOpen={onOpen} /></section>
      </div>
    </div>
  );
}

function Support({ contact }: { contact: string }) {
  return (
    <div className="onb-section">
      <div className="onb-page">
        <PageHead eyebrow="Your portal" title="Support">
          <p>If something in your portal is unclear, or a detail we hold for your business is wrong, we are glad to help.</p>
        </PageHead>
        <section className="onb-card stack">
          <h2>Contact Ellen Great Consulting</h2>
          <p>For help with your onboarding or your engagement, contact {contact}.</p>
          <p className="muted small">Your progress is saved, so you can leave this page and return with the same link at any time.</p>
        </section>
      </div>
    </div>
  );
}

/**
 * The contact details held for the business, and how the portal is reached. Nothing here is
 * edited by the client yet: a wrong detail is corrected by the team, so the record staff work
 * from and the one the client sees stay the same.
 */
function SettingsPage({ business, contact, onLogOut }: { business: OnRecord; contact: string; onLogOut: () => void }) {
  const rows: [string, string | null][] = [
    ['Business name', business.businessName], ['Business ID', business.businessCode], ['Contact person', business.clientName],
    ['Email', business.contactEmail], ['Phone', business.contactPhone],
  ];
  return (
    <div className="onb-section">
      <div className="onb-page">
        <PageHead eyebrow="Your portal" title="Settings">
          <p>Your contact details and how you reach this portal.</p>
        </PageHead>
        <section className="onb-card stack">
          <h2>Your details</h2>
          <dl className="record-facts wide">
            {rows.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
          <p className="muted small">Messages about your engagement are sent to this email address. To change any of these details, contact {contact}.</p>
        </section>
        <section className="onb-card stack">
          <h2>Access to your portal</h2>
          <p style={{ maxWidth: '70ch' }}>You open this portal with the private link in your invitation email. Anyone who has the link can see and change your information, so keep it to yourself. If it has been shared by mistake, ask for a new link and the old one stops working.</p>
          <p style={{ maxWidth: '70ch' }}>Log out when you finish on a shared computer or phone. Everything you have saved is kept, and your link opens the portal again.</p>
          <div><Button variant="secondary" onClick={onLogOut}><LogOut aria-hidden />Log Out</Button></div>
        </section>
      </div>
    </div>
  );
}

/** What each section holds, one card each, with what is still needed and a way to edit where that is allowed. */
function SectionSummaries({ forms, states, bySection, problems, documents, onEdit }: {
  forms: Form[]; states: SectionState[]; bySection: Map<string, Submission>; problems: Record<string, string[]>; documents: Doc[]; onEdit: (section: string) => void;
}) {
  return (
    <ol className="review-list">
      {forms.map((f, i) => {
        const s = states[i]!;
        const sub = bySection.get(f.section);
        const lines = summarise(f, sub?.payload);
        const wrong = isSent(s) ? [] : problems[f.section] ?? [];
        return (
          <li key={f.section} className="onb-card review-card">
            <div className="review-head">
              <span className="review-number">{i + 1}</span>
              <h2>{f.title}</h2>
              <span className={`badge ${STATE_TONE[s]}`}>{STATE_LABEL[s]}</span>
              <span className="spacer" />
              {s !== 'validated' && s !== 'waived' && (
                <Button variant="secondary" size="small" aria-label={`Edit ${f.title}`} onClick={() => onEdit(f.section)}><Pencil aria-hidden />Edit</Button>
              )}
            </div>
            {s === 'changes' && sub?.requested_changes && <Banner tone="warn"><strong>Changes requested:</strong> {sub.requested_changes}</Banner>}
            {wrong.length > 0 && (
              <div className="review-needs">
                <strong><AlertCircle aria-hidden />Still needed</strong>
                <ul>{wrong.map((w) => <li key={w}>{w}</li>)}</ul>
              </div>
            )}
            {lines.length > 0 ? (
              <dl className="review-facts">
                {lines.map((l) => (
                  <div key={l.label}>
                    <dt>{l.label}</dt>
                    <dd>
                      {l.value}
                      {l.names && l.names.length > 0 && <span className="review-names">{l.names.slice(0, 8).join(', ')}{l.names.length > 8 ? ` and ${l.names.length - 8} more` : ''}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="muted">{s === 'waived' ? 'Not needed for your business.' : 'Nothing entered in this section.'}</p>
            )}
          </li>
        );
      })}
      <li className="onb-card review-card">
        <div className="review-head">
          <span className="review-number"><FileText aria-hidden /></span>
          <h2>Supporting Documents</h2>
          <span className="badge">{documents.length ? `${documents.length} uploaded` : 'Optional'}</span>
        </div>
        <p className="muted">{documents.length ? documents.map((d) => d.filename).join(', ') : 'No documents uploaded.'}</p>
      </li>
    </ol>
  );
}

// ── A section ────────────────────────────────────────────────────────────────

/** The heading every page of the portal opens with. */
function PageHead({ eyebrow, title, children }: { eyebrow?: string; title: string; children?: ReactNode }) {
  return (
    <header className="onb-head">
      {eyebrow && <p className="eyebrow">{eyebrow}</p>}
      <h1>{title}</h1>
      {children}
    </header>
  );
}

/** A light-green panel for guidance that helps the client understand what is wanted. */
function Guide({ children }: { children: ReactNode }) {
  return <div className="guide"><Info aria-hidden /><p>{children}</p></div>;
}

/** Previous, Save Progress and Continue, kept in reach at the foot of the page. */
function Actions({ onPrevious, save, next, nextLabel = 'Continue', busy }: {
  onPrevious: () => void; save?: ReactNode; next?: () => void; nextLabel?: ReactNode; busy?: boolean;
}) {
  return (
    <div className="onb-actions">
      <div className="onb-actions-in">
        <Button variant="secondary" className="onb-previous" aria-label="Previous" onClick={onPrevious}><ArrowLeft aria-hidden /><span>Previous</span></Button>
        <span className="spacer" />
        {save}
        {next && <Button busy={busy} onClick={next}>{nextLabel}<ArrowRight aria-hidden /></Button>}
      </div>
    </div>
  );
}

function SectionForm({ ref, token, form, number, total, submission, prefill, onRecord, hasDocument, ctx, nextTitle, onPrevious, onContinue }: {
  ref: Ref<SectionHandle>; nextTitle: string; token: string; form: Form; number: number; total: number; submission?: Submission; prefill?: Record<string, unknown>;
  onRecord?: OnRecord; hasDocument: boolean; ctx: Ctx; onPrevious: () => void; onContinue: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  // Nothing saved yet: start from what the business record already holds.
  const [values, setValues] = useState<Values>(() => toValues(form, submission?.payload ?? prefill));
  const [saved, setSaved] = useState(() => JSON.stringify(toValues(form, submission?.payload ?? prefill)));
  // An entry being typed in a list that has not been saved to the list yet, list by list.
  const [pendingBy, setPendingBy] = useState<Record<string, string | null>>({});
  const pending = Object.values(pendingBy).find(Boolean) ?? null;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [stuck, setStuck] = useState<string | null>(null);
  const dirty = JSON.stringify(values) !== saved || !!pending;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const status = submission?.status;
  const locked = status === 'validated' || status === 'waived';
  // A section already with the consultant is not quietly taken back: a change to it is sent again.
  const sent = status === 'submitted';

  const save = useMutation({
    // One at a time, in the order they were asked for: a later save never lands before an earlier one.
    scope: { id: `onboarding-${form.section}` },
    mutationFn: (v: { submit: boolean; values: Values; quiet?: boolean }) =>
      api(`/v1/onboarding/submissions/${form.section}`, { method: 'PUT', onboardingToken: token, auth: false, body: { payload: toPayload(form, v.values), submit: v.submit } }),
    onSuccess: (_d, v) => {
      if (!v.quiet) toast(v.submit ? 'Your changes have been submitted' : 'Progress saved');
      setSaved(JSON.stringify(v.values));
      return qc.invalidateQueries({ queryKey: ['onboarding', token] });
    },
  });

  const set = (key: string, v: string | string[] | Row[]) => {
    setValues((prev) => ({ ...prev, [key]: v }));
    setErrors((e) => (key in e ? Object.fromEntries(Object.entries(e).filter(([k]) => k !== key)) : e));
    setStuck(null);
  };
  /**
   * An entry added to, changed in or removed from a list is saved straight away, so a long list
   * is never lost. In a section already sent to the consultant the change waits to be submitted.
   */
  const setList = (key: string, rows: Row[]) => {
    const nextValues = { ...values, [key]: rows };
    setValues(nextValues);
    setErrors({});
    setStuck(null);
    if (!sent) save.mutate({ submit: false, values: nextValues, quiet: true });
  };
  /** Entries the server added from a spreadsheet: already saved, so they are shown without being sent again. */
  const setImported = (f: FormField, raw: Record<string, unknown>[]) => {
    const rows = raw.map((r) => toRow(f.columns!, r));
    const merge = (v: Values): Values => ({ ...v, [f.key]: rows, ...(f.orNone ? { [f.orNone]: '' } : {}) });
    setValues(merge);
    setSaved((was) => JSON.stringify(merge(JSON.parse(was) as Values)));
    qc.invalidateQueries({ queryKey: ['onboarding', token] });
  };

  /** What the section still needs, field by field. The server checks the same things when everything is submitted. */
  const missing = (): Record<string, string> => {
    const found: Record<string, string> = {};
    for (const f of form.fields) {
      const v = values[f.key];
      if (f.type === 'list') {
        const group = f.orNone ? form.fields.filter((x) => x.type === 'list' && x.orNone === f.orNone) : [f];
        const any = group.some((x) => (values[x.key] as Row[]).length > 0);
        if (f.orNone) {
          if (values[f.orNone] !== 'yes' && !any && !hasDocument) found[f.orNone] = `Add at least one ${group[0]!.itemName ?? 'entry'} below, or tick this box if you have none.`;
        } else if (f.required && !any && !hasDocument) {
          found[f.key] = `Add at least one ${f.itemName ?? 'entry'} to continue. You can also attach a file with your list under Supporting Documents.`;
        }
      } else if (f.type === 'multiselect') {
        const picked = v as string[];
        if (f.required && !picked.length) found[f.key] = 'Choose at least one.';
        else if (picked.includes(OTHER) && !str(values[`${f.key}Other`]).trim()) found[`${f.key}Other`] = 'Tell us what it is.';
      } else if (f.type !== 'confirm') {
        const text = str(v).trim();
        if (f.required && !text) found[f.key] = 'Please complete this field.';
        else if (f.other && text === OTHER && !str(values[`${f.key}Other`]).trim()) found[`${f.key}Other`] = 'Tell us what it is.';
      }
    }
    return found;
  };

  const leave: Leave = async (how) => {
    if (locked) return true;
    if (pending) {
      if (how === 'switch') return window.confirm(`You have started ${pending} that has not been saved. Leave this section without saving it?`) && (await store(false));
      // (What was typed in the entry form is dropped; everything else on the page is still saved.)
      setStuck(`You have started ${pending} that has not been saved yet. Save it, or clear it, before you continue.`);
      return false;
    }
    if (how === 'continue') {
      const found = missing();
      setErrors(found);
      if (Object.keys(found).length) {
        setStuck('Some items on this page still need an answer. Complete the ones marked, or choose Save Progress and come back to this section later from the menu.');
        requestAnimationFrame(() => document.querySelector<HTMLElement>('.onb-section [aria-invalid="true"], .onb-section .error')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
        return false;
      }
    }
    return store(how === 'continue');
  };
  /**
   * Saves what is on the page if it has changed. `visit`: a section passed through with Continue
   * is saved even when empty, so it counts as looked at; one only glanced at from the menu is not.
   */
  const store = async (visit: boolean): Promise<boolean> => {
    const changed = JSON.stringify(values) !== saved;
    if (!changed && (submission || !visit)) return true;
    try {
      await save.mutateAsync({ submit: sent, values, quiet: !sent });
      return true;
    } catch {
      return false;
    }
  };
  useImperativeHandle(ref, () => ({ leave }));

  return (
    <form className="onb-section" noValidate onSubmit={(e) => { e.preventDefault(); onContinue(); }}>
      <div className="onb-page">
        <header className="section-bar"><h1>{form.title}</h1><span>Section {number} of {total}</span></header>
        <p className="section-intro">{form.intro}</p>
        {form.note && <Guide>{form.note}</Guide>}
        {(form.why || form.tip) && (
          <div className="tips">
            {form.why && <div className="tip"><CircleHelp aria-hidden /><div><strong>Why do we need this information?</strong><p>{form.why}</p></div></div>}
            {form.tip && <div className="tip"><Lightbulb aria-hidden /><div><strong>Quick Tip</strong><p>{form.tip}</p></div></div>}
          </div>
        )}
        {status === 'correction_requested' && submission?.requested_changes && (
          <Banner tone="warn"><strong>Changes requested by your consultant:</strong> {submission.requested_changes}</Banner>
        )}
        {status === 'validated' && <Banner tone="ok">Your consultant has checked this section. It can no longer be changed here.</Banner>}
        {status === 'waived' && <Banner tone="info">Your consultant has marked this section as not needed for your business.</Banner>}
        {sent && <Banner tone="info">This section has been submitted. You can still correct it: save your changes here and they are sent to your consultant again.</Banner>}
        {onRecord && <AlreadyOnRecord b={onRecord} />}

        <fieldset disabled={locked} className="plain onb-fields">
          {form.fields.some((f) => f.type !== 'list' && f.type !== 'confirm') && (
            <section className="onb-card">
              <div className="onb-form">
                {form.fields.filter((f) => f.type !== 'list' && f.type !== 'confirm').map((f) => (
                  <ScalarField key={f.key} field={f} values={values} set={set} ctx={ctx} locked={locked} errors={errors} />
                ))}
              </div>
              <p className="req-note"><span className="req" aria-hidden="true">*</span> Required</p>
            </section>
          )}
          {form.fields.map((f) =>
            // A list the client has said is empty ("we have none") is not asked for.
            f.type === 'list' && f.orNone && values[f.orNone] === 'yes' ? null
            : f.type === 'confirm' ? (
              <ConfirmField key={f.key} field={f} checked={values[f.key] === 'yes'} onChange={(on) => set(f.key, on ? 'yes' : '')} error={errors[f.key]}
                blocked={form.fields.some((l) => l.orNone === f.key && (values[l.key] as Row[]).length > 0)} />
            ) : f.type === 'list' && f.layout === 'items' ? (
              <ItemsField key={f.key} field={f} section={form.section} rows={values[f.key] as Row[]} onChange={(rows) => setList(f.key, rows)} error={errors[f.key]}
                onPending={(what) => setPendingBy((p) => ({ ...p, [f.key]: what }))} onImported={(rows) => setImported(f, rows)} ctx={ctx} locked={locked} />
            ) : null,
          )}
        </fieldset>

        {save.error && <Banner tone="error">{errorMessage(save.error)}</Banner>}
        {stuck && <Banner tone="warn">{stuck}</Banner>}
        {sent && dirty && !pending && <Banner tone="warn">You have changed this section since you submitted it. Choose Submit Changes to send them.</Banner>}
      </div>
      <Actions onPrevious={onPrevious} next={onContinue} nextLabel={<span>Continue<span className="onb-next-to"> to {nextTitle}</span></span>}
        save={!locked && (
          <Button variant="secondary" disabled={!!pending || (sent && !dirty)} busy={save.isPending && !save.variables?.quiet}
            onClick={() => { setStuck(null); save.mutate({ submit: sent, values }); }}>
            <Save aria-hidden />{sent ? 'Submit Changes' : 'Save Progress'}
          </Button>
        )} />
    </form>
  );
}

/** What the system already holds about the business: shown, not asked for again. */
function AlreadyOnRecord({ b }: { b: OnRecord }) {
  const rows: [string, string | null][] = [
    ['Business name', b.businessName], ['Business ID', b.businessCode], ['Contact person', b.clientName], ['Email', b.contactEmail], ['Phone', b.contactPhone],
  ];
  return (
    <section className="onb-card on-record">
      <h2>Details we already have</h2>
      <dl className="record-facts">
        {rows.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <p className="muted small">You do not need to enter these again. If any of them is wrong, tell your consultant.</p>
    </section>
  );
}

// ── Supporting documents ─────────────────────────────────────────────────────

function Documents({ token, forms, documents, onPrevious, onContinue }: { token: string; forms: Form[]; documents: Doc[]; onPrevious: () => void; onContinue: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [section, setSection] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      if (section) form.append('section', section);
      form.append('file', file);
      return api('/v1/onboarding/documents', { form, onboardingToken: token, auth: false });
    },
    onSuccess: () => {
      toast('Document uploaded');
      if (fileRef.current) fileRef.current.value = '';
      qc.invalidateQueries({ queryKey: ['onboarding', token] });
    },
  });

  const onPick = () => {
    setProblem(null);
    const file = fileRef.current?.files?.[0];
    if (!file) return setProblem('Choose a file first.');
    if (file.size > MAX_BYTES) return setProblem('This file is larger than 10 MB. Save a smaller copy or split it, then try again.');
    const type = typeOf(file);
    if (!type) return setProblem('Upload a PDF, PNG, JPG, CSV, Excel (.xlsx) or Word (.docx) file.');
    upload.mutate(file.type === type ? file : new File([file], file.name, { type }));
  };

  const titleOf = (s: string | null) => forms.find((f) => f.section === s)?.title ?? 'General';

  return (
    <div className="onb-section">
      <div className="onb-page">
        <PageHead eyebrow="Optional" title="Supporting Documents">
          <p>Invoices, price lists, menus or sales records help your consultant check the numbers. PDF, images, CSV, Excel or Word, up to 10 MB each.</p>
        </PageHead>
        <section className="onb-card stack-lg">
          <h2>Upload a document</h2>
          <div className="onb-form">
            <label className="field">
              <span className="field-label">File</span>
              <input ref={fileRef} type="file" accept={ACCEPT} className="input" />
            </label>
            <label className="field">
              <span className="field-label">Relates to</span>
              <Select value={section} onChange={(e) => setSection(e.target.value)}>
                <option value="">General</option>
                {forms.map((f) => <option key={f.section} value={f.section}>{f.title}</option>)}
              </Select>
              <span className="hint">Choose the section the document supports, if there is one.</span>
            </label>
          </div>
          {(problem || upload.error) && <Banner tone="error">{problem ?? errorMessage(upload.error)}</Banner>}
          <div><Button variant="secondary" busy={upload.isPending} onClick={onPick}>Upload document</Button></div>
          <div className="stack">
            <div className="records-head"><h3>Uploaded documents</h3><span className="badge">{documents.length}</span></div>
            {documents.length === 0 ? (
              <p className="records-empty">Nothing uploaded yet. Documents are optional, but they speed up the review.</p>
            ) : (
              <ul className="records">
                {documents.map((d) => (
                  <li key={d.id} className="record">
                    <div className="record-title"><strong>{d.filename}</strong><span>{titleOf(d.section)}</span></div>
                    <dl className="record-facts">
                      <div><dt>Size</dt><dd>{formatSize(d.size)}</dd></div>
                      <div><dt>Uploaded</dt><dd>{date(d.created_at)}</dd></div>
                    </dl>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
      <Actions onPrevious={onPrevious} next={onContinue} nextLabel="Review and Submit" />
    </div>
  );
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ── Review and submit ────────────────────────────────────────────────────────

const STATE_TONE: Record<SectionState, string> = {
  not_started: '', in_progress: 'warn', ready: 'good', submitted: 'info', validated: 'good', waived: 'info', changes: 'warn',
};

/**
 * Everything the client has given, section by section, before it is sent. A section that
 * still needs something says what, and nothing is sent until every section is ready.
 */
function Review({ token, forms, states, bySection, problems, documents, timeline, onEdit, onPrevious, onSubmitted }: {
  token: string; forms: Form[]; states: SectionState[]; bySection: Map<string, Submission>; problems: Record<string, string[]>; documents: Doc[];
  timeline: Timeline; onEdit: (section: string) => void; onPrevious: () => void; onSubmitted: () => void;
}) {
  const qc = useQueryClient();
  const sending = forms.filter((_, i) => !isSent(states[i]!));
  const blocked = sending.filter((f) => (problems[f.section] ?? []).length > 0);
  const resending = sending.length > 0 && sending.every((f) => bySection.get(f.section)?.status === 'correction_requested');
  const submit = useMutation({
    mutationFn: () => api('/v1/onboarding/submit', { method: 'POST', onboardingToken: token, auth: false, body: {} }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['onboarding', token] }); onSubmitted(); },
  });
  return (
    <div className="onb-section">
      <div className="onb-page">
        <PageHead eyebrow="The last step" title="Review and Submit">
          <p>
            {sending.length === 0
              ? 'Your information has been submitted. This is what Ellen Great Consulting has received from you.'
              : 'Look over what you have given in each section. Choose Edit to correct anything, then submit your information when it is all ready.'}
          </p>
        </PageHead>
        {sending.length === 0 && <Banner tone="ok">Everything has been submitted and is with Ellen Great Consulting for review. If anything needs correcting, your consultant will ask for changes here.</Banner>}

        <SectionSummaries forms={forms} states={states} bySection={bySection} problems={problems} documents={documents} onEdit={onEdit} />

        {sending.length > 0 && (
          <section className="onb-card submit-card">
            <h2>{resending ? 'Submit your changes' : 'Submit your information'}</h2>
            <p>
              Submitting sends your information to Ellen Great Consulting for review. It does not mean that your food costing has been completed or approved.
              {timeline.dueAt ? ` Your submission deadline is ${dateTime(timeline.dueAt)}.` : ''}
            </p>
            {blocked.length > 0 && (
              <Banner tone="warn">
                {blocked.length === 1 ? 'One section still needs' : `${blocked.length} sections still need`} something before you can submit: {blocked.map((f) => f.title).join(', ')}.
              </Banner>
            )}
            {submit.error && <Banner tone="error">{errorMessage(submit.error)}</Banner>}
            <div>
              <Button className="large" disabled={blocked.length > 0} busy={submit.isPending} onClick={() => submit.mutate()}>
                {resending ? 'Submit Changes' : 'Submit Information'}<ArrowRight aria-hidden />
              </Button>
            </div>
          </section>
        )}
      </div>
      <Actions onPrevious={onPrevious} />
    </div>
  );
}

// ── When the link cannot be used ─────────────────────────────────────────────

/** A plain page with the Ellen Great bar, for the moments before the portal can be shown. */
function Plain({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="public-top">
        <span className="brand"><BrandMark /><span className="brand-text"><span className="brand-name">Ellen Great</span><span className="brand-product">Client onboarding</span></span></span>
      </header>
      <div className="public-wrap">{children}</div>
    </>
  );
}

/** After Log Out: the link has been forgotten on this device. */
function LoggedOut() {
  return (
    <Plain>
      <div className="panel">
        <div className="panel-body stack">
          <h1>You have logged out</h1>
          <p style={{ maxWidth: '60ch' }}>Everything you saved is kept. To return to your portal, open the link in your invitation email from Ellen Great Consulting.</p>
        </div>
      </div>
    </Plain>
  );
}

function LinkProblem({ reason }: { reason: 'missing' | 'invalid' | 'closed' }) {
  useEffect(() => {
    if (reason !== 'closed') return;
    try {
      sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /* ignore */
    }
  }, [reason]);
  const text = {
    missing: 'Each business has its own onboarding link. Open the link Ellen Great sent you, or ask your consultant to send a new one.',
    invalid: 'This onboarding link has expired or been replaced by a newer one. Ask your consultant to send you a new link.',
    closed: 'Onboarding for this business is finished and your workspace is open. Sign in with the email and password you set up instead.',
  }[reason];
  return (
    <Plain>
      <div className="panel">
        <div className="panel-body stack">
          <h1>{reason === 'closed' ? 'Onboarding is complete' : reason === 'missing' ? 'Open your onboarding link' : 'This link does not work'}</h1>
          <p style={{ maxWidth: '60ch' }}>{text}</p>
          {reason === 'closed' && (
            <div><a className="btn" href="/login">Go to sign in</a></div>
          )}
        </div>
      </div>
    </Plain>
  );
}
