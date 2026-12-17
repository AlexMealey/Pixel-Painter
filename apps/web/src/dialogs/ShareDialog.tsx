import { useCallback, useEffect, useState } from 'react';
import { Modal } from './Modal';
import { api, ApiError } from '../net/api';
import { useSession } from '../store/session';
import { ProjectRec, Role } from '../store/library';
import { pullLibrary } from '../sync/metaSync';
import { toast } from '../editor/state';
import { navigate } from '../router';

interface Member { userId: string; username: string; role: Role; addedAt: number }
interface ShareLink { id: string; createdAt: number; createdBy: string | null; revoked: number; views: number; lastViewedAt: number | null }

const errText = (e: unknown) => ((e as ApiError).offline ? 'You’re offline.' : (e as Error).message);
const ROLE_HELP: Record<Role, string> = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view and comment' };

/** People in a project. The owner adds existing accounts by username and sets their role. */
export function MembersPanel({ project }: { project: ProjectRec }) {
  const me = useSession((s) => s.user);
  const [members, setMembers] = useState<Member[]>([]);
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [error, setError] = useState('');
  const isOwner = project.role === 'owner';
  const load = useCallback(() => api<{ members: Member[] }>('GET', `/api/projects/${project.id}/members`).then((r) => setMembers(r.members), (e) => setError(errText(e))), [project.id]);
  useEffect(() => { void load(); }, [load]);

  const run = async (f: () => Promise<unknown>) => {
    setError('');
    try { await f(); await load(); void pullLibrary(); } catch (e) { setError(errText(e)); }
  };

  return (
    <section className="stack">
      <h3>People in “{project.name}”</h3>
      <ul className="plain-list members">
        {members.map((m) => (
          <li key={m.userId}>
            <strong>{m.username}{m.userId === me?.id ? ' (you)' : ''}</strong>
            <span className="spacer" />
            {isOwner && m.role !== 'owner' ? (
              <>
                <select aria-label={`Role for ${m.username}`} value={m.role} onChange={(e) => run(() => api('PATCH', `/api/projects/${project.id}/members/${m.userId}`, { role: e.target.value }))}>
                  <option value="editor">Can edit</option>
                  <option value="viewer">Can view and comment</option>
                </select>
                <button className="link danger" onClick={() => confirm(`Remove ${m.username} from this project?`) && run(() => api('DELETE', `/api/projects/${project.id}/members/${m.userId}`))}>Remove</button>
              </>
            ) : <span className="muted">{ROLE_HELP[m.role]}</span>}
          </li>
        ))}
      </ul>
      {isOwner ? (
        <form className="row wrap" onSubmit={(e) => { e.preventDefault(); if (username.trim()) void run(async () => { await api('POST', `/api/projects/${project.id}/members`, { username: username.trim(), role }); setUsername(''); toast(`Added ${username.trim()}`); }); }}>
          <label className="field">Username<input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" spellCheck={false} /></label>
          <label className="field">Role
            <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value="editor">Can edit</option>
              <option value="viewer">Can view and comment</option>
            </select>
          </label>
          <button type="submit" className="primary">Add</button>
        </form>
      ) : (
        <div><button className="danger" onClick={() => confirm(`Leave “${project.name}”? You’ll lose access until the owner adds you again.`) &&
          run(async () => { await api('DELETE', `/api/projects/${project.id}/members/${me!.id}`); navigate('/app'); })}>Leave project</button></div>
      )}
      <p className="muted small">You can add anyone who already has an account on this server. Changes apply immediately, including to open drawings.</p>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

/** Revocable read-only links that work without an account. */
function PublicLinks({ drawingId }: { drawingId: string }) {
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [fresh, setFresh] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(() => api<{ shares: ShareLink[] }>('GET', `/api/drawings/${drawingId}/shares`).then((r) => setLinks(r.shares), (e) => setError(errText(e))), [drawingId]);
  useEffect(() => { void load(); }, [load]);
  const create = async () => {
    try {
      const r = await api<{ token: string }>('POST', `/api/drawings/${drawingId}/shares`);
      setFresh(`${location.origin}/s/${r.token}`);
      await load();
    } catch (e) { setError(errText(e)); }
  };
  const active = links.filter((l) => !l.revoked);
  return (
    <section className="stack">
      <h3>Public link</h3>
      <p className="muted small">Anyone with a link can see this drawing (as it is now, and as it changes) without signing in. They can’t edit or comment.</p>
      {fresh && (
        <div className="invite-fresh" role="status">
          <p>Copy the link now: it won’t be shown again.</p>
          <code className="link-text" data-testid="share-link">{fresh}</code>
          <div className="row">
            <button onClick={() => navigator.clipboard.writeText(fresh).then(() => toast('Link copied'))}>Copy link</button>
            <button onClick={() => setFresh('')}>Done</button>
          </div>
        </div>
      )}
      <ul className="plain-list">
        {active.map((l) => (
          <li key={l.id}>
            <span>Link created {new Date(l.createdAt).toLocaleDateString()} by {l.createdBy ?? '—'}</span>
            <span className="muted small">{l.views} view{l.views === 1 ? '' : 's'}{l.lastViewedAt ? ` · last ${new Date(l.lastViewedAt).toLocaleString()}` : ''}</span>
            <button className="link danger" onClick={async () => { await api('DELETE', `/api/shares/${l.id}`).catch((e) => setError(errText(e))); await load(); }}>Turn off</button>
          </li>
        ))}
      </ul>
      <div><button onClick={create}>Create a public link</button></div>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

export function ShareDialog({ project, drawingId, canEdit, onClose }: { project: ProjectRec; drawingId?: string; canEdit: boolean; onClose: () => void }) {
  return (
    <Modal title="Share" onClose={onClose} wide>
      <div className="share-cols">
        <MembersPanel project={project} />
        {drawingId && canEdit && <PublicLinks drawingId={drawingId} />}
      </div>
    </Modal>
  );
}
