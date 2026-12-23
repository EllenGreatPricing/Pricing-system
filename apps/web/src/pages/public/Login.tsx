import { useEffect, useState, type FormEvent } from 'react';
import { useAppConfig } from '../../lib/config';
import { Navigate, useNavigate } from 'react-router';
import QRCode from 'qrcode';
import { api, ApiError, errorMessage, startSession, useSessionKind } from '../../lib/api';
import { Banner, Button, Field, Input, PasswordInput } from '../../components/ui';
import { BrandMark } from '../../components/Brand';

type Kind = 'staff' | 'client';
type Challenge = { twoFactor: 'enrol' | 'verify'; challengeToken: string; secret?: string; otpauthUrl?: string };

export function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <main className="auth">
      <div className="auth-side">
        <div className="auth-brand">
          <BrandMark />
          <div><strong>Ellen Great</strong><span>Food costing and menu pricing</span></div>
        </div>
        <p className="auth-line">Know what it costs.<br /> Know what to charge.<br /> Know what makes money.</p>
      </div>
      <div className="auth-main">
        <div className="auth-card">{children}</div>
      </div>
    </main>
  );
}

/** Business owners sign in here (/login). */
export const ClientLogin = () => <SignIn kind="client" />;
/** Ellen Great staff sign in here (/staff/login), with their authenticator. */
export const StaffLogin = () => <SignIn kind="staff" />;

/**
 * One sign-in form for one kind of account. Staff and business owners have separate links
 * and never see each other's sign-in page.
 */
function SignIn({ kind }: { kind: Kind }) {
  const navigate = useNavigate();
  const config = useAppConfig();
  const emailOff = config.data?.emailEnabled === false;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);
  const [sent, setSent] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const [recovery, setRecovery] = useState('');
  const signedIn = useSessionKind();
  // Too many wrong attempts: sign-in is paused until this moment, and the screen counts down to it.
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!lockedUntil) return;
    const t = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= lockedUntil) { setLockedUntil(null); setError(null); }
    }, 1000);
    return () => clearInterval(t);
  }, [lockedUntil]);
  const wait = lockedUntil ? Math.max(0, Math.ceil((lockedUntil - now) / 1000)) : 0;
  const clock = wait >= 3600
    ? `${Math.floor(wait / 3600)} h ${String(Math.floor((wait % 3600) / 60)).padStart(2, '0')} min`
    : `${Math.floor(wait / 60)}:${String(wait % 60).padStart(2, '0')}`;

  useEffect(() => {
    if (challenge?.otpauthUrl) QRCode.toDataURL(challenge.otpauthUrl, { margin: 1, width: 360 }).then(setQr).catch(() => setQr(null));
  }, [challenge]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      const details = e instanceof ApiError ? (e.body?.details as { attemptsLeft?: number; retryAfterSeconds?: number } | undefined) : undefined;
      if (details?.retryAfterSeconds) {
        setNow(Date.now());
        setLockedUntil(Date.now() + details.retryAfterSeconds * 1000);
        setPassword('');
        setCode('');
      }
      const left = details?.attemptsLeft;
      // Say so before the last tries are used up, not after.
      const warning = left !== undefined && left > 0 && left <= 2 ? ` ${left === 1 ? 'One more wrong attempt' : `${left} more wrong attempts`} and sign-in is paused for a while.` : '';
      setError(
        e instanceof ApiError && e.code === 'INVALID_CREDENTIALS' ? `That email and password don’t match an account. Check both and try again.${warning}`
          : e instanceof ApiError && e.code === 'INVALID_CODE' ? `That code is not right. Check the app and try again.${warning}`
            : errorMessage(e),
      );
    } finally {
      setBusy(false);
    }
  };

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      if (kind === 'client') {
        const t = await api('/v1/auth/client/login', { body: { email, password }, auth: false });
        startSession('client', t);
        navigate('/portal', { replace: true });
      } else {
        setChallenge(await api<Challenge>('/v1/auth/staff/login', { body: { email, password }, auth: false }));
      }
    });
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const body = useRecovery ? { challengeToken: challenge!.challengeToken, recoveryCode: recovery.trim() } : { challengeToken: challenge!.challengeToken, code: code.trim() };
      const t = await api('/v1/auth/staff/2fa', { body, auth: false });
      startSession('staff', t);
      // A recovery code means the authenticator is gone: go straight to where a new one is set up.
      navigate(t.usedRecoveryCode ? '/staff/team?recovered=1' : '/staff', { replace: true });
    });
  };

  const submitForgot = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      await api('/v1/auth/password/forgot', { body: { email, accountType: kind }, auth: false });
      setSent(true);
    });
  };

  // Already signed in (for example after opening the wrong area): go to the right one.
  if (signedIn && !busy) return <Navigate to={signedIn === 'staff' ? '/staff' : '/portal'} replace />;

  // Shown in place of the error while sign-in is paused.
  const paused = lockedUntil ? (
    <Banner tone="warn">
      Too many wrong attempts, so sign-in is paused. You can try again in <span className="countdown">{clock}</span>.
      {' '}Each pause is longer than the last. If you have forgotten your password, reset it instead: that lifts the pause.
    </Banner>
  ) : null;

  if (forgot) {
    return (
      <AuthFrame>
        <h2>Reset your password</h2>
        {sent ? (
          emailOff ? (
            // U1: never claim an email went out when this system is not sending any.
            <Banner tone="warn">This system is not sending email at the moment, so no reset link could be sent. Ask {kind === 'staff' ? 'the Super Admin' : 'your consultant'} for a new set-password link.</Banner>
          ) : (
            <Banner tone="ok">If an account uses {email}, we’ve sent it a link to set a new password. The link works for one hour.</Banner>
          )
        ) : (
          <form className="stack" onSubmit={submitForgot}>
            <p className="muted">Enter the email you sign in with and we’ll send you a reset link.</p>
            <Field label="Email"><Input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
            {error && <Banner tone="error">{error}</Banner>}
            <Button type="submit" busy={busy}>Send reset link</Button>
          </form>
        )}
        <Button variant="ghost" onClick={() => { setForgot(false); setSent(false); setError(null); }}>Back to sign in</Button>
      </AuthFrame>
    );
  }

  if (challenge) {
    return (
      <AuthFrame>
        <h2>{challenge.twoFactor === 'enrol' ? 'Set up two-step sign-in' : 'Enter your sign-in code'}</h2>
        <form className="stack" onSubmit={submitCode}>
          {challenge.twoFactor === 'enrol' ? (
            <>
              <p className="muted">Staff accounts need an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…). Scan this code, then enter the 6-digit code the app shows.</p>
              {qr && <img className="qr" src={qr} alt="QR code to add this account to an authenticator app" />}
              <div className="stack-sm">
                <span className="small muted">Can’t scan? Enter this key in the app:</span>
                <code className="secret">{challenge.secret}</code>
              </div>
            </>
          ) : (
            <p className="muted">Open your authenticator app and enter the 6-digit code for Ellen Great.</p>
          )}
          {useRecovery ? (
            <Field label="Recovery code" hint="One of the ten codes saved when recovery codes were created. Each works once.">
              <Input autoComplete="off" required autoFocus value={recovery} onChange={(e) => setRecovery(e.target.value)} />
            </Field>
          ) : (
            <Field label="6-digit code">
              <Input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            </Field>
          )}
          {paused ?? (error && <Banner tone="error">{error}</Banner>)}
          <Button type="submit" busy={busy} disabled={!!lockedUntil || (useRecovery ? recovery.trim().length < 8 : code.length !== 6)}>Verify and sign in</Button>
          {challenge.twoFactor === 'verify' && (
            <Button variant="ghost" onClick={() => { setUseRecovery((v) => !v); setError(null); }}>
              {useRecovery ? 'Use the authenticator app instead' : 'Lost your authenticator? Use a recovery code'}
            </Button>
          )}
          <Button variant="ghost" onClick={() => { setChallenge(null); setCode(''); setError(null); }}>Use a different account</Button>
        </form>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <h2>{kind === 'staff' ? 'Staff sign in' : 'Sign in to your business'}</h2>
      <p className="muted">{kind === 'staff' ? 'For the Ellen Great team. You will need your authenticator app.' : 'For business owners with an Ellen Great workspace.'}</p>
      <form className="stack" onSubmit={submitPassword}>
        <Field label="Email"><Input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><PasswordInput required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <div className="field-aside">
          <Button variant="ghost" size="small" onClick={() => { setForgot(true); setError(null); }}>Forgot your password?</Button>
        </div>
        {paused ?? (error && <Banner tone="error">{error}</Banner>)}
        <Button type="submit" busy={busy} disabled={!!lockedUntil}>Sign in</Button>
      </form>
    </AuthFrame>
  );
}
