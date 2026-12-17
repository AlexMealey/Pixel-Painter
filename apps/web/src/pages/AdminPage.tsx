import { useCallback, useEffect, useState } from 'react';
import { navigate } from '../router';
import { api, ApiError } from '../net/api';
import { useSession } from '../store/session';
import { toast } from '../editor/state';
import { Icon } from '../components/Icon';

interface Invite { id: string; note: string | null; createdAt: number; expiresAt: number; usedAt: number | null; revoked: number; usedBy: string | null; createdBy: string | null }
interface UserRow {
  id: string; username: string; isAdmin: number; disabled: number; totpEnabled: number; createdAt: number; passkeys: number;
  lastSeen: number | null; projects: number; usageBytes: number; quotaMb: number | null;
}
interface AuditEntry { id: number; time: number; kind: string; ip: string | null; detail: string | null; username: string | null }
interface Storage {
  databaseBytes: number; drawingsBytes: number; historyBytes: number; versionsBytes: number; backupsBytes: number;
  diskFreeBytes: number | null; diskTotalBytes: number | null; counts: { users: number; projects: number; drawings: number };
}
interface Settings { defaultQuotaMb: number; backupEveryHours: number; backupKeep: number }
interface Backup { name: string; bytes: number; createdAt: number }

type Tab = 'invites' | 'users' | 'audit' | 'storage';

const date = (t: number | null) => (t ? new Date(t).toLocaleString() : '—');
export function bytes(n: number | null) {
  if (n === null) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n < 10 && i ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}
const errText = (e: unknown) => ((e as ApiError).offline ? 'You’re offline. The admin page needs a connection.' : (e as Error).message);

function inviteStatus(i: Invite) {
  if (i.usedAt) return `used by ${i.usedBy ?? 'deleted user'}`;
  if (i.revoked) return 'revoked';
  if (i.expiresAt < Date.now()) return 'expired';
  return 'open';
}

/** One-time code/link shown right after it's made. */
function OneTime({ title, code, link, onDone }: { title: string; code: string; link: string; onDone: () => void }) {
  return (
    <div className="invite-fresh" role="status">
      <p>{title} <strong>It won’t be shown again.</strong></p>
      <code data-testid="one-time-code">{code}</code>
      <code className="link-text">{link}</code>
      <div className="row">
        <button onClick={() => navigator.clipboard.writeText(link).then(() => toast('Link copied'))}>Copy link</button>
        <button onClick={onDone}>Done</button>
      </div>
    </div>
  );
}

/** Admin: invites (the only way to create accounts), users, the activity log, storage and backups. */
export function AdminPage() {
  const user = useSession((s) => s.user);
  const [tab, setTab] = useState<Tab>('invites');
  if (!user?.isAdmin) return <div className="center-page"><p>Admins only.</p><button onClick={() => navigate('/app')}>Back to projects</button></div>;
  const tabs: [Tab, string][] = [['invites', 'Invites'], ['users', 'Users'], ['audit', 'Activity log'], ['storage', 'Storage & backups']];
  return (
    <div className="browser admin">
      <header className="browser-header">
        <button className="icon-btn" title="Projects" aria-label="Back to projects" onClick={() => navigate('/app')}><Icon name="back" /></button>
        <strong>Admin</strong>
        <nav className="tabs" role="tablist">
          {tabs.map(([t, label]) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{label}</button>)}
        </nav>
      </header>
      <div className="admin-body">
        {tab === 'invites' && <Invites />}
        {tab === 'users' && <Users me={user.id} />}
        {tab === 'audit' && <Audit />}
        {tab === 'storage' && <StorageTab />}
      </div>
    </div>
  );
}

function Invites() {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [days, setDays] = useState(7);
  const [note, setNote] = useState('');
  const [fresh, setFresh] = useState<{ code: string; expiresAt: number } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api<{ invites: Invite[] }>('GET', '/api/admin/invites').then((r) => setInvites(r.invites), (e) => setError(errText(e))), []);
  useEffect(() => { void load(); }, [load]);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setFresh(await api('POST', '/api/admin/invites', { days, note: note || undefined }));
      setNote('');
      await load();
    } catch (err) { setError(errText(err)); }
  };
  return (
    <section>
      <h2>Invite someone</h2>
      {error && <p className="error" role="alert">{error}</p>}
      <form onSubmit={create} className="row wrap">
        <label className="field">Note (who it’s for)<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} /></label>
        <label className="field">Valid for
          <select value={days} onChange={(e) => setDays(+e.target.value)}>
            {[1, 3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} day{d > 1 ? 's' : ''}</option>)}
          </select>
        </label>
        <button className="primary" type="submit">Create invite</button>
      </form>
      {fresh && <OneTime title={`Send this link (or the code) to the person you’re inviting. It works once, until ${date(fresh.expiresAt)}.`}
        code={fresh.code} link={`${location.origin}/register#${encodeURIComponent(fresh.code)}`} onDone={() => setFresh(null)} />}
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
  );
}

function Users({ me }: { me: string }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [defaultQuota, setDefaultQuota] = useState(0);
  const [reset, setReset] = useState<{ username: string; code: string; expiresAt: number } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api<{ users: UserRow[]; defaultQuotaMb: number }>('GET', '/api/admin/users')
    .then((r) => { setUsers(r.users); setDefaultQuota(r.defaultQuotaMb); }, (e) => setError(errText(e))), []);
  useEffect(() => { void load(); }, [load]);

  const act = async (u: UserRow, action: string) => {
    setError('');
    try {
      switch (action) {
        case 'signout':
          await api('POST', `/api/admin/users/${u.id}/signout`); toast(`${u.username} was signed out everywhere`); break;
        case 'reset': {
          const r = await api<{ code: string; expiresAt: number }>('POST', `/api/admin/users/${u.id}/reset`);
          setReset({ username: u.username, ...r }); break;
        }
        case 'reset2fa':
          if (!confirm(`Remove ${u.username}’s two-factor codes and passkeys? Use this when they’ve lost their device. They are signed out and can sign in with their password.`)) return;
          await api('POST', `/api/admin/users/${u.id}/reset-2fa`); toast('Two-factor and passkeys removed'); break;
        case 'admin':
          if (!confirm(u.isAdmin ? `Remove admin rights from ${u.username}?` : `Make ${u.username} an admin? Admins can invite, manage and delete accounts.`)) return;
          await api('POST', `/api/admin/users/${u.id}/admin`, { isAdmin: !u.isAdmin }); break;
        case 'quota': {
          const v = prompt(`Storage limit for ${u.username} in MB (0 = unlimited, empty = server default of ${defaultQuota || 'unlimited'} MB)`, u.quotaMb === null ? '' : String(u.quotaMb));
          if (v === null) return;
          await api('PUT', `/api/admin/users/${u.id}/quota`, { quotaMb: v.trim() === '' ? null : Math.round(+v) }); break;
        }
        case 'disable':
          if (!u.disabled && !confirm(`Disable ${u.username}? They are signed out everywhere and can’t sign in.`)) return;
          await api('POST', `/api/admin/users/${u.id}/disabled`, { disabled: !u.disabled }); break;
        case 'delete': {
          const v = prompt(`This deletes ${u.username} and the ${u.projects} project(s) they own, for everyone. It can’t be undone.\n\nType the username to confirm:`);
          if (v === null) return;
          await api('DELETE', `/api/admin/users/${u.id}`, { confirm: v }); toast(`${u.username} was deleted`); break;
        }
      }
      await load();
    } catch (e) { setError(errText(e)); }
  };

  return (
    <section>
      <h2>Users</h2>
      {error && <p className="error" role="alert">{error}</p>}
      {reset && <OneTime title={`Give ${reset.username} this reset link. It lets them choose a new password once, until ${date(reset.expiresAt)}.`}
        code={reset.code} link={`${location.origin}/reset#${encodeURIComponent(reset.code)}`} onDone={() => setReset(null)} />}
      <table className="table">
        <thead><tr><th>Username</th><th>Last active</th><th>Security</th><th>Storage</th><th /></tr></thead>
        <tbody>
          {users.map((u) => {
            const limit = u.quotaMb ?? defaultQuota;
            return (
              <tr key={u.id} className={u.disabled ? 'muted' : ''}>
                <td>{u.username}{u.isAdmin ? ' (admin)' : ''}{u.disabled ? ' · disabled' : ''}<div className="muted small">joined {new Date(u.createdAt).toLocaleDateString()} · {u.projects} project{u.projects === 1 ? '' : 's'}</div></td>
                <td>{date(u.lastSeen)}</td>
                <td>{[u.totpEnabled ? '2FA' : '', u.passkeys ? `${u.passkeys} passkey${u.passkeys > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ') || <span className="muted">password only</span>}</td>
                <td>{bytes(u.usageBytes)} / {limit ? `${limit} MB` : 'unlimited'}{u.quotaMb !== null ? '' : <span className="muted small"> (default)</span>}
                  {limit > 0 && <div className="meter"><i style={{ width: `${Math.min(100, (u.usageBytes / (limit * 1048576)) * 100)}%` }} /></div>}</td>
                <td>
                  <select aria-label={`Manage ${u.username}`} value="" onChange={(e) => { void act(u, e.target.value); e.target.value = ''; }}>
                    <option value="" disabled>Manage…</option>
                    <option value="reset">Password reset link</option>
                    <option value="signout">Sign out everywhere</option>
                    <option value="reset2fa">Remove 2FA and passkeys</option>
                    <option value="quota">Set storage limit</option>
                    {u.id !== me && <option value="admin">{u.isAdmin ? 'Remove admin rights' : 'Make admin'}</option>}
                    {u.id !== me && <option value="disable">{u.disabled ? 'Enable account' : 'Disable account'}</option>}
                    {u.id !== me && <option value="delete">Delete account…</option>}
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

const KIND_LABELS: Record<string, string> = {
  login: 'Signed in', login_failed: 'Sign-in failed', registered: 'Account created', invite_invalid: 'Bad invite code',
  password_changed: 'Password changed', password_reset: 'Password reset', password_reset_issued: 'Reset link issued',
  user_disabled: 'Account disabled', user_deleted: 'Account deleted', member_added: 'Added to project', member_removed: 'Removed from project',
};

function Audit() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [kinds, setKinds] = useState<string[]>([]);
  const [kind, setKind] = useState('');
  const [userName, setUserName] = useState('');
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async (before?: number) => {
    const q = new URLSearchParams({ limit: '100' });
    if (before) q.set('before', String(before));
    if (kind) q.set('kind', kind);
    if (userName.trim()) q.set('user', userName.trim());
    try {
      const r = await api<{ entries: AuditEntry[]; kinds: string[] }>('GET', `/api/admin/audit?${q}`);
      setEntries((cur) => (before ? [...cur, ...r.entries] : r.entries));
      setKinds(r.kinds);
      setMore(r.entries.length === 100);
    } catch (e) { setError(errText(e)); }
  }, [kind, userName]);
  useEffect(() => { void load(); }, [load]);
  return (
    <section>
      <h2>Activity log</h2>
      <p className="muted small">Sign-ins, account and security changes, sharing and admin actions. Drawing edits are in each drawing’s history.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row wrap">
        <label className="field">Event
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All events</option>
            {kinds.map((k) => <option key={k} value={k}>{KIND_LABELS[k] ?? k.replace(/_/g, ' ')}</option>)}
          </select>
        </label>
        <label className="field">Username<input value={userName} onChange={(e) => setUserName(e.target.value)} placeholder="anyone" /></label>
      </div>
      <table className="table" data-testid="audit-log">
        <thead><tr><th>When</th><th>Who</th><th>Event</th><th>IP</th><th>Details</th></tr></thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <td>{date(e.time)}</td><td>{e.username ?? <span className="muted">—</span>}</td>
              <td>{KIND_LABELS[e.kind] ?? e.kind.replace(/_/g, ' ')}</td><td>{e.ip ?? ''}</td>
              <td className="small muted">{e.detail ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {more && <button onClick={() => load(entries[entries.length - 1]?.id)}>Load older</button>}
    </section>
  );
}

function StorageTab() {
  const [st, setSt] = useState<Storage | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const [a, b, c] = await Promise.all([
        api<Storage>('GET', '/api/admin/storage'), api<Settings>('GET', '/api/admin/settings'), api<{ backups: Backup[] }>('GET', '/api/admin/backups'),
      ]);
      setSt(a); setSettings(b); setBackups(c.backups);
    } catch (e) { setError(errText(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try { setSettings(await api('PUT', '/api/admin/settings', settings)); toast('Settings saved'); } catch (err) { setError(errText(err)); }
  };
  const backupNow = async () => {
    setBusy(true);
    try { await api('POST', '/api/admin/backups'); await load(); toast('Backup created'); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };

  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      <section>
        <h2>Storage</h2>
        {st && (
          <dl className="stats" data-testid="storage">
            <div><dt>Database</dt><dd>{bytes(st.databaseBytes)}</dd></div>
            <div><dt>Drawings</dt><dd>{bytes(st.drawingsBytes)}</dd></div>
            <div><dt>Edit history</dt><dd>{bytes(st.historyBytes)}</dd></div>
            <div><dt>Saved versions</dt><dd>{bytes(st.versionsBytes)}</dd></div>
            <div><dt>Backups</dt><dd>{bytes(st.backupsBytes)}</dd></div>
            <div><dt>Free disk</dt><dd>{bytes(st.diskFreeBytes)}{st.diskTotalBytes ? ` of ${bytes(st.diskTotalBytes)}` : ''}</dd></div>
            <div><dt>Accounts</dt><dd>{st.counts.users}</dd></div>
            <div><dt>Projects</dt><dd>{st.counts.projects}</dd></div>
            <div><dt>Drawings</dt><dd>{st.counts.drawings}</dd></div>
          </dl>
        )}
      </section>
      {settings && (
        <section>
          <h2>Settings</h2>
          <form className="row wrap" onSubmit={save}>
            <label className="field">Default storage per user (MB, 0 = unlimited)
              <input type="number" min={0} value={settings.defaultQuotaMb} onChange={(e) => setSettings({ ...settings, defaultQuotaMb: Math.round(+e.target.value) })} />
            </label>
            <label className="field">Automatic backup every
              <select value={settings.backupEveryHours} onChange={(e) => setSettings({ ...settings, backupEveryHours: +e.target.value })}>
                <option value={0}>Off</option><option value={6}>6 hours</option><option value={12}>12 hours</option>
                <option value={24}>day</option><option value={168}>week</option>
              </select>
            </label>
            <label className="field">Backups to keep
              <input type="number" min={1} max={365} value={settings.backupKeep} onChange={(e) => setSettings({ ...settings, backupKeep: Math.round(+e.target.value) })} />
            </label>
            <button type="submit">Save settings</button>
          </form>
        </section>
      )}
      <section>
        <div className="row"><h2>Backups</h2><span className="spacer" /><button className="primary" disabled={busy} onClick={backupNow}>{busy ? 'Backing up…' : 'Back up now'}</button></div>
        <p className="muted small">A backup is a compressed copy of the whole database (accounts, projects, drawings and history), stored in the data folder’s <code>backups/</code>.
          Keep the server’s pepper file safe as well: without it, nobody’s password can be checked after a restore.</p>
        <table className="table" data-testid="backups">
          <thead><tr><th>Backup</th><th>Size</th><th /></tr></thead>
          <tbody>
            {backups.map((b) => (
              <tr key={b.name}>
                <td>{date(b.createdAt)}<div className="muted small">{b.name}</div></td><td>{bytes(b.bytes)}</td>
                <td>
                  <a href={`/api/admin/backups/${b.name}`} download>Download</a>{' '}
                  <button className="link danger" onClick={async () => { if (confirm('Delete this backup?')) { await api('DELETE', `/api/admin/backups/${b.name}`); await load(); } }}>Delete</button>
                </td>
              </tr>
            ))}
            {!backups.length && <tr><td colSpan={3} className="muted">No backups yet.</td></tr>}
          </tbody>
        </table>
      </section>
    </>
  );
}
