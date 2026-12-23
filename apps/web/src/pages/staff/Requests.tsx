import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { dateTime, humanize, minorMoney } from '../../lib/format';
import { can, useMe, type StaffMe } from '../../lib/scope';
import { useDocumentTitle } from '../../lib/title';
import { CopyField, LinkNotice } from '../../components/LinkNotice';
import { Banner, Button, Empty, ErrorBanner, Field, Input, Loading, Modal, PageBand, Panel, Select, Status, Textarea, useToast } from '../../components/ui';

/** The Businesses list (StaffLayout's key, repeated here because that file imports this one). */
const businessesKey = ['businesses'];

/** Development task B: food costing requests sent straight from the website. */
export const REQUEST_STATUS: Record<string, string> = {
  new: 'New request',
  under_review: 'Under review',
  awaiting_client_response: 'Awaiting client response',
  approved: 'Approved',
  awaiting_payment: 'Awaiting payment',
  payment_confirmed: 'Payment confirmed',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
};
const PAYMENT_STATUS: Record<string, string> = { initialised: 'Started, not paid', success: 'Paid and verified', failed: 'Failed', abandoned: 'Not completed', flagged: 'Needs attention' };
const SOURCE: Record<string, string> = { food_costing_service: 'Food Costing service page', food_costing_audit: '15-Minute Audit, then the service page' };

type Row = {
  id: string; reference: string; status: string; source: string; contact_name: string; contact_email: string; business_name: string;
  business_type: string | null; product_count: string | null; fee_amount: number | null; fee_currency: string | null;
  attention: string | null; business_id: string | null; received_at: string;
};
type Unmatched = { id: string; event: string; reference: string | null; outcome: string; detail: string | null; deliveries: number; received_at: string; amount: number | null; currency: string | null; email: string | null };
type List = { items: Row[]; total: number; counts: Record<string, number>; attention: number; unmatched: Unmatched[] };

export const requestsKey = ['requests'];

/** How many requests nobody has looked at yet, for the navigation. Checked once a minute. */
export const useNewRequests = (enabled: boolean) =>
  useQuery({ queryKey: [...requestsKey, 'new-count'], enabled, refetchInterval: 60_000, queryFn: () => api<List>('/v1/requests?limit=1').then((r) => (r.counts.new ?? 0) + r.attention + r.unmatched.length) });

export function Requests() {
  const me = useMe<StaffMe>();
  const navigate = useNavigate();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  const list = useQuery({
    queryKey: [...requestsKey, 'list', status, query],
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
    queryFn: () => api<List>(`/v1/requests?limit=200${status ? `&status=${status}` : ''}${query ? `&search=${encodeURIComponent(query)}` : ''}`),
  });
  const mayManage = !!me.data && can.has(me.data, 'requests.manage');
  const c = list.data?.counts ?? {};

  return (
    <div className="stack">
      <PageBand
        title="Requests"
        sub="Food costing requests sent from the website. A business is created only after a request is approved and its payment is verified."
        evenFigures
        figures={list.data ? [
          { label: 'New', value: c.new ?? 0 },
          { label: 'In review', value: (c.under_review ?? 0) + (c.awaiting_client_response ?? 0) },
          { label: 'Awaiting payment', value: (c.approved ?? 0) + (c.awaiting_payment ?? 0) },
          { label: 'Payment confirmed', value: c.payment_confirmed ?? 0 },
        ] : undefined}
      />

      {!!list.data?.attention && status !== 'attention' && (
        <Banner tone="warn">
          {list.data.attention === 1 ? 'One request needs' : `${list.data.attention} requests need`} attention: a payment did not match, or a business account could not be created.{' '}
          <button className="link" onClick={() => setStatus('attention')}>Show {list.data.attention === 1 ? 'it' : 'them'}</button>
        </Banner>
      )}

      <Panel
        title={
          <div className="row" style={{ flex: 1, flexWrap: 'wrap' }}>
            <Input type="search" placeholder="Search by reference, business, name or email" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 340 }} aria-label="Search requests" />
            <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" style={{ maxWidth: 240 }}>
              <option value="">Every status</option>
              {Object.entries(REQUEST_STATUS).map(([k, label]) => <option key={k} value={k}>{label}{c[k] ? ` (${c[k]})` : ''}</option>)}
              <option value="attention">Needs attention{list.data?.attention ? ` (${list.data.attention})` : ''}</option>
            </Select>
          </div>
        }
        actions={list.data && <span className="muted small">{list.data.total} {list.data.total === 1 ? 'request' : 'requests'}</span>}
        flush
      >
        {list.error ? (
          <div className="panel-body"><ErrorBanner error={list.error} /></div>
        ) : !list.data ? (
          <div className="panel-body"><Loading /></div>
        ) : list.data.items.length === 0 ? (
          <Empty title={search || status ? 'No requests match' : 'No requests yet'}>
            {!search && !status && 'When someone asks for the Food Costing service on the website, the request appears here.'}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table cards">
              <thead><tr><th>Reference</th><th>Business</th><th>Contact</th><th>Status</th><th>Fee</th><th>Received</th></tr></thead>
              <tbody>
                {list.data.items.map((r) => (
                  <tr key={r.id} className="clickable" onClick={() => navigate(`/staff/requests/${r.id}`)}>
                    <td style={{ whiteSpace: 'nowrap' }}><a href={`/staff/requests/${r.id}`} onClick={(e) => e.preventDefault()} style={{ fontWeight: 600, color: 'inherit', textDecoration: 'none' }}>{r.reference}</a></td>
                    <td data-label="Business">{r.business_name}{r.business_type && <div className="small muted">{r.business_type}</div>}</td>
                    <td data-label="Contact">{r.contact_name}<div className="small muted">{r.contact_email}</div></td>
                    <td data-label="Status">
                      <Status value={r.status} label={REQUEST_STATUS[r.status]} />
                      {r.attention && <> <Status value="warning" label="Needs attention" /></>}
                    </td>
                    <td data-label="Fee" style={{ whiteSpace: 'nowrap' }}>{r.fee_amount ? minorMoney(r.fee_amount, r.fee_currency) : <span className="muted">Not set</span>}</td>
                    <td data-label="Received" className="muted">{dateTime(r.received_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {!!list.data?.unmatched.length && <UnmatchedPayments items={list.data.unmatched} mayManage={mayManage} />}
    </div>
  );
}

/** Money Paystack reported under one of our references that no request here accounts for. */
function UnmatchedPayments({ items, mayManage }: { items: Unmatched[]; mayManage: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<Unmatched | null>(null);
  const [note, setNote] = useState('');
  const resolve = useMutation({
    mutationFn: () => api(`/v1/payment-events/${open!.id}/resolve`, { body: { note: note.trim() } }),
    onSuccess: () => {
      toast('Marked as dealt with');
      setOpen(null);
      setNote('');
      qc.invalidateQueries({ queryKey: requestsKey });
    },
  });
  return (
    <Panel title="Payments that match no request" flush>
      <div className="panel-body"><p className="muted" style={{ margin: 0 }}>Paystack announced these payments, but no request here has a payment with that reference. Look the reference up in the Paystack dashboard, then record what was done.</p></div>
      <div className="table-wrap">
        <table className="table cards">
          <thead><tr><th>Paystack reference</th><th>Amount</th><th>Payer</th><th>What happened</th><th>Received</th><th /></tr></thead>
          <tbody>
            {items.map((e) => (
              <tr key={e.id}>
                <td style={{ fontWeight: 600 }}>{e.reference ?? '—'}</td>
                <td data-label="Amount">{e.amount ? minorMoney(e.amount, e.currency) : '—'}</td>
                <td data-label="Payer">{e.email ?? '—'}</td>
                <td data-label="What happened">{e.detail ?? humanize(e.outcome)}{e.deliveries > 1 && <div className="small muted">Announced {e.deliveries} times</div>}</td>
                <td data-label="Received" className="muted">{dateTime(e.received_at)}</td>
                <td>{mayManage && <Button variant="secondary" size="small" onClick={() => setOpen(e)}>Mark as dealt with</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Modal open={!!open} onClose={() => setOpen(null)} title={`Payment ${open?.reference ?? ''}`}
        footer={<><Button variant="secondary" onClick={() => setOpen(null)}>Cancel</Button><Button busy={resolve.isPending} disabled={note.trim().length < 3} onClick={() => resolve.mutate()}>Mark as dealt with</Button></>}>
        <Field label="What was done" hint="For example: refunded in Paystack, or matched to a request by hand. Kept in the activity log.">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {resolve.error && <Banner tone="error">{errorMessage(resolve.error)}</Banner>}
      </Modal>
    </Panel>
  );
}

// ── One request ───────────────────────────────────────────────────────────────

type Payment = {
  id: string; reference: string; amount: number; currency: string; status: string; paid_amount: number | null; paid_currency: string | null;
  channel: string | null; paid_at: string | null; provider_status: string | null; flag_reason: string | null; last_checked_at: string | null; created_at: string;
};
type Detail = Row & {
  contact_phone: string | null; additional_info: string | null; audit: any; has_pay_link: boolean; status_note: string | null; internal_notes: string | null;
  history: { at: string; by: string | null; byName: string | null; from: string | null; to: string; note: string | null }[];
  provisioning_error: string | null; provisioning_attempts: number; row_version: number;
  created_business_name: string | null; business_code: string | null; review_status: string | null;
  payments: Payment[];
  related: { id: string; reference: string; status: string; business_name: string; received_at: string }[];
  defaults: { default_fee_amount: number | null; default_fee_currency: string };
  paymentsConfigured: boolean; currencies: string[];
};
type LinkResult = { url: string; emailDelivered: boolean; sentTo: string };
type Dialog = null | 'approve' | 'declined' | 'withdrawn' | 'awaiting_client_response' | 'edit';

const requestKey = (id: string) => [...requestsKey, 'one', id];

export function RequestDetail() {
  const { requestId } = useParams();
  const id = requestId!;
  const me = useMe<StaffMe>();
  const qc = useQueryClient();
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [link, setLink] = useState<LinkResult | null>(null);
  const req = useQuery({ queryKey: requestKey(id), queryFn: () => api<Detail>(`/v1/requests/${id}`) });
  useDocumentTitle(req.data?.reference);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: requestsKey });
    qc.invalidateQueries({ queryKey: businessesKey });
  };
  const fail = (e: unknown) => toast(errorMessage(e), 'error');

  const move = useMutation({
    mutationFn: (v: { to: string; note?: string }) => api(`/v1/requests/${id}/status`, { body: { rowVersion: req.data!.row_version, to: v.to, note: v.note || undefined } }),
    onSuccess: (_d, v) => { toast(`Moved to ${REQUEST_STATUS[v.to]?.toLowerCase()}`); setDialog(null); setLink(null); refresh(); },
    onError: fail,
  });
  const sendLink = useMutation({
    mutationFn: () => api<LinkResult>(`/v1/requests/${id}/payment-link`, { method: 'POST' }),
    onSuccess: (d) => { setLink(d); refresh(); },
    onError: fail,
  });
  const check = useMutation({
    mutationFn: () => api<{ checked: number; results: { outcome: string }[] }>(`/v1/requests/${id}/check-payment`, { method: 'POST' }),
    onSuccess: (d) => {
      const paid = d.results.some((x) => x.outcome === 'confirmed' || x.outcome === 'already_confirmed');
      const down = d.results.some((x) => x.outcome === 'unavailable');
      toast(paid ? 'Payment verified with Paystack' : down ? 'Paystack could not be reached. Try again shortly.' : d.checked ? 'Paystack has no completed payment for this request yet' : 'The client has not started a payment yet', paid ? undefined : 'error');
      refresh();
    },
    onError: fail,
  });
  const provision = useMutation({
    mutationFn: () => api(`/v1/requests/${id}/provision`, { method: 'POST' }),
    onSuccess: () => { toast('Business account created'); refresh(); },
    onError: (e) => { fail(e); refresh(); },
  });

  if (req.error) return <ErrorBanner error={req.error} />;
  if (!req.data || !me.data) return <Loading />;
  const r = req.data;
  const manage = can.has(me.data, 'requests.manage');
  const busy = move.isPending || sendLink.isPending;
  const open = ['new', 'under_review', 'awaiting_client_response', 'approved', 'awaiting_payment'].includes(r.status);
  const approvable = ['new', 'under_review', 'awaiting_client_response'].includes(r.status);

  const actions = manage && (
    <>
      {r.status === 'new' && <Button variant="secondary" disabled={busy} onClick={() => move.mutate({ to: 'under_review' })}>Start review</Button>}
      {r.status === 'under_review' && <Button variant="secondary" disabled={busy} onClick={() => setDialog('awaiting_client_response')}>Waiting on the client</Button>}
      {(r.status === 'awaiting_client_response' || r.status === 'declined' || r.status === 'withdrawn') && (
        <Button variant="secondary" disabled={busy} onClick={() => move.mutate({ to: 'under_review' })}>{r.status === 'awaiting_client_response' ? 'Back to review' : 'Reopen'}</Button>
      )}
      {approvable && <Button disabled={busy} onClick={() => setDialog('approve')}>Approve</Button>}
      {r.status === 'approved' && <Button variant="secondary" disabled={busy} onClick={() => setDialog('approve')}>Change fee</Button>}
      {r.status === 'approved' && <Button busy={sendLink.isPending} onClick={() => sendLink.mutate()}>Send payment link</Button>}
      {r.status === 'awaiting_payment' && <Button variant="secondary" disabled={busy} onClick={() => move.mutate({ to: 'under_review', note: 'Payment link withdrawn' })}>Back to review</Button>}
      {r.status === 'awaiting_payment' && <Button variant="secondary" busy={sendLink.isPending} onClick={() => sendLink.mutate()}>Send a new link</Button>}
      {r.status === 'awaiting_payment' && <Button busy={check.isPending} onClick={() => check.mutate()}>Check with Paystack</Button>}
      {open && <Button variant="danger" disabled={busy} onClick={() => setDialog('declined')}>Decline</Button>}
    </>
  );

  return (
    <div className="stack">
      <PageBand
        title={r.reference}
        sub={`${r.business_name} · ${r.contact_name}`}
        back={{ to: '/staff/requests', label: 'Requests' }}
        badges={<Status value={r.status} label={REQUEST_STATUS[r.status]} />}
        actions={actions}
      />

      {r.attention && (
        <Banner tone="warn">
          <div className="stack">
            <span><strong>Needs attention.</strong> {r.attention}</span>
            {manage && r.status === 'payment_confirmed' && !r.business_id && (
              <span>The payment is safe and the client will not be asked to pay again. Correct the cause, then <button className="link" disabled={provision.isPending} onClick={() => provision.mutate()}>create the business now</button>. It is also retried automatically.</span>
            )}
          </div>
        </Banner>
      )}
      {r.status === 'approved' && !r.paymentsConfigured && (
        <Banner tone="warn">Paystack is not connected to this system yet, so a payment link cannot be issued. The Super Admin sets PAYSTACK_SECRET_KEY on the server.</Banner>
      )}
      {link && (r.status === 'awaiting_payment' || r.status === 'approved') && (
        <>
          <LinkNotice emailDelivered={link.emailDelivered} sentTo={link.sentTo} url={link.url} what="payment link" />
          {link.emailDelivered && <Panel title="Payment link"><p className="muted">Also here, in case the client asks for it another way. It stops working when a new link is sent or the request leaves the payment stage.</p><CopyField value={link.url} label="payment link" /></Panel>}
        </>
      )}
      {r.status === 'awaiting_payment' && !link && (
        <Banner tone="info">The client has a payment link{r.fee_amount ? ` for ${minorMoney(r.fee_amount, r.fee_currency)}` : ''}. The request moves to Payment Confirmed by itself once Paystack confirms the money; nobody can set that by hand.</Banner>
      )}
      {r.business_id && (
        <Banner tone="ok">
          Payment verified and the business account created: <Link to={`/staff/businesses/${r.business_id}`}>{r.created_business_name}</Link>
          {r.business_code ? ` (${r.business_code})` : ''}. {r.review_status === 'pending_review' ? 'It is waiting for review.' : 'It has been reviewed.'}
        </Banner>
      )}

      <div className="grid-2">
        <Panel title="What the client sent" actions={manage && !r.business_id && <Button variant="secondary" size="small" onClick={() => setDialog('edit')}>Correct details</Button>}>
          <dl className="kv">
            <dt>Business</dt><dd>{r.business_name}</dd>
            <dt>Type of business</dt><dd>{r.business_type ?? '—'}</dd>
            <dt>Products / menu items</dt><dd>{r.product_count ?? '—'}</dd>
            <dt>Name</dt><dd>{r.contact_name}</dd>
            <dt>Email</dt><dd><a href={`mailto:${r.contact_email}`}>{r.contact_email}</a></dd>
            <dt>Phone</dt><dd>{r.contact_phone ?? '—'}</dd>
            <dt>Service</dt><dd>Food Costing, Pricing &amp; Profitability</dd>
            <dt>Came from</dt><dd>{SOURCE[r.source] ?? humanize(r.source)}</dd>
            <dt>Received</dt><dd>{dateTime(r.received_at)}</dd>
          </dl>
          {r.additional_info && (
            <div style={{ marginTop: 16 }}>
              <div className="small muted">Additional information</div>
              <p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{r.additional_info}</p>
            </div>
          )}
          {r.audit && <AuditResult audit={r.audit} />}
        </Panel>

        <div className="stack">
          <Panel title="Fee and progress">
            <dl className="kv">
              <dt>Fee</dt><dd>{r.fee_amount ? minorMoney(r.fee_amount, r.fee_currency) : 'Set when the request is approved'}</dd>
              <dt>Status</dt><dd>{REQUEST_STATUS[r.status]}{r.status_note ? `: ${r.status_note}` : ''}</dd>
            </dl>
            <ol className="timeline">
              {[...r.history].reverse().map((h, i) => (
                <li key={i}>
                  <strong>{REQUEST_STATUS[h.to] ?? humanize(h.to)}</strong>
                  <span className="small muted">{dateTime(h.at)} · {h.byName ?? 'Automatic'}{h.note ? ` · ${h.note}` : ''}</span>
                </li>
              ))}
            </ol>
          </Panel>
          <Notes r={r} editable={manage} onSaved={refresh} />
        </div>
      </div>

      <Panel title="Payments" flush>
        {r.payments.length === 0 ? (
          <Empty title="No payment has been started">Once the client opens the payment link and starts paying, each attempt is listed here.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table cards">
              <thead><tr><th>Payment reference</th><th>Asked</th><th>Paid</th><th>Status</th><th>Started</th><th>Paid at</th></tr></thead>
              <tbody>
                {r.payments.map((p) => (
                  <tr key={p.id}>
                    <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{p.reference}</td>
                    <td data-label="Asked">{minorMoney(p.amount, p.currency)}</td>
                    <td data-label="Paid">{p.paid_amount ? `${minorMoney(p.paid_amount, p.paid_currency)}${p.channel ? ` · ${p.channel}` : ''}` : '—'}</td>
                    <td data-label="Status">
                      <Status value={p.status} label={PAYMENT_STATUS[p.status]} />
                      {p.flag_reason && <div className="small muted">{p.flag_reason}</div>}
                    </td>
                    <td data-label="Started" className="muted">{dateTime(p.created_at)}</td>
                    <td data-label="Paid at" className="muted">{p.paid_at ? dateTime(p.paid_at) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {r.related.length > 0 && (
        <Panel title="Other requests from this email" flush>
          <div className="list-rows">
            {r.related.map((o) => (
              <Link key={o.id} to={`/staff/requests/${o.id}`} className="list-row">
                <span className="list-main"><strong>{o.reference} · {o.business_name}</strong><span>{dateTime(o.received_at)}</span></span>
                <Status value={o.status} label={REQUEST_STATUS[o.status]} />
              </Link>
            ))}
          </div>
        </Panel>
      )}

      {manage && open && (
        <p className="small muted">
          The client has asked to stop? <button className="link" onClick={() => setDialog('withdrawn')}>Mark the request as withdrawn</button>.
        </p>
      )}

      <ApproveDialog open={dialog === 'approve'} r={r} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setLink(null); refresh(); }} />
      <NoteDialog
        kind={dialog === 'declined' || dialog === 'withdrawn' || dialog === 'awaiting_client_response' ? dialog : null}
        busy={move.isPending}
        onClose={() => setDialog(null)}
        onSubmit={(note) => move.mutate({ to: dialog as string, note })}
      />
      <EditDialog open={dialog === 'edit'} r={r} onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />
    </div>
  );
}

function AuditResult({ audit }: { audit: any }) {
  const sections: { label: string; score: number; title?: string }[] = Array.isArray(audit?.sections) ? audit.sections : [];
  return (
    <div style={{ marginTop: 16 }}>
      <div className="small muted">15-Minute Audit result</div>
      <p style={{ margin: '4px 0 8px' }}><strong>{audit.total}/{audit.max}</strong>{audit.position ? ` · ${audit.position}` : ''}</p>
      {sections.length > 0 && (
        <dl className="kv">
          {sections.map((s) => (<div key={s.label} style={{ display: 'contents' }}><dt>{s.label}</dt><dd>{s.score}/25{s.title ? ` · ${s.title}` : ''}</dd></div>))}
        </dl>
      )}
    </div>
  );
}

function Notes({ r, editable, onSaved }: { r: Detail; editable: boolean; onSaved: () => void }) {
  const toast = useToast();
  const [notes, setNotes] = useState(r.internal_notes ?? '');
  useEffect(() => setNotes(r.internal_notes ?? ''), [r.internal_notes]);
  const dirty = notes !== (r.internal_notes ?? '');
  const save = useMutation({
    mutationFn: () => api(`/v1/requests/${r.id}`, { method: 'PATCH', body: { rowVersion: r.row_version, internalNotes: notes.trim() || null } }),
    onSuccess: () => { toast('Notes saved'); onSaved(); },
  });
  return (
    <Panel title="Internal notes" actions={editable && dirty && <Button size="small" busy={save.isPending} onClick={() => save.mutate()}>Save notes</Button>}>
      <Field label="Notes" hint="Staff only. Carried into the business’s internal notes when the business is created.">
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} disabled={!editable} />
      </Field>
      {save.error && <ErrorBanner error={save.error} />}
    </Panel>
  );
}

function ApproveDialog({ open, r, onClose, onDone }: { open: boolean; r: Detail; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const start = () => ({
    amount: r.fee_amount ? String(r.fee_amount / 100) : r.defaults.default_fee_amount ? String(r.defaults.default_fee_amount / 100) : '',
    currency: r.fee_currency ?? r.defaults.default_fee_currency,
    note: '',
  });
  const [form, setForm] = useState(start);
  useEffect(() => { if (open) setForm(start()); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const approve = useMutation({
    mutationFn: () => api(`/v1/requests/${r.id}/approve`, { body: { rowVersion: r.row_version, feeAmount: form.amount.replace(/,/g, '').trim(), feeCurrency: form.currency, note: form.note.trim() || undefined } }),
    onSuccess: () => { toast(`${r.reference} approved`); onDone(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); approve.mutate(); };
  return (
    <Modal open={open} onClose={onClose} title={r.status === 'approved' ? `Change the fee for ${r.reference}` : `Approve ${r.reference}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="approve-request" busy={approve.isPending}>{r.status === 'approved' ? 'Save fee' : 'Approve'}</Button></>}>
      <form id="approve-request" className="stack" onSubmit={submit}>
        <p className="muted" style={{ margin: 0 }}>Approving sets what the client pays for the service. It does not create a business: that happens by itself once the payment is verified. Next, send the client the payment link.</p>
        <div className="grid-form">
          <Field label="Fee" hint="What the client pays for the service" error={approve.error ? (approve.error as any).fields?.feeAmount : undefined}>
            <Input required inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="250000" />
          </Field>
          <Field label="Payment currency" hint="Not the costing currency: that is set on the business">
            <Select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
              {r.currencies.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Note" hint="Optional. Kept in the request’s history."><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
        {approve.error && <Banner tone="error">{errorMessage(approve.error)}</Banner>}
      </form>
    </Modal>
  );
}

const NOTE_DIALOGS = {
  declined: { title: 'Decline this request', label: 'Reason', hint: 'Required. Kept in the request’s history; it is not sent to the client.', button: 'Decline request', required: true },
  withdrawn: { title: 'Mark as withdrawn', label: 'What the client said', hint: 'Optional.', button: 'Mark as withdrawn', required: false },
  awaiting_client_response: { title: 'Waiting on the client', label: 'What was asked', hint: 'Optional. A reminder of what you are waiting for.', button: 'Set as awaiting client response', required: false },
} as const;

function NoteDialog({ kind, busy, onClose, onSubmit }: { kind: keyof typeof NOTE_DIALOGS | null; busy: boolean; onClose: () => void; onSubmit: (note: string) => void }) {
  const [note, setNote] = useState('');
  useEffect(() => setNote(''), [kind]);
  const d = kind ? NOTE_DIALOGS[kind] : NOTE_DIALOGS.withdrawn;
  return (
    <Modal open={!!kind} onClose={onClose} title={d.title}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={kind === 'declined' ? 'danger' : 'primary'} busy={busy} disabled={d.required && !note.trim()} onClick={() => onSubmit(note.trim())}>{d.button}</Button></>}>
      {kind !== 'awaiting_client_response' && <p className="muted" style={{ marginTop: 0 }}>The client’s payment link, if one was sent, stops working. The request and its record are kept, and it can be reopened.</p>}
      <Field label={d.label} hint={d.hint}><Textarea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  );
}

function EditDialog({ open, r, onClose, onDone }: { open: boolean; r: Detail; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const start = () => ({ businessName: r.business_name, contactName: r.contact_name, contactEmail: r.contact_email, contactPhone: r.contact_phone ?? '' });
  const [form, setForm] = useState(start);
  useEffect(() => { if (open) setForm(start()); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: keyof ReturnType<typeof start>) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const save = useMutation({
    mutationFn: () => api(`/v1/requests/${r.id}`, { method: 'PATCH', body: { rowVersion: r.row_version, businessName: form.businessName.trim(), contactName: form.contactName.trim(), contactEmail: form.contactEmail.trim(), contactPhone: form.contactPhone.trim() || null } }),
    onSuccess: () => { toast('Details corrected'); onDone(); },
  });
  return (
    <Modal open={open} onClose={onClose} title="Correct the request’s details"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="edit-request" busy={save.isPending}>Save</Button></>}>
      <form id="edit-request" className="stack" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <p className="muted" style={{ margin: 0 }}>These details become the business account once the payment is verified. What the client originally submitted is kept unchanged on record.</p>
        <div className="grid-form">
          <Field label="Business name"><Input required value={form.businessName} onChange={set('businessName')} /></Field>
          <Field label="Contact name"><Input required value={form.contactName} onChange={set('contactName')} /></Field>
          <Field label="Email" hint="Payment link and, later, the client’s sign-in"><Input type="email" required value={form.contactEmail} onChange={set('contactEmail')} /></Field>
          <Field label="Phone"><Input value={form.contactPhone} onChange={set('contactPhone')} /></Field>
        </div>
        {save.error && <Banner tone="error">{errorMessage(save.error)}</Banner>}
      </form>
    </Modal>
  );
}
