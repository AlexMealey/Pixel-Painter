import { useState } from 'react';
import { navigate } from '../router';
import { InstallButton } from '../components/Install';
import { api, ApiError, User } from '../net/api';
import { me, passkeysSupported, passkeyError, signInWithPasskey } from '../net/auth';
import { useSession } from '../store/session';
import { Icon } from '../components/Icon';

/**
 * Landing page: sign in (username + password or passkey, invite-only accounts) or continue as a guest.
 * Guests are fully offline: nothing they make is sent to the server.
 */
export function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [ticket, setTicket] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const online = navigator.onLine;
  const signedIn = useSession((s) => s.signedIn);

  const done = (user: User) => { signedIn(user); navigate('/app'); };

  const fail = (e: unknown) => {
    const err = e as ApiError;
    setError(err.offline ? 'Can’t reach the server right now. You can keep working as a guest; guest drawings stay on this device.' : err.message);
  };

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const r = await api<{ user?: User; totpRequired?: boolean; ticket?: string }>('POST', '/api/auth/login', { username, password });
      if (r.totpRequired) { setTicket(r.ticket!); setPassword(''); return; }
      done(await me());
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const verifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api('POST', '/api/auth/login/totp', { ticket, code: code.trim() });
      done(await me());
    } catch (err) {
      fail(err);
      if ((err as ApiError).status === 400) { setTicket(null); setCode(''); } // ticket expired: start over
    } finally {
      setBusy(false);
    }
  };

  const passkey = async () => {
    setError('');
    setBusy(true);
    try {
      done(await signInWithPasskey());
    } catch (err) {
      if (err instanceof ApiError) fail(err);
      else setError(passkeyError(err));
    } finally {
      setBusy(false);
    }
  };

  const guest = () => {
    useSession.getState().continueAsGuest();
    navigate('/app');
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <img src="/icons/icon.svg" alt="" className="login-logo" />
        <h1>Pixel Painter</h1>
        <p className="muted">Pixel art, sprites and Minecraft textures — online or off.</p>
        {ticket ? (
          <form onSubmit={verifyCode} className="login-form">
            <p>Enter the 6-digit code from your authenticator app, or one of your recovery codes.</p>
            <label className="field">Code
              <input autoFocus autoComplete="one-time-code" inputMode="text" value={code} onChange={(e) => setCode(e.target.value)} required maxLength={20} />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary" type="submit" disabled={busy}>{busy ? 'Checking…' : 'Verify'}</button>
            <button type="button" onClick={() => { setTicket(null); setError(''); }}>Back</button>
          </form>
        ) : (
          <form onSubmit={signIn} className="login-form">
            <label className="field">Username
              <input autoComplete="username webauthn" value={username} onChange={(e) => setUsername(e.target.value)} required disabled={!online} />
            </label>
            <label className="field">Password
              <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required disabled={!online} />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            {!online && <p className="muted small">You’re offline. Sign-in needs a connection; guest mode works offline.</p>}
            <button className="primary" type="submit" disabled={busy || !online}>{busy ? 'Signing in…' : 'Sign in'}</button>
            {passkeysSupported() && (
              <button type="button" disabled={busy || !online} onClick={passkey}><Icon name="key" size={16} /> Sign in with a passkey</button>
            )}
            <p className="muted small">Forgot your password? Ask the admin for a <a href="/reset" onClick={(e) => { e.preventDefault(); navigate('/reset'); }}>reset code</a>.</p>
            <p className="muted small">Accounts are invite-only. Have an invite code? <a href="/register" onClick={(e) => { e.preventDefault(); navigate('/register'); }}>Create your account</a></p>
          </form>
        )}
        <div className="divider"><span>or</span></div>
        <button className="guest-btn" onClick={guest}>Continue as guest</button>
        <p className="muted small">Guest mode is offline-only: drawings are saved in this browser and to files you choose, and nothing is uploaded.</p>
        <InstallButton />
      </div>
    </div>
  );
}
