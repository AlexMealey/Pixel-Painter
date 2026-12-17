import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import { Drawing, exportPng, userHue } from '@pp/core';
import { DB, audit } from './db.js';
import { bad, requireUser, SessionUser } from './auth.js';
import { drawingAccess, roleIn, Role } from './projects.js';
import { newId, randomToken, sha256 } from './security.js';
import type { Rooms } from './sync.js';

const RANK: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 };
const COORD_MAX = 100_000;
const BODY_MAX = 2000;
const MAX_TIMELAPSE_UPDATES = 50_000;

interface CommentRow {
  id: string; drawing_id: string; thread_id: string | null; user_id: string | null; body: string; project_id: string;
}

const isInt = (n: unknown, lo: number, hi: number): n is number => Number.isInteger(n) && (n as number) >= lo && (n as number) <= hi;

/** Current document of a drawing as a Drawing (for reading metadata or rendering). */
function currentDrawing(rooms: Rooms, id: string): Drawing | null {
  const state = rooms.currentState(id);
  if (!state) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return new Drawing(doc);
}

export function registerCollab(app: FastifyInstance, db: DB, rooms: Rooms) {
  const projectRole = (req: FastifyRequest, reply: FastifyReply, projectId: string, min: Role): { me: SessionUser; role: Role } | null => {
    const me = requireUser(req, reply);
    if (!me) return null;
    const role = roleIn(db, projectId, me.id);
    if (!role) { bad(reply, 404, 'Project not found.'); return null; }
    if (RANK[role] < RANK[min]) { bad(reply, 403, min === 'owner' ? 'Only the project owner can do that.' : 'You can only view this project.'); return null; }
    return { me, role };
  };
  const drawingRole = (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, min: Role) => {
    const me = requireUser(req, reply);
    if (!me) return null;
    const a = drawingAccess(db, req.params.id, me.id);
    if (!a) { bad(reply, 404, 'Drawing not found.'); return null; }
    if (RANK[a.role] < RANK[min]) { bad(reply, 403, 'You can only view this drawing.'); return null; }
    return { me, ...a };
  };

  // ---------------------------------------------------------------- members

  app.get<{ Params: { id: string } }>('/api/projects/:id/members', async (req, reply) => {
    if (!projectRole(req, reply, req.params.id, 'viewer')) return;
    const members = db.prepare(`SELECT m.user_id AS userId, u.username, m.role, m.added_at AS addedAt FROM members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, u.username`).all(req.params.id);
    return { members };
  });

  app.post<{ Params: { id: string }; Body: { username: string; role: Role } }>('/api/projects/:id/members', async (req, reply) => {
    const p = projectRole(req, reply, req.params.id, 'owner'); if (!p) return;
    const { username, role } = req.body ?? ({} as never);
    if (role !== 'editor' && role !== 'viewer') return bad(reply, 400, 'Choose editor or viewer.');
    const u = typeof username === 'string'
      ? db.prepare('SELECT id, username, disabled FROM users WHERE username = ?').get(username.trim()) as { id: string; username: string; disabled: number } | undefined
      : undefined;
    // only people who already have an account on this server can be added
    if (!u || u.disabled) return bad(reply, 404, 'No one with that username has an account here.');
    if (roleIn(db, req.params.id, u.id)) return bad(reply, 409, `${u.username} is already in this project.`);
    db.prepare('INSERT INTO members (project_id, user_id, role, added_at) VALUES (?, ?, ?, ?)').run(req.params.id, u.id, role, Date.now());
    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(Date.now(), req.params.id);
    audit(db, 'member_added', p.me.id, req.ip, { project: req.params.id, user: u.id, role });
    return { ok: true, userId: u.id };
  });

  app.patch<{ Params: { id: string; userId: string }; Body: { role: Role } }>('/api/projects/:id/members/:userId', async (req, reply) => {
    const p = projectRole(req, reply, req.params.id, 'owner'); if (!p) return;
    const role = req.body?.role;
    if (role !== 'editor' && role !== 'viewer') return bad(reply, 400, 'Choose editor or viewer.');
    const cur = roleIn(db, req.params.id, req.params.userId);
    if (!cur) return bad(reply, 404, 'Not a member.');
    if (cur === 'owner') return bad(reply, 400, 'The owner’s role can’t be changed.');
    db.prepare('UPDATE members SET role = ? WHERE project_id = ? AND user_id = ?').run(role, req.params.id, req.params.userId);
    audit(db, 'member_role_changed', p.me.id, req.ip, { project: req.params.id, user: req.params.userId, role });
    rooms.membershipChanged(req.params.id, req.params.userId);
    return { ok: true };
  });

  /** The owner removes someone, or a member leaves. */
  app.delete<{ Params: { id: string; userId: string } }>('/api/projects/:id/members/:userId', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const leaving = req.params.userId === me.id;
    const p = projectRole(req, reply, req.params.id, leaving ? 'viewer' : 'owner'); if (!p) return;
    const cur = roleIn(db, req.params.id, req.params.userId);
    if (!cur) return { ok: true };
    if (cur === 'owner') return bad(reply, 400, 'The owner can’t leave their own project. Delete it instead.');
    db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(req.params.id, req.params.userId);
    audit(db, leaving ? 'member_left' : 'member_removed', me.id, req.ip, { project: req.params.id, user: req.params.userId });
    rooms.membershipChanged(req.params.id, req.params.userId);
    return { ok: true };
  });

  // ---------------------------------------------------------------- comments

  app.get<{ Params: { id: string } }>('/api/drawings/:id/comments', async (req, reply) => {
    if (!drawingRole(req, reply, 'viewer')) return;
    const comments = db.prepare(`SELECT c.id, c.thread_id AS threadId, c.user_id AS userId, u.username, c.ax, c.ay, c.w, c.h, c.body,
      c.created_at AS createdAt, c.edited_at AS editedAt, c.resolved_at AS resolvedAt, r.username AS resolvedBy
      FROM comments c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN users r ON r.id = c.resolved_by
      WHERE c.drawing_id = ? ORDER BY c.created_at`).all(req.params.id);
    return { comments };
  });

  /** Start a thread pinned to an area (ax, ay, w, h in absolute pixel coordinates), or reply to one. Viewers may comment. */
  app.post<{ Params: { id: string }; Body: { threadId?: string; ax?: number; ay?: number; w?: number; h?: number; body: string } }>(
    '/api/drawings/:id/comments', async (req, reply) => {
      const a = drawingRole(req, reply, 'viewer'); if (!a) return;
      const { threadId, ax, ay, w, h } = req.body ?? ({} as never);
      const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
      if (!body || body.length > BODY_MAX) return bad(reply, 400, `Comments are 1–${BODY_MAX} characters.`);
      const id = newId();
      const now = Date.now();
      if (threadId) {
        const root = db.prepare('SELECT id FROM comments WHERE id = ? AND drawing_id = ? AND thread_id IS NULL').get(threadId, req.params.id);
        if (!root) return bad(reply, 404, 'Thread not found.');
        db.prepare('INSERT INTO comments (id, drawing_id, thread_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, req.params.id, threadId, a.me.id, body, now);
        // a reply reopens a resolved thread
        db.prepare('UPDATE comments SET resolved_at = NULL, resolved_by = NULL WHERE id = ?').run(threadId);
      } else {
        if (!isInt(ax, -COORD_MAX, COORD_MAX) || !isInt(ay, -COORD_MAX, COORD_MAX) || !isInt(w, 1, 1024) || !isInt(h, 1, 1024))
          return bad(reply, 400, 'Pick an area of the drawing to comment on.');
        db.prepare('INSERT INTO comments (id, drawing_id, user_id, ax, ay, w, h, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, req.params.id, a.me.id, ax, ay, w, h, body, now);
      }
      rooms.notify(req.params.id, 'comments');
      return { id };
    });

  const commentAccess = (req: FastifyRequest<{ Params: { cid: string } }>, reply: FastifyReply) => {
    const me = requireUser(req, reply); if (!me) return null;
    const c = db.prepare('SELECT c.*, d.project_id FROM comments c JOIN drawings d ON d.id = c.drawing_id WHERE c.id = ?').get(req.params.cid) as CommentRow | undefined;
    const role = c ? roleIn(db, c.project_id, me.id) : null;
    if (!c || !role) { bad(reply, 404, 'Comment not found.'); return null; }
    return { me, c, role };
  };

  app.patch<{ Params: { cid: string }; Body: { body?: string; resolved?: boolean } }>('/api/comments/:cid', async (req, reply) => {
    const a = commentAccess(req, reply); if (!a) return;
    const { c, me, role } = a;
    if (typeof req.body?.body === 'string') {
      if (c.user_id !== me.id) return bad(reply, 403, 'You can only edit your own comments.');
      const body = req.body.body.trim();
      if (!body || body.length > BODY_MAX) return bad(reply, 400, `Comments are 1–${BODY_MAX} characters.`);
      db.prepare('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?').run(body, Date.now(), c.id);
    }
    if (typeof req.body?.resolved === 'boolean') {
      if (c.thread_id) return bad(reply, 400, 'Resolve the thread, not a reply.');
      if (c.user_id !== me.id && RANK[role] < RANK.editor) return bad(reply, 403, 'Only editors or the comment’s author can resolve it.');
      db.prepare('UPDATE comments SET resolved_at = ?, resolved_by = ? WHERE id = ?').run(req.body.resolved ? Date.now() : null, req.body.resolved ? me.id : null, c.id);
    }
    rooms.notify(c.drawing_id, 'comments');
    return { ok: true };
  });

  app.delete<{ Params: { cid: string } }>('/api/comments/:cid', async (req, reply) => {
    const a = commentAccess(req, reply); if (!a) return;
    if (a.c.user_id !== a.me.id && a.role !== 'owner') return bad(reply, 403, 'Only the author or the project owner can delete a comment.');
    db.prepare('DELETE FROM comments WHERE id = ?').run(a.c.id); // replies go with their thread
    rooms.notify(a.c.drawing_id, 'comments');
    return { ok: true };
  });

  // ---------------------------------------------------------------- heatmap & timelapse

  /**
   * Per-pixel edit activity: how often each pixel was changed and who changed it last, from the
   * edit log (optionally only one user's edits, or only since a time).
   */
  app.get<{ Params: { id: string }; Querystring: { user?: string; since?: string } }>('/api/drawings/:id/heatmap', async (req, reply) => {
    if (!drawingRole(req, reply, 'viewer')) return;
    const d = currentDrawing(rooms, req.params.id);
    if (!d || !d.initialized) return bad(reply, 404, 'Drawing not found.');
    const ox = (d.meta.get('originX') as number) ?? 0, oy = (d.meta.get('originY') as number) ?? 0;
    const w = d.width, h = d.height;
    const since = req.query.since ? +req.query.since : 0;
    const rows = db.prepare(`SELECT e.user_id, u.username, e.pixels, e.pixel_count FROM edit_log e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.drawing_id = ? AND e.server_time >= ? ${req.query.user ? 'AND e.user_id = ?' : ''} ORDER BY e.id`)
      .iterate(...[req.params.id, since, ...(req.query.user ? [req.query.user] : [])]) as Iterable<{ user_id: string | null; username: string | null; pixels: Buffer | null; pixel_count: number }>;
    const count = new Uint32Array(w * h);
    const last = new Int32Array(w * h).fill(-1);
    const users: { id: string | null; username: string; hue: number; edits: number; pixels: number }[] = [];
    const userIdx = new Map<string | null, number>();
    let skipped = 0;
    for (const r of rows) {
      let ui = userIdx.get(r.user_id);
      if (ui === undefined) {
        ui = users.length;
        userIdx.set(r.user_id, ui);
        users.push({ id: r.user_id, username: r.username ?? 'deleted user', hue: r.user_id ? userHue(r.user_id) : 0, edits: 0, pixels: 0 });
      }
      users[ui].edits++;
      users[ui].pixels += r.pixel_count;
      if (!r.pixels) { if (r.pixel_count) skipped++; continue; }
      const px = new Int16Array(r.pixels.buffer, r.pixels.byteOffset, r.pixels.byteLength >> 1);
      for (let i = 0; i < px.length; i += 2) {
        const x = px[i] - ox, y = px[i + 1] - oy;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        count[y * w + x]++;
        last[y * w + x] = ui;
      }
    }
    const cells: [number, number, number, number][] = [];
    let max = 0;
    for (let i = 0; i < count.length; i++) if (count[i]) { cells.push([i % w, (i / w) | 0, count[i], last[i]]); if (count[i] > max) max = count[i]; }
    return { width: w, height: h, max, users, cells, skipped };
  });

  /**
   * Every stored update in order, for timelapse playback:
   * [varUint n] then n × [float64 serverTime][varString username][varString tool][varUint8Array update]
   */
  app.get<{ Params: { id: string } }>('/api/drawings/:id/updates', async (req, reply) => {
    if (!drawingRole(req, reply, 'viewer')) return;
    const n = (db.prepare('SELECT COUNT(*) AS n FROM doc_updates WHERE drawing_id = ?').get(req.params.id) as { n: number }).n;
    if (n > MAX_TIMELAPSE_UPDATES) return bad(reply, 413, 'This drawing has too much history to replay.');
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, n);
    for (const r of db.prepare(`SELECT d.server_time, d.data, COALESCE(u.username, '') AS username, COALESCE(l.tool, '') AS tool FROM doc_updates d
      LEFT JOIN edit_log l ON l.id = d.log_id LEFT JOIN users u ON u.id = l.user_id WHERE d.drawing_id = ? ORDER BY d.id LIMIT ?`)
      .iterate(req.params.id, n) as Iterable<{ server_time: number; data: Buffer; username: string; tool: string }>) {
      encoding.writeFloat64(e, r.server_time);
      encoding.writeVarString(e, r.username);
      encoding.writeVarString(e, r.tool);
      encoding.writeVarUint8Array(e, new Uint8Array(r.data));
    }
    return reply.header('Content-Type', 'application/octet-stream').header('Cache-Control', 'private, no-store').send(Buffer.from(encoding.toUint8Array(e)));
  });

  // ---------------------------------------------------------------- public share links

  app.get<{ Params: { id: string } }>('/api/drawings/:id/shares', async (req, reply) => {
    if (!drawingRole(req, reply, 'editor')) return;
    const shares = db.prepare(`SELECT s.id, s.created_at AS createdAt, u.username AS createdBy, s.revoked, s.views, s.last_viewed_at AS lastViewedAt
      FROM share_links s LEFT JOIN users u ON u.id = s.created_by WHERE s.drawing_id = ? ORDER BY s.created_at DESC`).all(req.params.id);
    return { shares };
  });

  app.post<{ Params: { id: string } }>('/api/drawings/:id/shares', async (req, reply) => {
    const a = drawingRole(req, reply, 'editor'); if (!a) return;
    const token = randomToken(24);
    const id = newId();
    db.prepare('INSERT INTO share_links (id, token_hash, drawing_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, sha256(token), req.params.id, a.me.id, Date.now());
    audit(db, 'share_link_created', a.me.id, req.ip, { drawing: req.params.id, id });
    // like invite codes, the link is only shown once; the server keeps its hash
    return { id, token };
  });

  app.delete<{ Params: { sid: string } }>('/api/shares/:sid', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const s = db.prepare('SELECT drawing_id FROM share_links WHERE id = ?').get(req.params.sid) as { drawing_id: string } | undefined;
    const a = s ? drawingAccess(db, s.drawing_id, me.id) : null;
    if (!s || !a) return bad(reply, 404, 'Link not found.');
    if (RANK[a.role] < RANK.editor) return bad(reply, 403, 'Only editors can turn off links.');
    db.prepare('UPDATE share_links SET revoked = 1 WHERE id = ?').run(req.params.sid);
    audit(db, 'share_link_revoked', me.id, req.ip, { id: req.params.sid });
    return { ok: true };
  });

  const shared = (token: string) => {
    if (typeof token !== 'string' || token.length > 64) return null;
    return db.prepare(`SELECT s.id, s.drawing_id, d.name, d.updated_at FROM share_links s JOIN drawings d ON d.id = s.drawing_id
      WHERE s.token_hash = ? AND s.revoked = 0`).get(sha256(token)) as { id: string; drawing_id: string; name: string; updated_at: number } | undefined;
  };
  const publicHeaders = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex');

  /** Anyone with the link: the drawing's name and size (no account needed). */
  app.get<{ Params: { token: string } }>('/api/public/:token', async (req, reply) => {
    const s = shared(req.params.token);
    if (!s) return bad(publicHeaders(reply), 404, 'This link doesn’t work any more.');
    const d = currentDrawing(rooms, s.drawing_id);
    if (!d || !d.initialized) return bad(publicHeaders(reply), 404, 'This link doesn’t work any more.');
    db.prepare('UPDATE share_links SET views = views + 1, last_viewed_at = ? WHERE id = ?').run(Date.now(), s.id);
    publicHeaders(reply);
    return { name: d.name, width: d.width, height: d.height, updatedAt: s.updated_at, frames: d.frames().length };
  });

  app.get<{ Params: { token: string }; Querystring: { scale?: string } }>('/api/public/:token/png', async (req, reply) => {
    const s = shared(req.params.token);
    if (!s) return bad(publicHeaders(reply), 404, 'This link doesn’t work any more.');
    const d = currentDrawing(rooms, s.drawing_id);
    const frame = d?.frames()[0];
    if (!d || !frame) return bad(publicHeaders(reply), 404, 'Nothing to show.');
    const maxScale = Math.max(1, Math.floor(4096 / Math.max(d.width, d.height)));
    const scale = Math.min(maxScale, Math.max(1, Math.floor(+(req.query.scale ?? 1)) || 1));
    return publicHeaders(reply).header('Content-Type', 'image/png').send(Buffer.from(exportPng(d, frame.id, scale)));
  });
}
