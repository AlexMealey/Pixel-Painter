import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { Drawing, toHex } from '@pp/core';
import { useEditor } from '../editor/state';
import { usePresence } from '../sync/docSync';
import { useComments, threadsOf, loadComments, Thread } from '../sync/comments';
import { useSession } from '../store/session';
import { api, ApiError } from '../net/api';
import { toast } from '../editor/state';
import { Icon } from './Icon';

const hsl = (hue: number, l = 55) => `hsl(${hue} 75% ${l}%)`;
const initials = (name: string) => name.slice(0, 2).toUpperCase();
const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
};

/** Editor-wide collaboration view toggles. */
export const useCollabView = create<{ heatmap: boolean; heatMode: 'activity' | 'people'; heatUser: string }>(() => ({
  heatmap: false, heatMode: 'activity', heatUser: '',
}));

function useView() {
  const zoom = useEditor((s) => s.zoom), panX = useEditor((s) => s.panX), panY = useEditor((s) => s.panY);
  return { zoom, panX, panY };
}

// ---------------------------------------------------------------- presence

/** Other people's cursors on the canvas. */
export function PresenceLayer() {
  const peers = usePresence((s) => s.peers);
  const { zoom, panX, panY } = useView();
  return (
    <>
      {peers.filter((p) => p.cursor && p.user).map((p) => (
        <div key={p.clientId} className="peer-cursor" data-testid="peer-cursor"
          style={{ left: panX + p.cursor![0] * zoom, top: panY + p.cursor![1] * zoom, width: zoom, height: zoom, ['--peer' as string]: hsl(p.user!.hue) }}>
          <span className="peer-label">
            <i style={{ background: toHex(p.color) }} />{p.user!.name}
          </span>
        </div>
      ))}
    </>
  );
}

/** Who else has this drawing open (one badge per person). */
export function PresenceAvatars() {
  const peers = usePresence((s) => s.peers);
  const me = useSession((s) => s.user?.id);
  const people = useMemo(() => {
    const m = new Map<string, { name: string; hue: number; tool: string }>();
    for (const p of peers) if (p.user && p.user.id !== me) m.set(p.user.id, { name: p.user.name, hue: p.user.hue, tool: p.tool });
    return [...m.values()];
  }, [peers, me]);
  if (!people.length) return null;
  return (
    <div className="avatars" data-testid="presence">
      {people.slice(0, 5).map((p) => (
        <span key={p.name} className="avatar" style={{ background: hsl(p.hue, 45) }} title={`${p.name} is here${p.tool ? ` (${p.tool})` : ''}`}>{initials(p.name)}</span>
      ))}
      {people.length > 5 && <span className="avatar more">+{people.length - 5}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- comments

/** Comment areas and numbered pins on the canvas. */
export function CommentPins({ drawing }: { drawing: Drawing }) {
  const { list, draft, active, showResolved } = useComments();
  const { zoom, panX, panY } = useView();
  const threads = threadsOf(list).filter((t) => showResolved || !t.resolvedAt || t.id === active);
  const ox = drawing.originX, oy = drawing.originY;
  const box = (x: number, y: number, w: number, h: number) => ({ left: panX + x * zoom, top: panY + y * zoom, width: w * zoom, height: h * zoom });
  return (
    <>
      {threads.map((t) => (
        <div key={t.id} className={'comment-area' + (t.id === active ? ' active' : '') + (t.resolvedAt ? ' resolved' : '')} style={box(t.ax! - ox, t.ay! - oy, t.w!, t.h!)}>
          <button className="comment-pin" data-testid="comment-pin" title={`${t.username ?? '—'}: ${t.body}`}
            onClick={() => useComments.setState({ active: t.id === active ? null : t.id })}>{t.n}</button>
        </div>
      ))}
      {draft && <div className="comment-area draft" style={box(draft.x0, draft.y0, draft.x1 - draft.x0 + 1, draft.y1 - draft.y0 + 1)} />}
    </>
  );
}

export function CommentsPanel({ drawing, drawingId, canModerate, isOwner }: { drawing: Drawing; drawingId: string; canModerate: boolean; isOwner: boolean }) {
  const { list, draft, active, showResolved, error } = useComments();
  const me = useSession((s) => s.user?.id);
  const [text, setText] = useState('');
  const threads = threadsOf(list);
  const open = threads.filter((t) => !t.resolvedAt).length;
  const shown = threads.filter((t) => showResolved || !t.resolvedAt || t.id === active);
  const refs = useRef(new Map<string, HTMLLIElement>());

  useEffect(() => { void loadComments(drawingId); }, [drawingId]);
  useEffect(() => { if (active) refs.current.get(active)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [active]);

  const run = async (f: () => Promise<unknown>) => {
    try { await f(); await loadComments(drawingId); } catch (e) { toast((e as ApiError).offline ? 'Comments need a connection.' : (e as Error).message, 'error'); }
  };
  const post = () => run(async () => {
    if (!draft || !text.trim()) return;
    const r = await api<{ id: string }>('POST', `/api/drawings/${drawingId}/comments`, {
      ax: draft.x0 + drawing.originX, ay: draft.y0 + drawing.originY, w: draft.x1 - draft.x0 + 1, h: draft.y1 - draft.y0 + 1, body: text.trim(),
    });
    setText('');
    useComments.setState({ draft: null, active: r.id });
  });

  return (
    <section className="panel comments-panel" data-testid="comments-panel">
      <div className="panel-title">
        <span>Comments {open ? <span className="badge small">{open} open</span> : null}</span>
        <label className="check small"><input type="checkbox" checked={showResolved} onChange={(e) => useComments.setState({ showResolved: e.target.checked })} /> resolved</label>
      </div>
      {error && <p className="error small">{error}</p>}
      {draft ? (
        <form className="stack comment-compose" onSubmit={(e) => { e.preventDefault(); void post(); }}>
          <span className="muted small">New comment on ({draft.x0},{draft.y0}){draft.x1 !== draft.x0 || draft.y1 !== draft.y0 ? `–(${draft.x1},${draft.y1})` : ''}</span>
          <textarea autoFocus rows={3} value={text} maxLength={2000} aria-label="Comment" onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void post(); } }} />
          <div className="row"><button className="primary" type="submit" disabled={!text.trim()}>Comment</button>
            <button type="button" onClick={() => { useComments.setState({ draft: null }); setText(''); }}>Cancel</button></div>
        </form>
      ) : !threads.length && <p className="muted small">Pick the comment tool (C) and drag over the pixels you want to talk about.</p>}
      <ol className="threads">
        {shown.map((t) => (
          <li key={t.id} ref={(el) => { if (el) refs.current.set(t.id, el); else refs.current.delete(t.id); }}
            className={'thread' + (t.id === active ? ' active' : '') + (t.resolvedAt ? ' resolved' : '')}>
            <ThreadView t={t} me={me} canModerate={canModerate} isOwner={isOwner} run={run} drawingId={drawingId} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function ThreadView({ t, me, canModerate, isOwner, run, drawingId }: {
  t: Thread; me: string | undefined; canModerate: boolean; isOwner: boolean; drawingId: string; run: (f: () => Promise<unknown>) => Promise<void>;
}) {
  const [reply, setReply] = useState('');
  const activate = () => useComments.setState({ active: t.id });
  const all = [t, ...t.replies];
  return (
    <>
      <button className="thread-head link" onClick={activate}>
        <span className="pin-n">{t.n}</span>
        <span className="muted small">({t.ax},{t.ay}) {t.resolvedAt ? `· resolved by ${t.resolvedBy ?? '—'}` : ''}</span>
      </button>
      {all.map((c) => (
        <div key={c.id} className="comment">
          <div className="comment-meta"><strong>{c.username ?? 'deleted user'}</strong> <span className="muted small">{ago(c.createdAt)}{c.editedAt ? ' · edited' : ''}</span>
            {(c.userId === me || isOwner) && <button className="link small danger" onClick={() => confirm(c === t ? 'Delete this thread and its replies?' : 'Delete this reply?') &&
              run(() => api('DELETE', `/api/comments/${c.id}`))}>Delete</button>}
          </div>
          <p className="comment-body">{c.body}</p>
        </div>
      ))}
      <form className="row reply" onSubmit={(e) => { e.preventDefault(); if (reply.trim()) void run(async () => { await api('POST', `/api/drawings/${drawingId}/comments`, { threadId: t.id, body: reply.trim() }); setReply(''); }); }}>
        <input placeholder="Reply…" aria-label="Reply" value={reply} maxLength={2000} onChange={(e) => setReply(e.target.value)} onFocus={activate} />
        {(canModerate || t.userId === me) && (
          <button type="button" title={t.resolvedAt ? 'Reopen' : 'Resolve'} onClick={() => run(async () => {
            await api('PATCH', `/api/comments/${t.id}`, { resolved: !t.resolvedAt });
            if (!t.resolvedAt && useComments.getState().active === t.id) useComments.setState({ active: null });
          })}>
            {t.resolvedAt ? 'Reopen' : <><Icon name="check" size={14} /> Resolve</>}
          </button>
        )}
      </form>
    </>
  );
}

// ---------------------------------------------------------------- heatmap

interface HeatmapData {
  width: number; height: number; max: number; skipped: number;
  users: { id: string | null; username: string; hue: number; edits: number; pixels: number }[];
  cells: [number, number, number, number][];
}

/** Overlay showing how often each pixel was edited, or who edited it last. */
export function HeatmapLayer({ drawingId, drawing }: { drawingId: string; drawing: Drawing }) {
  const { heatmap, heatMode, heatUser } = useCollabView();
  const [data, setData] = useState<HeatmapData | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const ref = useRef<HTMLCanvasElement>(null);
  const { zoom, panX, panY } = useView();

  useEffect(() => {
    if (!heatmap) return;
    let off = false;
    setError('');
    api<HeatmapData>('GET', `/api/drawings/${drawingId}/heatmap${heatUser ? `?user=${encodeURIComponent(heatUser)}` : ''}`)
      .then((d) => { if (!off) setData(d); }, (e) => { if (!off) setError((e as ApiError).offline ? 'The heatmap needs a connection.' : (e as Error).message); });
    return () => { off = true; };
  }, [heatmap, heatUser, drawingId, tick]);

  useEffect(() => {
    const c = ref.current;
    if (!c || !data) return;
    c.width = data.width; c.height = data.height;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    const logMax = Math.log(data.max + 1);
    for (const [x, y, n, u] of data.cells) {
      const t = Math.log(n + 1) / logMax;
      ctx.fillStyle = heatMode === 'people' ? `hsl(${data.users[u]?.hue ?? 0} 85% 55% / 0.75)` : `hsl(${60 - 60 * t} 100% 50% / ${0.35 + 0.5 * t})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }, [data, heatMode]);

  if (!heatmap) return null;
  const users = data?.users ?? [];
  return (
    <>
      {data && <canvas ref={ref} className="heatmap" data-testid="heatmap"
        style={{ left: panX, top: panY, width: data.width * zoom, height: data.height * zoom }} />}
      <div className="heat-legend" data-testid="heat-legend">
        <div className="row">
          <strong><Icon name="heat" size={14} /> Edit heatmap</strong><span className="spacer" />
          <button className="icon-btn" aria-label="Refresh heatmap" title="Refresh" onClick={() => setTick((t) => t + 1)}>↻</button>
          <button className="icon-btn" aria-label="Close heatmap" onClick={() => useCollabView.setState({ heatmap: false })}><Icon name="close" size={14} /></button>
        </div>
        <div className="row">
          <select aria-label="Heatmap colours" value={heatMode} onChange={(e) => useCollabView.setState({ heatMode: e.target.value as 'activity' })}>
            <option value="activity">How often</option>
            <option value="people">Who edited last</option>
          </select>
          <select aria-label="Heatmap person" value={heatUser} onChange={(e) => useCollabView.setState({ heatUser: e.target.value })}>
            <option value="">Everyone</option>
            {users.filter((u) => u.id).map((u) => <option key={u.id} value={u.id!}>{u.username}</option>)}
          </select>
        </div>
        {heatMode === 'activity' ? <div className="heat-scale"><span>1</span><i /><span>{data?.max ?? ''}</span></div> : (
          <ul className="plain-list small">
            {users.map((u) => <li key={u.id ?? 'x'}><i className="swatch" style={{ background: hsl(u.hue) }} /> {u.username} <span className="muted">· {u.edits} edits</span></li>)}
          </ul>
        )}
        {!!data?.skipped && <p className="muted small">{data.skipped} large edits (e.g. big fills) aren’t shown pixel by pixel.</p>}
        {error && <p className="error small">{error}</p>}
        {data && drawing.width !== data.width && <p className="muted small">The canvas size changed: refresh.</p>}
      </div>
    </>
  );
}
