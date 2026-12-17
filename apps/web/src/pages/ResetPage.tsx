import { useState } from 'react';
import { navigate } from '../router';
import { api, ApiError } from '../net/api';
import { AuthShell, PASSWORD_HINT } from './AuthShell';

/** Choose a new password with a reset code from the admin (the link puts it in the URL fragment). */
export function ResetPage() {
  const [code, setCode] = useState(() => decodeURIComponent(location.hash.slice(1)));
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError('The passwords don’t match.');
    setError('');
    setBusy(true);
    try {
      const r = await api<{ username: string }>('POST', '/api/auth/reset', { code: code.trim(), password });
      history.replaceState(null, '', '/reset');
      setDone(r.username);
    } catch (err) {
      setError((err as ApiError).offline ? 'Can’t reach the server right now.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (done) return (
    <AuthShell title="Password changed" subtitle={`You can now sign in as ${done} with your new password. Every device was signed out.`}>
      <button className="primary" onClick={() => navigate('/')}>Go to sign in</button>
    </AuthShell>
  );
  return (
    <AuthShell title="Choose a new password" subtitle="Use the reset code or link the admin gave you.">
      <form onSubmit={submit} className="login-form">
        <label className="field">Reset code
          <input value={code} onChange={(e) => setCode(e.target.value)} required autoComplete="off" spellCheck={false} />
        </label>
        <label className="field">New password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" minLength={12} />
        </label>
        <label className="field">Confirm password
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" minLength={12} />
        </label>
        <p className="muted small">{PASSWORD_HINT}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Set password'}</button>
        <button type="button" onClick={() => navigate('/')}>Back to sign in</button>
      </form>
    </AuthShell>
  );
}
