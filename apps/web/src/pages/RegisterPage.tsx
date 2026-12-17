import { useState } from 'react';
import { navigate } from '../router';
import { api, ApiError } from '../net/api';
import { me } from '../net/auth';
import { useSession } from '../store/session';
import { AuthShell, PASSWORD_HINT } from './AuthShell';

/** Create an account with an admin-issued invite code. Invite links put the code in the URL fragment (never sent to servers). */
export function RegisterPage() {
  const [invite, setInvite] = useState(() => decodeURIComponent(location.hash.slice(1)));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError('The passwords don’t match.');
    setError('');
    setBusy(true);
    try {
      await api('POST', '/api/auth/register', { invite: invite.trim(), username: username.trim(), password });
      history.replaceState(null, '', '/register'); // drop the used code from the address bar
      useSession.getState().signedIn(await me());
      navigate('/app?welcome=1');
    } catch (err) {
      setError((err as ApiError).offline ? 'Can’t reach the server right now.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Create your account" subtitle="You need an invite code from the server’s admin.">
      <form onSubmit={submit} className="login-form">
        <label className="field">Invite code
          <input value={invite} onChange={(e) => setInvite(e.target.value)} required autoComplete="off" spellCheck={false} />
        </label>
        <label className="field">Username
          <input value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="username" minLength={3} maxLength={32} pattern="[A-Za-z0-9_.\-]+" title="3–32 letters, numbers, dots, dashes or underscores" />
        </label>
        <label className="field">Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" minLength={12} />
        </label>
        <label className="field">Confirm password
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" minLength={12} />
        </label>
        <p className="muted small">{PASSWORD_HINT} You can add a passkey and two-factor codes after signing in.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
        <button type="button" onClick={() => navigate('/')}>Back to sign in</button>
      </form>
    </AuthShell>
  );
}
