import { useCallback, useEffect, useState } from 'react';
import { Modal } from './Modal';
import { api, ApiError } from '../net/api';
import { addPasskey, me, passkeyError, passkeysSupported } from '../net/auth';
import { useSession } from '../store/session';
import { toast } from '../editor/state';
import { PASSWORD_HINT } from '../pages/AuthShell';

interface Passkey { id: string; name: string; createdAt: number; lastUsedAt: number | null }
interface SessionRow { id: string; createdAt: number; lastSeen: number; userAgent: string | null; ip: string | null; current: boolean }

const when = (t: number | null) => (t ? new Date(t).toLocaleString() : 'never');
const errText = (e: unknown) => ((e as ApiError).offline ? 'You’re offline.' : (e as Error).message);

/** Signed-in user's security settings: password, two-factor codes, passkeys and signed-in devices. */
export function AccountDialog({ onClose }: { onClose: () => void }) {
  const user = useSession((s) => s.user)!;
  const refreshUser = async () => useSession.setState({ user: await me() });
  return (
    <Modal title={`Account · ${user.username}`} onClose={onClose} wide>
      <div className="account">
        <PasswordSection />
        <TotpSection enabled={user.totpEnabled} onChange={refreshUser} />
        <PasskeySection onChange={refreshUser} />
        <SessionsSection />
      </div>
    </Modal>
  );
}

function PasswordSection() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api('POST', '/api/auth/password', { current, next });
      setCurrent(''); setNext('');
      toast('Password changed. Other devices were signed out.');
    } catch (err) { setError(errText(err)); }
  };
  return (
    <section>
      <h3>Password</h3>
      <form onSubmit={submit} className="stack">
        <input type="text" autoComplete="username" value={useSession.getState().user?.username ?? ''} hidden readOnly />
        <label className="field">Current password<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></label>
        <label className="field">New password<input type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required /></label>
        <p className="muted small">{PASSWORD_HINT}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div><button type="submit">Change password</button></div>
      </form>
    </section>
  );
}

function TotpSection({ enabled, onChange }: { enabled: boolean; onChange: () => Promise<void> }) {
  const [setup, setSetup] = useState<{ secret: string; qrSvg: string } | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState('');

  const start = async () => {
    setError('');
    try { setSetup(await api('POST', '/api/auth/totp/setup', {})); } catch (e) { setError(errText(e)); }
  };
  const enable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const r = await api<{ recoveryCodes: string[] }>('POST', '/api/auth/totp/enable', { code: code.trim() });
      setCodes(r.recoveryCodes); setSetup(null); setCode('');
      await onChange();
    } catch (err) { setError(errText(err)); }
  };
  const disable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api('POST', '/api/auth/totp/disable', { password });
      setPassword('');
      await onChange();
      toast('Two-factor codes turned off');
    } catch (err) { setError(errText(err)); }
  };

  return (
    <section>
      <h3>Two-factor codes</h3>
      {codes ? (
        <div className="stack">
          <p>Two-factor codes are on. Save these recovery codes somewhere safe: each works once if you lose your authenticator. <strong>They won’t be shown again.</strong></p>
          <pre className="codes" data-testid="recovery-codes">{codes.join('\n')}</pre>
          <div className="row">
            <button onClick={() => navigator.clipboard.writeText(codes.join('\n')).then(() => toast('Copied'))}>Copy</button>
            <button onClick={() => setCodes(null)}>I’ve saved them</button>
          </div>
        </div>
      ) : enabled ? (
        <form onSubmit={disable} className="stack">
          <p className="ok">On. Sign-in asks for a code from your authenticator app.</p>
          <label className="field">Password to turn off<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
          <div><button type="submit" className="danger">Turn off</button></div>
        </form>
      ) : setup ? (
        <form onSubmit={enable} className="stack">
          <p>Scan this with an authenticator app (or enter the key by hand), then type the code it shows.</p>
          <img className="qr" alt="QR code for your authenticator app" src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(setup.qrSvg)} />
          <code className="secret" data-testid="totp-secret">{setup.secret}</code>
          <label className="field">Code<input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9 ]{6,7}" value={code} onChange={(e) => setCode(e.target.value)} required /></label>
          <div className="row"><button type="submit" className="primary">Turn on</button><button type="button" onClick={() => setSetup(null)}>Cancel</button></div>
        </form>
      ) : (
        <div className="stack">
          <p className="muted">Off. Add a second step to password sign-in with an authenticator app.</p>
          <div><button onClick={start}>Set up two-factor codes</button></div>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

function PasskeySection({ onChange }: { onChange: () => Promise<void> }) {
  const [list, setList] = useState<Passkey[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(() => api<{ passkeys: Passkey[] }>('GET', '/api/auth/passkeys').then((r) => setList(r.passkeys), (e) => setError(errText(e))), []);
  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    setError('');
    const name = prompt('Name this passkey (e.g. “Laptop” or “Phone”)', 'Passkey');
    if (name === null) return;
    try {
      await addPasskey(name);
      await load(); await onChange();
      toast('Passkey added');
    } catch (e) { setError(e instanceof ApiError ? errText(e) : passkeyError(e)); }
  };
  const remove = async (p: Passkey) => {
    if (!confirm(`Remove passkey “${p.name}”?`)) return;
    try { await api('DELETE', `/api/auth/passkeys/${encodeURIComponent(p.id)}`); await load(); await onChange(); } catch (e) { setError(errText(e)); }
  };

  return (
    <section>
      <h3>Passkeys</h3>
      <p className="muted small">Sign in with your fingerprint, face, screen lock or a security key instead of a password.</p>
      <ul className="plain-list">
        {list.map((p) => (
          <li key={p.id}><span>{p.name}</span><span className="muted small">added {when(p.createdAt)} · last used {when(p.lastUsedAt)}</span>
            <button className="link danger" onClick={() => remove(p)}>Remove</button></li>
        ))}
        {!list.length && <li className="muted">No passkeys yet.</li>}
      </ul>
      {passkeysSupported() ? <button onClick={add}>Add a passkey</button> : <p className="muted small">This browser doesn’t support passkeys.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

function SessionsSection() {
  const [list, setList] = useState<SessionRow[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(() => api<{ sessions: SessionRow[] }>('GET', '/api/auth/sessions').then((r) => setList(r.sessions), (e) => setError(errText(e))), []);
  useEffect(() => { void load(); }, [load]);
  const revoke = async (s: SessionRow) => {
    try { await api('DELETE', `/api/auth/sessions/${s.id}`); await load(); } catch (e) { setError(errText(e)); }
  };
  return (
    <section>
      <h3>Signed-in devices</h3>
      <ul className="plain-list">
        {list.map((s) => (
          <li key={s.id}>
            <span>{describeAgent(s.userAgent)}{s.current && <strong> · this device</strong>}</span>
            <span className="muted small">{s.ip ?? ''} · last active {when(s.lastSeen)}</span>
            {!s.current && <button className="link danger" onClick={() => revoke(s)}>Sign out</button>}
          </li>
        ))}
      </ul>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

function describeAgent(ua: string | null) {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}
