import { useCallback, useEffect, useState } from 'react';
import { navigate } from '../router';
import { api, ApiError } from '../net/api';
import { useSession } from '../store/session';
import { toast } from '../editor/state';
import { Icon } from '../components/Icon';

interface Invite { id: string; note: string | null; createdAt: number; expiresAt: number; usedAt: number | null; revoked: number; usedBy: string | null; createdBy: string | null }
interface UserRow { id: string; username: string; isAdmin: number; disabled: number; totpEnabled: number; createdAt: number; passkeys: number; lastSeen: number | null }

const date = (t: number | null) => (t ? new Date(t).toLocaleString() : '—');

function inviteStatus(i: Invite) {
  if (i.usedAt) return `used by ${i.usedBy ?? 'deleted user'}`;
  if (i.revoked) return 'revoked';
  if (i.expiresAt < Date.now()) return 'expired';
  return 'open';
}

/** Admin: issue invite codes (the only way to create accounts) and manage users. */
export function AdminPage() {
  const user = useSession((s) => s.user);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [days, setDays] = useState(7);
  const [note, setNote] = useState('');
  const [fresh, setFresh] = useState<{ code: string; expiresAt: number } | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([api<{ invites: Invite[] }>('GET', '/api/admin/invites'), api<{ users: UserRow[] }>('GET', '/api/admin/users')]);
      setInvites(a.invites); setUsers(b.users);
    } catch (e) { setError((e as ApiError).offline ? 'You’re offline. The admin page needs a connection.' : (e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (!user?.isAdmin) return <div className="center-page"><p>Admins only.</p><button onClick={() => navigate('/app')}>Back to projects</button></div>;

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api<{ code: string; expiresAt: number }>('POST', '/api/admin/invites', { days, note: note || undefined });
      setFresh(r); setNote('');
      await load();
    } catch (err) { setError((err as Error).message); }
  };
  const link = fresh ? `${location.origin}/register#${encodeURIComponent(fresh.code)}` : '';

  return (
    <div className="browser admin">
      <header className="browser-header">
        <button className="icon-btn" title="Projects" aria-label="Back to projects" onClick={() => navigate('/app')}><Icon name="back" /></button>
        <strong>Admin</strong>
      </header>
      <div className="admin-body">
        {error && <p className="error" role="alert">{error}</p>}
        <section>
          <h2>Invite someone</h2>
          <form onSubmit={create} className="row wrap">
            <label className="field">Note (who it’s for)<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} /></label>
            <label className="field">Valid for
              <select value={days} onChange={(e) => setDays(+e.target.value)}>
                {[1, 3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} day{d > 1 ? 's' : ''}</option>)}
              </select>
            </label>
            <button className="primary" type="submit">Create invite</button>
          </form>
          {fresh && (
            <div className="invite-fresh" role="status">
              <p>Send this link (or the code) to the person you’re inviting. It works once, until {date(fresh.expiresAt)}. <strong>It won’t be shown again.</strong></p>
              <code data-testid="invite-code">{fresh.code}</code>
              <code className="link-text">{link}</code>
              <div className="row">
                <button onClick={() => navigator.clipboard.writeText(link).then(() => toast('Link copied'))}>Copy link</button>
                <button onClick={() => setFresh(null)}>Done</button>
              </div>
            </div>
          )}
          <table className="table">
            <thead><tr><th>Note</th><th>Created</th><th>Expires</th><th>Status</th><th /></tr></thead>
            <tbody>
              {invites.map((i) => (
                <tr key={i.id}>
                  <td>{i.note ?? <span className="muted">—</span>}</td><td>{date(i.createdAt)}</td><td>{date(i.expiresAt)}</td><td>{inviteStatus(i)}</td>
                  <td>{inviteStatus(i) === 'open' && <button className="link danger" onClick={async () => { await api('DELETE', `/api/admin/invites/${i.id}`); await load(); }}>Revoke</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section>
          <h2>Users</h2>
          <table className="table">
            <thead><tr><th>Username</th><th>Joined</th><th>Last active</th><th>Security</th><th /></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className={u.disabled ? 'muted' : ''}>
                  <td>{u.username}{u.isAdmin ? ' (admin)' : ''}{u.disabled ? ' · disabled' : ''}</td>
                  <td>{date(u.createdAt)}</td><td>{date(u.lastSeen)}</td>
                  <td>{[u.totpEnabled ? '2FA' : '', u.passkeys ? `${u.passkeys} passkey${u.passkeys > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ') || <span className="muted">password only</span>}</td>
                  <td>{u.id !== user.id && (
                    <button className={'link' + (u.disabled ? '' : ' danger')} onClick={async () => {
                      if (!u.disabled && !confirm(`Disable ${u.username}? They are signed out everywhere and can’t sign in.`)) return;
                      await api('POST', `/api/admin/users/${u.id}/disabled`, { disabled: !u.disabled });
                      await load();
                    }}>{u.disabled ? 'Enable' : 'Disable'}</button>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}
