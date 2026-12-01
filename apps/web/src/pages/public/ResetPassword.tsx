import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError, errorMessage } from '../../lib/api';
import { Banner, Button, Field, Input } from '../../components/ui';
import { AuthFrame } from './Login';

const KEY = 'egf.reset-token';

/** Used both for "forgot password" and for setting a first password from an invite or activation email. */
export function ResetPassword() {
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // Take the token out of the address bar so it doesn't linger in history or screenshots.
  useEffect(() => {
    const url = new URL(window.location.href);
    const t = url.searchParams.get('token');
    if (t) {
      try { sessionStorage.setItem(KEY, t); } catch { /* ignore */ }
      url.searchParams.delete('token');
      window.history.replaceState(null, '', url.pathname + url.search);
      setToken(t);
    } else {
      try { setToken(sessionStorage.getItem(KEY)); } catch { setToken(null); }
    }
  }, []);

  const tooShort = password.length > 0 && password.length < 12;
  const noDigit = password.length > 0 && !/\d/.test(password);
  const mismatch = confirm.length > 0 && confirm !== password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (tooShort || noDigit || mismatch || !token) return;
    setBusy(true);
    setError(null);
    try {
      await api('/v1/auth/password/reset', { body: { token, password }, auth: false });
      try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'INVALID_TOKEN' ? 'This link has expired or was already used. Ask for a new one from the sign-in page.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthFrame>
      <h2>Set your password</h2>
      {done ? (
        <>
          <Banner tone="ok">Your password is set. You can sign in now.</Banner>
          <Link className="btn" to="/login">Go to sign in</Link>
        </>
      ) : !token ? (
        <>
          <Banner tone="warn">This page needs the link from your email. Open the link again, or request a new one from the sign-in page.</Banner>
          <Link to="/login">Back to sign in</Link>
        </>
      ) : (
        <form className="stack" onSubmit={submit}>
          <Field label="New password" error={tooShort ? 'Use at least 12 characters' : noDigit ? 'Include at least one number' : undefined} hint="At least 12 characters, with letters and a number">
            <Input type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={tooShort || noDigit} />
          </Field>
          <Field label="Confirm password" error={mismatch ? 'The passwords don’t match' : undefined}>
            <Input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch} />
          </Field>
          {error && <Banner tone="error">{error}</Banner>}
          <Button type="submit" busy={busy} disabled={!password || tooShort || noDigit || mismatch || !confirm}>Set password</Button>
        </form>
      )}
    </AuthFrame>
  );
}
