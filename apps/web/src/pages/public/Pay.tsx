import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { api, ApiError, errorMessage } from '../../lib/api';
import { minorMoney } from '../../lib/format';
import { supportText, useAppConfig } from '../../lib/config';
import { Banner, Button, Loading } from '../../components/ui';
import { AuthFrame } from './Login';

type Page = {
  reference: string;
  businessName: string;
  contactName: string;
  amount: number | null;
  currency: string | null;
  state: 'due' | 'paid' | 'closed';
  /** What the server found when it asked Paystack about the checkout the client just came back from. */
  lastAttempt: string | null;
  paymentsAvailable: boolean;
};

/** How long the page keeps asking after the client returns from Paystack, while the bank is still confirming. */
const WAIT_TRIES = 12;
const WAIT_MS = 5000;

/**
 * Development task B: where a client pays for an approved food costing request (/pay/<token>).
 * The page never decides that a payment succeeded. It asks the server, which asks Paystack.
 */
export function Pay() {
  const { token } = useParams();
  const config = useAppConfig();
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  // The reference Paystack put in the address on the way back, kept after the address is tidied.
  const returned = useRef<string | null>(null);

  useEffect(() => {
    const url = new URL(window.location.href);
    returned.current = url.searchParams.get('reference') ?? url.searchParams.get('trxref');
    if (returned.current) window.history.replaceState(null, '', url.pathname);
    let stop = false;
    let tries = 0;
    const load = async () => {
      try {
        const p = await api<Page>(`/v1/pay/${token}${returned.current ? `?reference=${encodeURIComponent(returned.current)}` : ''}`, { auth: false });
        if (stop) return;
        setPage(p);
        // Back from Paystack and not confirmed yet: card and transfer payments can take a moment.
        const again = !!returned.current && p.state === 'due' && tries++ < WAIT_TRIES;
        setWaiting(again);
        if (again) setTimeout(load, WAIT_MS);
      } catch (e) {
        if (!stop) setError(e);
      }
    };
    void load();
    return () => { stop = true; };
  }, [token]);

  const pay = async () => {
    setStarting(true);
    setStartError(null);
    try {
      const { authorizationUrl } = await api<{ authorizationUrl: string }>(`/v1/pay/${token}/start`, { method: 'POST', auth: false });
      window.location.assign(authorizationUrl);
    } catch (e) {
      setStarting(false);
      if (e instanceof ApiError && e.code === 'ALREADY_PAID') window.location.reload();
      else setStartError(errorMessage(e));
    }
  };

  const help = supportText(config.data);

  if (error) {
    return (
      <AuthFrame>
        <h2>This link can’t be used</h2>
        <p className="muted">{error instanceof ApiError && error.status === 404 ? 'This payment link is not valid any more. A newer link may have been sent to you; if not, ask us for one.' : errorMessage(error)}</p>
        <p className="muted small">For help, contact {help}.</p>
      </AuthFrame>
    );
  }
  if (!page) return <AuthFrame><Loading /></AuthFrame>;

  const amount = page.amount ? minorMoney(page.amount, page.currency) : null;

  if (page.state === 'paid') {
    return (
      <AuthFrame>
        <h2>Payment received</h2>
        <Banner tone="ok">Thank you. Your payment{amount ? ` of ${amount}` : ''} for {page.businessName} has been confirmed.</Banner>
        <dl className="kv">
          <dt>Reference</dt><dd>{page.reference}</dd>
          <dt>Service</dt><dd>Food Costing, Pricing &amp; Profitability</dd>
        </dl>
        <p className="muted">Our team will contact you with the next step. You can close this page.</p>
      </AuthFrame>
    );
  }
  if (page.state === 'closed' || !amount) {
    return (
      <AuthFrame>
        <h2>Nothing to pay at the moment</h2>
        <p className="muted">Request {page.reference} is not open for payment. For help, contact {help}.</p>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <h2>Pay for your request</h2>
      <p className="muted">{page.contactName ? `${page.contactName.split(' ')[0]}, your` : 'Your'} request has been approved. Pay securely with Paystack to continue.</p>
      <dl className="kv">
        <dt>Business</dt><dd>{page.businessName}</dd>
        <dt>Service</dt><dd>Food Costing, Pricing &amp; Profitability</dd>
        <dt>Reference</dt><dd>{page.reference}</dd>
        <dt>Amount due</dt><dd><strong>{amount}</strong></dd>
      </dl>
      {waiting ? (
        <Banner tone="info">Checking your payment with Paystack. This can take a moment; please keep this page open.</Banner>
      ) : returned.current && page.lastAttempt === 'flagged' ? (
        <Banner tone="warn">We received a payment but could not match it to the amount due. Please do not pay again: our team has been told and will contact you. Quote {page.reference}.</Banner>
      ) : returned.current ? (
        <Banner tone="warn">We have not received a completed payment yet. If money has left your account, do not pay again: it will be confirmed shortly, and you can reload this page. Otherwise, try again below.</Banner>
      ) : null}
      {!page.paymentsAvailable && <Banner tone="warn">Online payment is not available at the moment. Please contact {help}.</Banner>}
      {startError && <Banner tone="error">{startError}</Banner>}
      <Button busy={starting} disabled={waiting || !page.paymentsAvailable || (!!returned.current && page.lastAttempt === 'flagged')} onClick={pay}>Pay {amount}</Button>
      <p className="muted small">You will be taken to Paystack to pay by card, bank transfer or USSD. For help, contact {help}.</p>
    </AuthFrame>
  );
}
