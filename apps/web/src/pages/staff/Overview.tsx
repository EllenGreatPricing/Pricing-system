import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { date, dateTime, humanize, minorMoney } from '../../lib/format';
import { can } from '../../lib/scope';
import { CopyField, LinkNotice } from '../../components/LinkNotice';
import { useUnsavedChanges } from '../../lib/unsaved';
import { ChartColumn, ChefHat, ClipboardList, FileText, Receipt, ShoppingBasket, TrendingUp } from 'lucide-react';
import { Banner, Button, ErrorBanner, Field, Input, Modal, ModuleCards, Panel, Select, Status, Textarea, useToast, type Module } from '../../components/ui';
import { businessKey, useWorkspace, type Business } from './BusinessWorkspace';
import { businessesKey } from './StaffLayout';

// F6: the engagement status follows the work on its own. By hand there are only two steps:
// marking the engagement completed, and reopening a completed one. Mirrors MANUAL_ENGAGEMENT in the API.
const MANUAL_ENGAGEMENT: Record<string, string[]> = {
  ready_for_handover: ['completed'],
  client_workspace_activated: ['completed'],
  completed: ['client_workspace_activated'],
};
const engagementChoices = (current: string) => [current, ...(MANUAL_ENGAGEMENT[current] ?? [])];

type LinkResult = { emailDelivered: boolean; setPasswordUrl: string | null; sentTo: string; linkValidDays: number };

/**
 * Form state that follows the server copy until the user starts typing. A refetch caused by
 * another panel then no longer wipes what is being edited here.
 */
function useSyncedForm<T>(server: T): [T, (v: T) => void, boolean, () => void] {
  const key = JSON.stringify(server);
  const [form, setForm] = useState(server);
  const synced = useRef(key);
  const dirty = JSON.stringify(form) !== synced.current;
  useEffect(() => {
    if (key === synced.current) return;
    const wasClean = JSON.stringify(form) === synced.current;
    synced.current = key;
    if (wasClean) setForm(server);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return [form, setForm, dirty && JSON.stringify(form) !== key, () => setForm(server)];
}

type StaffDirectory = { items: { id: string; full_name: string; role: string }[] };
export const useDirectory = () => useQuery({ queryKey: ['staff-directory'], queryFn: () => api<StaffDirectory>('/v1/staff/directory'), staleTime: 300_000 });

function useRefresh(id: string) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: businessKey(id) });
    qc.invalidateQueries({ queryKey: businessesKey });
  };
}

export function Overview() {
  const { business: b, me } = useWorkspace();
  // The pages of this business, as cards to start from, like the modules on the staff home page.
  const base = `/staff/businesses/${b.id}`;
  const pages: Module[] = [
    { to: `${base}/onboarding`, label: 'Onboarding', text: 'The client’s answers, section by section, and their documents', icon: ClipboardList, tone: 'green' },
    { to: `${base}/ingredients`, label: 'Ingredients', text: 'What the business buys and what each unit costs', icon: ShoppingBasket, tone: 'blue' },
    { to: `${base}/recipes`, label: 'Recipes & pricing', text: 'What each product costs and what it should sell for', icon: ChefHat, tone: 'orange' },
    { to: `${base}/overhead`, label: 'Overhead', text: 'Operating expenses and the overhead rate', icon: Receipt, tone: 'purple' },
    { to: `${base}/sales`, label: 'Sales', text: 'What was sold, month by month', icon: TrendingUp, tone: 'teal' },
    { to: `${base}/analysis`, label: 'Analysis', text: 'Margins, break-even and where the money goes', icon: ChartColumn, tone: 'indigo' },
    { to: `${base}/reports`, label: 'Reports', text: 'Prepare, approve and hand over the client’s reports', icon: FileText, tone: 'rose' },
  ];
  return (
    <div className="stack">
      {b.workspace_status === 'archived' && (
        <Banner tone="warn">This workspace is archived. The client cannot sign in to make changes. Restore it to continue work.</Banner>
      )}
      <ModuleCards items={pages} label={`Pages of ${b.business_name}`} />
      <div style={{ marginTop: 12 }}>
        <h2>Business details</h2>
        <p className="muted">Contact details, the people on this business, its workspace, onboarding link and licence.</p>
      </div>
      <Review b={b} editable={can.editBusiness(me)} seesRequests={can.has(me, 'requests.view')} />
      <div className="grid-2">
        <Details b={b} editable={can.editBusiness(me)} />
        <div className="stack">
          <People b={b} />
          <Workspace b={b} />
        </div>
      </div>
      <div className="grid-2">
        <OnboardingLink b={b} />
        <Licence b={b} editable={can.superAdmin(me)} />
      </div>
      <ExportData b={b} />
      {can.superAdmin(me) && b.workspace_status === 'archived' && <DeleteBusiness b={b} />}
    </div>
  );
}

/**
 * Task B, sections 9 and 11. A business created from a paid website request arrives here
 * unchecked: this says where it came from (request and payment) and, until someone has gone
 * through the details below and confirmed the costing currency, asks for it to be reviewed.
 */
function Review({ b, editable, seesRequests }: { b: Business; editable: boolean; seesRequests: boolean }) {
  const toast = useToast();
  const refresh = useRefresh(b.id);
  const [currency, setCurrencyCode] = useState(b.currency);
  useEffect(() => setCurrencyCode(b.currency), [b.currency]);
  const pending = b.review_status === 'pending_review';
  const o = b.sourceRequest;
  const review = useMutation({
    mutationFn: () => api(`/v1/businesses/${b.id}/review`, { body: { rowVersion: b.row_version, currency: currency.trim().toUpperCase() } }),
    onSuccess: () => {
      toast(`${b.business_name} marked as reviewed`);
      refresh();
    },
  });
  if (!pending && !o) return null;

  return (
    <Panel title={pending ? 'Review this business' : 'Where this business came from'}>
      <div className="stack">
        {pending && (
          <Banner tone="warn">
            This business was created automatically{o ? ' when the client’s payment was verified' : ''}. Check the details below against what the client sent, correct anything that is wrong, add notes if needed, confirm the costing currency, then mark it as reviewed.
          </Banner>
        )}
        {o && (
          <dl className="kv">
            <dt>Website request</dt>
            <dd>{seesRequests ? <Link to={`/staff/requests/${o.id}`}>{o.reference}</Link> : o.reference} <span className="muted">· received {dateTime(o.received_at)}</span></dd>
            <dt>Payment</dt>
            <dd>{o.payment_reference ? <>{o.payment_reference} · {minorMoney(o.paid_amount, o.paid_currency)} <span className="muted">· verified with Paystack{o.paid_at ? `, paid ${dateTime(o.paid_at)}` : ''}</span></> : '—'}</dd>
            {b.business_code && <><dt>Business ID</dt><dd>{b.business_code}</dd></>}
            {!pending && <><dt>Reviewed</dt><dd>{b.reviewed_at ? dateTime(b.reviewed_at) : '—'}{b.reviewedByName ? ` by ${b.reviewedByName}` : ''}</dd></>}
          </dl>
        )}
        {pending && editable && (
          <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Field label="Costing currency" hint="The currency this business’s costs and prices are worked in. Not the currency the fee was paid in.">
              <Input maxLength={3} value={currency} onChange={(e) => setCurrencyCode(e.target.value)} style={{ textTransform: 'uppercase', maxWidth: 120 }} />
            </Field>
            <Button busy={review.isPending} disabled={currency.trim().length !== 3} onClick={() => review.mutate()}>Mark as reviewed</Button>
          </div>
        )}
        {pending && !editable && <p className="muted" style={{ margin: 0 }}>An Admin reviews the business and marks it as reviewed.</p>}
        {review.error && <ErrorBanner error={review.error} />}
      </div>
    </Panel>
  );
}

function Details({ b, editable }: { b: Business; editable: boolean }) {
  const toast = useToast();
  const refresh = useRefresh(b.id);
  const initial = () => ({
    businessName: b.business_name, clientName: b.client_name, contactEmail: b.contact_email, contactPhone: b.contact_phone ?? '',
    regNumber: b.reg_number ?? '', engagementStatus: b.engagement_status, internalNotes: b.internal_notes ?? '', currency: b.currency,
  });
  const [form, setForm, dirty, discard] = useSyncedForm(initial());
  const set = (k: keyof ReturnType<typeof initial>) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  useUnsavedChanges(editable && dirty);

  const save = useMutation({
    mutationFn: () =>
      api(`/v1/businesses/${b.id}`, {
        method: 'PATCH',
        body: {
          rowVersion: b.row_version,
          businessName: form.businessName, clientName: form.clientName, contactEmail: form.contactEmail,
          contactPhone: form.contactPhone || null, regNumber: form.regNumber || null,
          engagementStatus: form.engagementStatus !== b.engagement_status ? form.engagementStatus : undefined,
          internalNotes: form.internalNotes || null,
          currency: form.currency.trim().toUpperCase(),
        },
      }),
    onSuccess: () => {
      toast('Business details saved');
      refresh();
    },
  });

  return (
    <Panel title="Business details" actions={editable && dirty && <><Button variant="secondary" size="small" onClick={discard}>Discard</Button><Button size="small" busy={save.isPending} onClick={() => save.mutate()}>Save changes</Button></>}>
      <fieldset disabled={!editable} style={{ border: 0, margin: 0, padding: 0 }} className="stack">
        <div className="grid-form">
          <Field label="Business name"><Input value={form.businessName} onChange={set('businessName')} /></Field>
          <Field label="Client name"><Input value={form.clientName} onChange={set('clientName')} /></Field>
          <Field label="Contact email" hint="Also the client’s sign-in email"><Input type="email" value={form.contactEmail} onChange={set('contactEmail')} /></Field>
          <Field label="Phone"><Input value={form.contactPhone} onChange={set('contactPhone')} /></Field>
          <Field label="Registration number"><Input value={form.regNumber} onChange={set('regNumber')} /></Field>
          <Field label="Engagement status" hint={`${(MANUAL_ENGAGEMENT[b.engagement_status] ?? []).length ? '' : 'Moves on by itself as onboarding, costing and reports progress. '}To suspend or archive, use the workspace actions on this page; that status shows beside this one.`}>
            <Select value={form.engagementStatus} onChange={set('engagementStatus')} disabled={!(MANUAL_ENGAGEMENT[b.engagement_status] ?? []).length}>
              {engagementChoices(b.engagement_status).map((s) => (
                <option key={s} value={s}>{s === b.engagement_status ? humanize(s) : s === 'completed' ? 'Mark completed' : 'Reopen (client workspace activated)'}</option>
              ))}
            </Select>
          </Field>
          <Field label="Currency" hint="Three-letter code, such as NGN"><Input maxLength={3} value={form.currency} onChange={set('currency')} style={{ textTransform: 'uppercase' }} /></Field>
        </div>
        <Field label="Internal notes" hint="Staff only. Never shown to the client.">
          <Textarea value={form.internalNotes} onChange={set('internalNotes')} />
        </Field>
      </fieldset>
      <BusinessProfile b={b} />
      {save.error && <ErrorBanner error={save.error} />}
    </Panel>
  );
}

/** What the client told us about the business at onboarding. It arrives when the validated section is carried over. */
function BusinessProfile({ b }: { b: Business }) {
  let country = b.country;
  try {
    if (b.country) country = new Intl.DisplayNames(['en'], { type: 'region' }).of(b.country) ?? b.country;
  } catch { /* keep the code */ }
  const place = [b.city, b.region, country].filter(Boolean).join(', ');
  const any = b.business_type || b.operating_models?.length || place || b.address;
  return (
    <div className="stack-sm" style={{ marginTop: 20 }}>
      <h3 style={{ fontSize: 'var(--text-md)' }}>Business profile</h3>
      {any ? (
        <dl className="kv">
          <dt>Type</dt><dd>{b.business_type ?? '—'}</dd>
          <dt>Operating model</dt><dd>{b.operating_models?.length ? b.operating_models.join(', ') : '—'}</dd>
          <dt>Location</dt><dd>{place || '—'}</dd>
          <dt>Address</dt><dd>{b.address ?? '—'}</dd>
        </dl>
      ) : (
        <p className="muted small">Filled in from the client’s onboarding: business type, operating model, location and costing currency arrive here when the validated Business profile section is carried over on the Onboarding tab.</p>
      )}
    </div>
  );
}

function People({ b }: { b: Business }) {
  const { me } = useWorkspace();
  const toast = useToast();
  const refresh = useRefresh(b.id);
  const dir = useDirectory();
  const [sel, setSel, dirty] = useSyncedForm({ consultant: b.assigned_consultant_id ?? '', admins: [...b.adminIds].sort() });
  const consultant = sel.consultant;
  const admins = sel.admins;
  const setConsultant = (c: string) => setSel({ ...sel, consultant: c });
  const setAdmins = (a: string[]) => setSel({ ...sel, admins: [...a].sort() });

  const mayAssign = can.assign(me);
  const superAdmin = can.superAdmin(me);
  const consultants = dir.data?.items.filter((s) => s.role === 'consultant') ?? [];
  const adminList = dir.data?.items.filter((s) => s.role === 'admin') ?? [];
  const name = (id: string | null) => dir.data?.items.find((s) => s.id === id)?.full_name ?? (id ? 'Unknown' : 'Not assigned');
  const adminsChanged = admins.join() !== [...b.adminIds].sort().join();
  const removed = b.adminIds.filter((a) => !admins.includes(a));
  const manage = can.manageWorkspace(me);
  const [clientLink, setClientLink] = useState<LinkResult | null>(null);
  const sendClientLink = useMutation({
    mutationFn: () => api<LinkResult>(`/v1/businesses/${b.id}/client-account/password-link`, { method: 'POST' }),
    onSuccess: (r) => setClientLink(r),
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const toggleClient = useMutation({
    mutationFn: (action: 'disable' | 'enable') => api(`/v1/businesses/${b.id}/client-account/${action}`, { method: 'POST' }),
    onSuccess: (_d, action) => { toast(action === 'disable' ? 'Client sign-in disabled and signed out' : 'Client sign-in enabled'); refresh(); },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  const save = useMutation({
    mutationFn: () =>
      api(`/v1/businesses/${b.id}/assignment`, {
        method: 'PUT',
        // adminIds is the complete list: an Admin left out stops getting this business's notifications.
        body: { consultantId: consultant || null, ...(superAdmin && adminsChanged ? { adminIds: admins } : {}) },
      }),
    onSuccess: () => {
      toast('Assignment saved');
      refresh();
    },
  });

  return (
    <Panel title="People" actions={mayAssign && dirty && <Button size="small" busy={save.isPending} onClick={() => save.mutate()}>Save assignment</Button>}>
      <div className="stack">
        {mayAssign ? (
          <Field label="Operator" hint="The operator can see and work on this business only once assigned.">
            <Select value={consultant} onChange={(e) => setConsultant(e.target.value)}>
              <option value="">Not assigned</option>
              {consultants.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}
            </Select>
          </Field>
        ) : (
          <dl className="kv"><dt>Operator</dt><dd>{name(b.assigned_consultant_id)}</dd></dl>
        )}
        {superAdmin ? (
          <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="stack-sm">
            <legend className="small" style={{ fontWeight: 600, color: 'var(--ink-2)', marginBottom: 4 }}>Admins who follow this business</legend>
            <span className="muted small">Every Admin can open every business. The Admins ticked here also get this business’s notifications.</span>
            {adminList.length === 0 && <span className="muted small">No Admin accounts yet.</span>}
            {adminList.map((a) => (
              <label key={a.id} className="check">
                <input
                  type="checkbox"
                  checked={admins.includes(a.id)}
                  onChange={(e) => setAdmins(e.target.checked ? [...admins, a.id] : admins.filter((x) => x !== a.id))}
                />
                {a.full_name}
                {b.adminIds.includes(a.id) && admins.includes(a.id) && <span className="muted small">following</span>}
              </label>
            ))}
            {removed.length > 0 && <span className="small" style={{ color: 'var(--warn)' }}>{removed.map(name).join(', ')} will stop getting this business’s notifications when you save.</span>}
          </fieldset>
        ) : (
          <dl className="kv"><dt>Admins following</dt><dd>{b.adminIds.length ? b.adminIds.map(name).join(', ') : 'None'}</dd></dl>
        )}
        {b.clientAccount && (
          <dl className="kv">
            <dt>Client sign-in</dt><dd>{b.clientAccount.email} <Status value={b.clientAccount.status} /></dd>
            <dt>Last signed in</dt><dd>{dateTime(b.clientAccount.last_login_at)}</dd>
          </dl>
        )}
        {b.clientAccount && manage && (
          <div className="row">
            {b.clientAccount.status !== 'disabled' && b.workspace_status !== 'pending' && (
              <Button variant="secondary" size="small" busy={sendClientLink.isPending} onClick={() => sendClientLink.mutate()}>New set-password link</Button>
            )}
            {b.clientAccount.status === 'disabled' ? (
              <Button variant="secondary" size="small" busy={toggleClient.isPending} onClick={() => toggleClient.mutate('enable')}>Enable client sign-in</Button>
            ) : (
              <Button variant="secondary" size="small" busy={toggleClient.isPending} onClick={() => { if (confirm('Disable this client’s sign-in? They are signed out now. Their records are kept.')) toggleClient.mutate('disable'); }}>Disable client sign-in</Button>
            )}
          </div>
        )}
        {clientLink && <LinkNotice emailDelivered={clientLink.emailDelivered} sentTo={clientLink.sentTo} url={clientLink.setPasswordUrl} what="set-password link" validFor={`${clientLink.linkValidDays} days`} />}
        {save.error && <ErrorBanner error={save.error} />}
      </div>
    </Panel>
  );
}

type Action = { key: string; label: string; variant?: 'primary' | 'secondary' | 'danger'; confirm: string; allowed: boolean };

function Workspace({ b }: { b: Business }) {
  const { me } = useWorkspace();
  const toast = useToast();
  const refresh = useRefresh(b.id);
  const [pending, setPending] = useState<Action | null>(null);
  const [activated, setActivated] = useState<LinkResult | null>(null);
  const [licence, setLicence] = useState({ startsOn: '', expiresOn: '' });
  const manage = can.manageWorkspace(me);
  const sup = can.superAdmin(me);

  const actions: Action[] = (
    {
      pending: [{ key: 'activate', label: 'Activate workspace', confirm: 'The client gets a link to set a password and can then sign in. Onboarding closes. Every onboarding section must already be validated or marked not applicable.', allowed: manage }],
      active: [{ key: 'suspend', label: 'Suspend', variant: 'secondary', confirm: 'The client keeps read-only access and can still export their data. Nothing is deleted.', allowed: manage }],
      suspended: [{ key: 'reactivate', label: 'Reactivate', confirm: 'The client can make changes again.', allowed: manage }],
      archived: [{ key: 'restore', label: 'Restore', confirm: 'The workspace returns as suspended. Reactivate it when the client should make changes again.', allowed: sup }],
    } as Record<string, Action[]>
  )[b.workspace_status] ?? [];
  if (b.workspace_status !== 'archived') {
    actions.push({ key: 'archive', label: 'Archive', variant: 'danger', confirm: 'The client loses access. All data is kept and can be restored by the Super Admin.', allowed: sup });
  }

  const run = useMutation({
    mutationFn: (key: string) =>
      api<Partial<LinkResult>>(`/v1/businesses/${b.id}/${key}`, {
        method: 'POST',
        // F4: with no licence yet, the Super Admin sets one as part of activating.
        body: key === 'activate' && needsLicence && sup ? { licence } : undefined,
      }),
    onSuccess: (r, key) => {
      if (key === 'activate' && r && typeof r.emailDelivered === 'boolean') setActivated(r as LinkResult);
      toast(`Workspace ${({ activate: 'activated', suspend: 'suspended', reactivate: 'reactivated', archive: 'archived', restore: 'restored' } as Record<string, string>)[key]}`);
      setPending(null);
      refresh();
    },
  });

  const needsLicence = !b.licence;
  const visible = actions.filter((a) => a.allowed);
  const blockedByLicence = pending?.key === 'activate' && needsLicence && !sup;
  const licenceMissing = pending?.key === 'activate' && needsLicence && sup && (!licence.startsOn || !licence.expiresOn);
  return (
    <Panel title="Workspace">
      <div className="stack">
        <div className="row"><Status value={b.workspace_status} /><span className="muted small">{workspaceHelp(b.workspace_status)}</span></div>
        {activated && <LinkNotice emailDelivered={activated.emailDelivered} sentTo={activated.sentTo} url={activated.setPasswordUrl} what="set-password link" validFor={`${activated.linkValidDays} days`} />}
        {visible.length > 0 ? (
          <div className="row">{visible.map((a) => <Button key={a.key} variant={a.variant} onClick={() => { run.reset(); setPending(a); }}>{a.label}</Button>)}</div>
        ) : (
          <p className="muted small">You don’t have permission to change the workspace state.</p>
        )}
      </div>
      <Modal
        open={!!pending}
        onClose={() => setPending(null)}
        title={pending?.label ?? ''}
        footer={<><Button variant="secondary" onClick={() => setPending(null)}>Cancel</Button><Button variant={pending?.variant === 'danger' ? 'danger' : 'primary'} busy={run.isPending} disabled={blockedByLicence || licenceMissing} onClick={() => pending && run.mutate(pending.key)}>{pending?.label}</Button></>}
      >
        <div className="stack">
          <p>{pending?.confirm}</p>
          {pending?.key === 'activate' && needsLicence && (sup ? (
            <>
              <p className="small">There is no licence yet. Without one the client could only read, so set its dates now.</p>
              <div className="grid-form">
                <Field label="Licence starts"><Input type="date" required value={licence.startsOn} onChange={(e) => setLicence({ ...licence, startsOn: e.target.value })} /></Field>
                <Field label="Licence expires"><Input type="date" required value={licence.expiresOn} onChange={(e) => setLicence({ ...licence, expiresOn: e.target.value })} /></Field>
              </div>
            </>
          ) : (
            <Banner tone="warn">This business has no licence yet, so the client could only read. Ask the Super Admin to set the licence, then activate.</Banner>
          ))}
          {run.error && <Banner tone="error">{errorMessage(run.error)}</Banner>}
        </div>
      </Modal>
    </Panel>
  );
}

const workspaceHelp = (s: string) =>
  ({
    pending: 'Onboarding. The client can fill in forms through their link but cannot sign in yet.',
    active: 'The client can sign in and update permitted figures.',
    suspended: 'The client can view and export, but not change anything.',
    archived: 'Closed. Data is kept.',
  })[s] ?? '';

type DeadlineChange = { at: string; byName: string | null; from: string | null; to: string; reason: string };
type OnboardingTime = {
  onboarding_days?: number | null; onboarding_started_at?: string | null; onboarding_due_at?: string | null; onboarding_submitted_at?: string | null;
  onboarding_deadline_log?: DeadlineChange[] | null; onboarding_client_note?: string | null; delivery_due_on?: string | null;
};
/** "6 days 4 hours", or null once the moment has passed. */
function remaining(until: string): string | null {
  const minutes = Math.floor((new Date(until).getTime() - Date.now()) / 60_000);
  if (minutes <= 0) return null;
  const d = Math.floor(minutes / 1440), h = Math.floor((minutes % 1440) / 60);
  return d ? `${d} ${d === 1 ? 'day' : 'days'} ${h} ${h === 1 ? 'hour' : 'hours'}` : `${h} ${h === 1 ? 'hour' : 'hours'} ${minutes % 60} min`;
}

/**
 * The client's onboarding time: the days they are given, when they started, the deadline and
 * what is left, when they submitted, and every change to the deadline. The countdown starts
 * when the client chooses Get Started in their portal, not when the link is sent.
 */
function Timeframe({ b }: { b: Business }) {
  const toast = useToast();
  const refresh = useRefresh(b.id);
  const t = b as Business & OnboardingTime;
  const delivery = t.delivery_due_on?.slice(0, 10) ?? '';
  const initial = { days: t.onboarding_days ? String(t.onboarding_days) : '', deliveryDueOn: delivery, note: t.onboarding_client_note ?? '' };
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial), [t.onboarding_days, delivery, t.onboarding_client_note]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = JSON.stringify(form) !== JSON.stringify(initial);
  const save = useMutation({
    mutationFn: () => api(`/v1/businesses/${b.id}/timeframe`, { method: 'PUT', body: { onboardingDays: form.days ? Number(form.days) : null, deliveryDueOn: form.deliveryDueOn || null, clientNote: form.note } }),
    onSuccess: () => { toast('Onboarding timeframe saved'); refresh(); },
  });
  const [extend, setExtend] = useState<{ dueOn: string; reason: string } | null>(null);
  const move = useMutation({
    mutationFn: () => api(`/v1/businesses/${b.id}/onboarding-deadline`, { method: 'POST', body: extend }),
    onSuccess: () => { toast('Deadline changed'); setExtend(null); refresh(); },
  });
  const left = t.onboarding_due_at ? remaining(t.onboarding_due_at) : null;
  const log = t.onboarding_deadline_log ?? [];
  return (
    <div className="stack">
      <dl className="kv">
        <dt>Started</dt><dd>{t.onboarding_started_at ? dateTime(t.onboarding_started_at) : 'Not started. The countdown begins when the client chooses Get Started.'}</dd>
        {t.onboarding_started_at && <><dt>Deadline</dt><dd>{t.onboarding_due_at ? dateTime(t.onboarding_due_at) : 'None. Set the number of days below.'}</dd></>}
        {t.onboarding_due_at && !t.onboarding_submitted_at && (
          <><dt>Time remaining</dt><dd>{left ?? <Status value="warning" label="Onboarding Deadline Reached" />}</dd></>
        )}
        {t.onboarding_submitted_at && <><dt>Submitted</dt><dd>{dateTime(t.onboarding_submitted_at)} <Status value="done" label="Completed" /></dd></>}
      </dl>
      <div className="grid-form">
        <Field label="Onboarding period (days)" hint={t.onboarding_due_at ? 'The deadline is already set. To move it, use Change deadline.' : 'How many days the client has, counted from when they start.'}>
          <Input type="number" min={1} max={365} value={form.days} disabled={!!t.onboarding_due_at} onChange={(e) => setForm({ ...form, days: e.target.value.replace(/\D/g, '') })} />
        </Field>
        <Field label="Delivery date given to the client" hint="Give the date that already allows for internal planning time. The client sees this date only.">
          <Input type="date" value={form.deliveryDueOn} onChange={(e) => setForm({ ...form, deliveryDueOn: e.target.value })} />
        </Field>
      </div>
      <Field label="Update shown to the client" hint="Optional. Appears in their portal under “Update from Ellen Great Consulting”.">
        <Textarea value={form.note} maxLength={2000} rows={2} onChange={(e) => setForm({ ...form, note: e.target.value })} />
      </Field>
      <div className="row">
        <Button variant="secondary" size="small" disabled={!changed} busy={save.isPending} onClick={() => save.mutate()}>Save</Button>
        {t.onboarding_started_at && !t.onboarding_submitted_at && (
          <Button variant="secondary" size="small" onClick={() => setExtend({ dueOn: '', reason: '' })}>{t.onboarding_due_at ? 'Change deadline' : 'Set deadline'}</Button>
        )}
        <span className="muted small">Section-by-section progress is on the Onboarding tab.</span>
      </div>
      {save.error && <ErrorBanner error={save.error} />}
      {log.length > 0 && (
        <div className="stack-sm">
          <h4 style={{ margin: 0, fontSize: 'var(--text-sm)' }}>Deadline changes</h4>
          <ol className="timeline">
            {[...log].reverse().map((c, i) => (
              <li key={i}>
                <strong>{c.from ? `${dateTime(c.from)} to ${dateTime(c.to)}` : `Set to ${dateTime(c.to)}`}</strong>
                <span>{c.reason}</span>
                <span className="muted small">{c.byName ?? 'Staff'}, {dateTime(c.at)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      <Modal open={!!extend} onClose={() => setExtend(null)} title="Change the onboarding deadline"
        footer={<><Button variant="ghost" onClick={() => setExtend(null)}>Cancel</Button><Button busy={move.isPending} disabled={!extend?.dueOn || (extend?.reason.trim().length ?? 0) < 3} onClick={() => move.mutate()}>Save deadline</Button></>}>
        {extend && (
          <div className="stack">
            <p className="muted">The new deadline falls on the day you choose, at the time of day the client started. The change and its reason are recorded. Any additional charges or revised delivery date follow the agreed engagement terms.</p>
            <Field label="New deadline (day)"><Input type="date" value={extend.dueOn} onChange={(e) => setExtend({ ...extend, dueOn: e.target.value })} /></Field>
            <Field label="Reason" hint="For example, approved extension after the client’s supplier delay."><Textarea value={extend.reason} maxLength={500} rows={2} onChange={(e) => setExtend({ ...extend, reason: e.target.value })} /></Field>
            {move.error && <ErrorBanner error={move.error} />}
          </div>
        )}
      </Modal>
    </div>
  );
}

function OnboardingLink({ b }: { b: Business }) {
  const toast = useToast();
  const refresh = useRefresh(b.id);
  type Sent = { url: string; expiresAt: string; emailDelivered: boolean; sentTo: string };
  const [link, setLink] = useState<Sent | null>(null);
  const send = useMutation({
    mutationFn: () => api<Sent>(`/v1/businesses/${b.id}/onboarding-link`, { method: 'POST' }),
    onSuccess: (r) => {
      setLink(r);
      toast(r.emailDelivered ? `Onboarding link emailed to ${r.sentTo}` : 'Onboarding link created');
      refresh();
    },
  });
  const open = b.workspace_status === 'pending';
  return (
    <Panel title="Onboarding link">
      <div className="stack">
        {open ? (
          <>
            <Timeframe b={b} />
            <p className="muted">Creates a private link to the onboarding forms and emails it to {b.contact_email}. Sending a new link cancels any earlier one. The link stays open to the client through onboarding and after they submit, until the workspace is activated.</p>
            <div><Button variant="secondary" busy={send.isPending} onClick={() => send.mutate()}>{link ? 'Send a new link' : 'Send onboarding link'}</Button></div>
            {link && (
              <>
                <LinkNotice emailDelivered={link.emailDelivered} sentTo={link.sentTo} url={link.url} what="onboarding link" validFor={`until ${date(link.expiresAt)}`} />
                {link.emailDelivered && (
                  // The link is shown once, in case the email goes astray.
                  <details className="small">
                    <summary>Show the link to share it directly</summary>
                    <CopyField value={link.url} label="onboarding link" />
                  </details>
                )}
              </>
            )}
            {send.error && <ErrorBanner error={send.error} />}
          </>
        ) : (
          <p className="muted">Onboarding is closed because the workspace has been activated.</p>
        )}
      </div>
    </Panel>
  );
}

function Licence({ b, editable }: { b: Business; editable: boolean }) {
  const toast = useToast();
  const refresh = useRefresh(b.id);
  const l = b.licence;
  const [form, setForm] = useState({ startsOn: l?.starts_on ?? '', expiresOn: l?.expires_on ?? '', status: l?.status ?? 'active', note: '' });
  useEffect(() => setForm({ startsOn: l?.starts_on ?? '', expiresOn: l?.expires_on ?? '', status: l?.status ?? 'active', note: '' }), [l?.starts_on, l?.expires_on, l?.status]);
  const save = useMutation({
    mutationFn: () => api(`/v1/businesses/${b.id}/licence`, { method: 'PUT', body: { ...form, note: form.note || undefined } }),
    onSuccess: () => {
      toast('Licence saved');
      refresh();
    },
  });
  // The API reports an active licence past its end date as expired.
  const expired = b.licence_status === 'expired';
  const renew = () => {
    const today = new Date().toISOString().slice(0, 10);
    const from = l && l.expires_on > today ? l.expires_on : today;
    const [y, m, d] = from.split('-');
    setForm({ startsOn: l?.starts_on && l.expires_on > today ? l.starts_on : today, expiresOn: `${Number(y) + 1}-${m}-${d === '29' && m === '02' ? '28' : d}`, status: 'active', note: 'Renewed for 12 months' });
  };

  return (
    <Panel title="Licence">
      <div className="stack">
        {l ? (
          <dl className="kv">
            <dt>Status</dt><dd><Status value={expired ? 'expired' : l.status} /></dd>
            <dt>Valid</dt><dd>{date(l.starts_on)} to {date(l.expires_on)}</dd>
          </dl>
        ) : (
          <p className="muted">No licence yet. The client can view their workspace but can’t make changes until a licence is active.</p>
        )}
        {editable && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <div className="grid-form">
              <Field label="Starts"><Input type="date" required value={form.startsOn} onChange={(e) => setForm({ ...form, startsOn: e.target.value })} /></Field>
              <Field label="Expires"><Input type="date" required value={form.expiresOn} onChange={(e) => setForm({ ...form, expiresOn: e.target.value })} /></Field>
              <Field label="Status">
                <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                  <option value="active">Active</option><option value="suspended">Suspended</option><option value="expired">Expired</option>
                </Select>
              </Field>
            </div>
            <Field label="Note for the history"><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="e.g. Renewed for 12 months" /></Field>
            <div className="row"><Button type="submit" variant="secondary" busy={save.isPending}>{l ? 'Update licence' : 'Create licence'}</Button>{l && <Button variant="ghost" onClick={renew}>Renew for 12 months</Button>}</div>
            {save.error && <ErrorBanner error={save.error} />}
          </form>
        )}
        {l && l.history.length > 0 && (
          <details>
            <summary className="small">History ({l.history.length})</summary>
            <ul className="small" style={{ paddingLeft: 18 }}>
              {[...l.history].reverse().map((h, i) => (
                <li key={i}>{dateTime(h.at)}: {humanize(h.status)}, {date(h.startsOn)} to {date(h.expiresOn)}{h.note ? `. ${h.note}` : ''}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Panel>
  );
}

function ExportData({ b }: { b: Business }) {
  const [jobId, setJobId] = useState<string | null>(null);
  const [format, setFormat] = useState<'json' | 'csv'>('json');
  const start = useMutation({ mutationFn: () => api<{ id: string }>(`/v1/businesses/${b.id}/export`, { body: { format } }), onSuccess: (j) => setJobId(j.id) });
  const job = useQuery({
    queryKey: ['export', jobId],
    enabled: !!jobId,
    queryFn: () => api<{ status: string; url: string | null; error: string | null; files: { table: string; rows: number; url: string }[] | null }>(`/v1/exports/${jobId}`),
    refetchInterval: (q) => (q.state.data?.status === 'done' || q.state.data?.status === 'failed' ? false : 1500),
  });
  return (
    <Panel title="Export business data">
      <div className="row-between">
        <p className="muted">A complete copy of this business’s records, including internal notes, every approved version and the activity log.</p>
        <div className="row">
        <Select aria-label="File type" value={format} onChange={(e) => setFormat(e.target.value as 'json' | 'csv')}>
          <option value="json">One data file (JSON)</option>
          <option value="csv">Spreadsheet files (CSV)</option>
        </Select>
        <Button variant="secondary" busy={start.isPending || (!!jobId && !job.error && !job.data?.url && job.data?.status !== 'failed')} onClick={() => start.mutate()}>Prepare export</Button>
        </div>
      </div>
      {job.data?.status === 'done' && job.data.files?.length ? (
        <Banner tone="ok">
          Ready. The links work for 10 minutes:
          <ul className="small">{job.data.files.map((f) => <li key={f.table}><a href={f.url}>{f.table}.csv</a> ({f.rows} rows)</li>)}</ul>
        </Banner>
      ) : null}
      {job.data?.status === 'done' && job.data.url && !job.data.files?.length && <Banner tone="ok">Ready. <a href={job.data.url}>Download the export</a>. The link works for 10 minutes.</Banner>}
      {job.data?.status === 'failed' && <Banner tone="error">The export failed: {job.data.error}. Try again.</Banner>}
      {job.error && <Banner tone="error">The export status could not be checked: {errorMessage(job.error)} Prepare it again.</Banner>}
      {start.error && <ErrorBanner error={start.error} />}
    </Panel>
  );
}

function DeleteBusiness({ b }: { b: Business }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const del = useMutation({
    mutationFn: () => api(`/v1/businesses/${b.id}`, { method: 'DELETE', body: { confirmBusinessName: typed } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: businessesKey });
      toast(`${b.business_name} permanently deleted`);
      navigate('/staff', { replace: true });
    },
  });
  return (
    <Panel title="Permanently delete">
      <div className="row-between">
        <p className="muted">Removes this business and all its data for good. The activity log keeps a record that it happened. This cannot be undone.</p>
        <Button variant="danger" onClick={() => setOpen(true)}>Delete permanently</Button>
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title={`Delete ${b.business_name}?`}
        footer={<><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button variant="danger" disabled={typed !== b.business_name} busy={del.isPending} onClick={() => del.mutate()}>Delete permanently</Button></>}>
        <div className="stack">
          <p>Export the data first if anyone may need it. Type <strong>{b.business_name}</strong> to confirm.</p>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Business name" />
          {del.error && <ErrorBanner error={del.error} />}
        </div>
      </Modal>
    </Panel>
  );
}
