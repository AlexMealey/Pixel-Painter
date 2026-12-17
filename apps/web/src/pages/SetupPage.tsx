import { useEffect, useState } from 'react';
import { navigate } from '../router';
import { api, ApiError } from '../net/api';
import { me } from '../net/auth';
import { useSession } from '../store/session';
import { AuthShell, PASSWORD_HINT } from './AuthShell';

/** First run: create the admin account with the one-time setup token printed in the server log. */
export function SetupPage() {
  const [token] = useState(() => location.hash.slice(1));
  const [needed, setNeeded] = useState<boolean | null>(null);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    history.replaceState(null, '', '/setup');
    api<{ needed: boolean }>('GET', '/api/setup').then((r) => setNeeded(r.needed), () => setNeeded(false));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError('The passwords don’t match.');
    setError('');
    setBusy(true);
    try {
      await api('POST', '/api/setup', { token, username: username.trim(), password });
      useSession.getState().signedIn(await me());
      navigate('/admin');
    } catch (err) {
      setError((err as ApiError).offline ? 'Can’t reach the server right now.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (needed === null) return <AuthShell title="Set up Pixel Painter"><p className="muted">Checking…</p></AuthShell>;
  if (!needed) return (
    <AuthShell title="Already set up" subtitle="This server already has an admin account.">
      <button className="primary" onClick={() => navigate('/')}>Go to sign in</button>
    </AuthShell>
  );
  return (
    <AuthShell title="Set up Pixel Painter" subtitle="Create the admin account. Only the admin can invite people.">
      <form onSubmit={submit} className="login-form">
        {!token && <p className="error">Open the setup link from the server log; it contains the one-time setup token.</p>}
        <label className="field">Admin username
          <input value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="username" minLength={3} maxLength={32} />
        </label>
        <label className="field">Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" minLength={12} />
        </label>
        <label className="field">Confirm password
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" minLength={12} />
        </label>
        <p className="muted small">{PASSWORD_HINT} Turn on two-factor codes or add a passkey straight after.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={busy || !token}>{busy ? 'Creating…' : 'Create admin account'}</button>
      </form>
    </AuthShell>
  );
}
