import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import QRCode from 'qrcode';
import { api, ApiError, errorMessage, startSession } from '../../lib/api';
import { Banner, Button, Field, Input } from '../../components/ui';
import { BrandMark } from '../../components/Brand';

type Kind = 'staff' | 'client';
type Challenge = { twoFactor: 'enrol' | 'verify'; challengeToken: string; secret?: string; otpauthUrl?: string };

export function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <main className="auth">
      <div className="auth-brand">
        <BrandMark />
        <div><strong>Ellen Great Consulting</strong><span>Food costing and menu pricing</span></div>
      </div>
      <div className="auth-card">{children}</div>
      <p className="auth-foot">Know what it costs. Know what to charge. Know what makes money.</p>
    </main>
  );
}

export function Login() {
  const navigate = useNavigate();
  const [kind, setKind] = useState<Kind>('staff');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (challenge?.otpauthUrl) QRCode.toDataURL(challenge.otpauthUrl, { margin: 1, width: 360 }).then(setQr).catch(() => setQr(null));
  }, [challenge]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'INVALID_CREDENTIALS' ? 'That email and password don’t match an account. Check both and try again.' : errorMessage(e));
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
      const t = await api('/v1/auth/staff/2fa', { body: { challengeToken: challenge!.challengeToken, code: code.trim() }, auth: false });
      startSession('staff', t);
      navigate('/staff', { replace: true });
    });
  };

  const submitForgot = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      await api('/v1/auth/password/forgot', { body: { email, accountType: kind }, auth: false });
      setSent(true);
    });
  };

  if (forgot) {
    return (
      <AuthFrame>
        <h2>Reset your password</h2>
        {sent ? (
          <Banner tone="ok">If an account uses {email}, we’ve sent it a link to set a new password. The link works for one hour.</Banner>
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
          <Field label="6-digit code">
            <Input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </Field>
          {error && <Banner tone="error">{error}</Banner>}
          <Button type="submit" busy={busy} disabled={code.length !== 6}>Verify and sign in</Button>
          <Button variant="ghost" onClick={() => { setChallenge(null); setCode(''); setError(null); }}>Use a different account</Button>
        </form>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <h2>Sign in</h2>
      <div className="segmented" role="group" aria-label="Account type">
        <button type="button" aria-pressed={kind === 'staff'} onClick={() => setKind('staff')}>Ellen Great staff</button>
        <button type="button" aria-pressed={kind === 'client'} onClick={() => setKind('client')}>Business owner</button>
      </div>
      <form className="stack" onSubmit={submitPassword}>
        <Field label="Email"><Input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><Input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {error && <Banner tone="error">{error}</Banner>}
        <Button type="submit" busy={busy}>Sign in</Button>
      </form>
      <Button variant="ghost" onClick={() => { setForgot(true); setError(null); }}>Forgot your password?</Button>
    </AuthFrame>
  );
}
