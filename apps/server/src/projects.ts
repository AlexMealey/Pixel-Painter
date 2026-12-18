import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import * as Y from 'yjs';
import { Drawing, ID_RE, encodePng, flatten } from '@pp/core';
import type { Config } from './config.js';
import { DB, audit } from './db.js';
import { bad, requireUser } from './auth.js';
import type { Rooms } from './sync.js';
import { QUOTA_ERROR } from './quota.js';

export type Role = 'owner' | 'editor' | 'viewer';
const RANK: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 };

export function roleIn(db: DB, projectId: string, userId: string): Role | null {
  const r = db.prepare('SELECT role FROM members WHERE project_id = ? AND user_id = ?').get(projectId, userId) as { role: Role } | undefined;
  return r?.role ?? null;
}

export interface DrawingRow {
  id: string; project_id: string; folder_id: string | null; name: string; width: number; height: number;
  created_at: number; updated_at: number; state: Buffer | null; state_upto: number; edits_since_snapshot: number;
}

export function drawingAccess(db: DB, drawingId: string, userId: string): { drawing: DrawingRow; role: Role } | null {
  const d = db.prepare('SELECT * FROM drawings WHERE id = ?').get(drawingId) as DrawingRow | undefined;
  if (!d) return null;
  const role = roleIn(db, d.project_id, userId);
  return role ? { drawing: d, role } : null;
}

const NAME_MAX = 120;
const SETTINGS_MAX = 128 * 1024;
const okName = (n: unknown): n is string => typeof n === 'string' && n.trim().length > 0 && n.length <= NAME_MAX;

export function registerProjects(app: FastifyInstance, db: DB, cfg: Config, rooms: Rooms) {
  const need = (req: FastifyRequest, reply: FastifyReply, projectId: string, min: Role): Role | null => {
    const me = requireUser(req, reply);
    if (!me) return null;
    const role = roleIn(db, projectId, me.id);
    if (!role) { bad(reply, 404, 'Project not found.'); return null; }
    if (RANK[role] < RANK[min]) { bad(reply, 403, min === 'owner' ? 'Only the project owner can do that.' : 'You can only view this project.'); return null; }
    return role;
  };

  /** Everything the signed-in user can see, for the client to mirror. */
  app.get('/api/library', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const projects = (db.prepare(`SELECT p.id, p.name, p.owner_id AS ownerId, u.username AS ownerName, m.role, p.updated_at AS updatedAt, p.settings
      FROM projects p JOIN members m ON m.project_id = p.id AND m.user_id = ? JOIN users u ON u.id = p.owner_id`).all(me.id) as { settings: string | null }[])
      .map((p) => ({ ...p, settings: p.settings ? JSON.parse(p.settings) : null }));
    const folders = db.prepare(`SELECT f.id, f.project_id AS projectId, f.parent_id AS parentId, f.name, f.updated_at AS updatedAt
      FROM folders f JOIN members m ON m.project_id = f.project_id AND m.user_id = ?`).all(me.id);
    const drawings = db.prepare(`SELECT d.id, d.project_id AS projectId, d.folder_id AS folderId, d.name, d.width, d.height, d.updated_at AS updatedAt,
      d.thumb IS NOT NULL AS hasThumb, d.template FROM drawings d JOIN members m ON m.project_id = d.project_id AND m.user_id = ?`).all(me.id);
    return { projects, folders, drawings };
  });

  // ---------------------------------------------------------------- projects

  app.put<{ Params: { id: string }; Body: { name: string } }>('/api/projects/:id', async (req, reply) => {
    const me = requireUser(req, reply); if (!me) return;
    const { id } = req.params;
    if (!ID_RE.test(id) || !okName(req.body?.name)) return bad(reply, 400, 'Bad project id or name.');
    const exists = db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(id) as { owner_id: string } | undefined;
    const now = Date.now();
    if (!exists) {
      db.transaction(() => {
        db.prepare('INSERT INTO projects (id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, req.body.name, me.id, now, now);
        db.prepare("INSERT INTO members (project_id, user_id, role, added_at) VALUES (?, ?, 'owner', ?)").run(id, me.id, now);
      })();
      audit(db, 'project_created', me.id, req.ip, { id });
      return { ok: true, created: true };
    }
    if (!need(req, reply, id, 'owner')) return;
    db.prepare('UPDATE projects SET name = ?, updated_at = ? WHERE id = ?').run(req.body.name, now, id);
    return { ok: true };
  });

  /** Shared project settings (resource pack options and texture paths). Editors may change them. */
  app.put<{ Params: { id: string }; Body: { settings: unknown } }>('/api/projects/:id/settings', async (req, reply) => {
    const s = req.body?.settings;
    if (typeof s !== 'object' || s === null || Array.isArray(s)) return bad(reply, 400, 'Settings must be an object.');
    const json = JSON.stringify(s);
    if (json.length > SETTINGS_MAX) return bad(reply, 413, 'Project settings are too large.');
    if (!need(req, reply, req.params.id, 'editor')) return;
    db.prepare('UPDATE projects SET settings = ?, updated_at = ? WHERE id = ?').run(json, Date.now(), req.params.id);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (req, reply) => {
    if (!need(req, reply, req.params.id, 'owner')) return;
    const ids = (db.prepare('SELECT id FROM drawings WHERE project_id = ?').all(req.params.id) as { id: string }[]).map((r) => r.id);
    for (const id of ids) rooms.close(id, 'deleted');
    db.prepare('DELETE FROM projects WHERE id = ?').run(req.params.id);
    audit(db, 'project_deleted', req.user!.id, req.ip, { id: req.params.id });
    return { ok: true };
  });

  // ---------------------------------------------------------------- folders

  app.put<{ Params: { id: string }; Body: { projectId: string; parentId: string | null; name: string } }>('/api/folders/:id', async (req, reply) => {
    const { id } = req.params;
    const { projectId, parentId, name } = req.body ?? ({} as never);
    if (!ID_RE.test(id) || typeof projectId !== 'string' || !okName(name) || (parentId !== null && (typeof parentId !== 'string' || !ID_RE.test(parentId))))
      return bad(reply, 400, 'Bad folder.');
    if (!need(req, reply, projectId, 'editor')) return;
    const existing = db.prepare('SELECT project_id FROM folders WHERE id = ?').get(id) as { project_id: string } | undefined;
    if (existing && existing.project_id !== projectId) return bad(reply, 400, 'Folders cannot move between projects.');
    if (parentId) {
      // the parent must be in the same project and must not be this folder or below it
      const folders = db.prepare('SELECT id, parent_id FROM folders WHERE project_id = ?').all(projectId) as { id: string; parent_id: string | null }[];
      const byId = new Map(folders.map((f) => [f.id, f.parent_id]));
      if (!byId.has(parentId)) return bad(reply, 400, 'Parent folder not found.');
      for (let p: string | null | undefined = parentId; p; p = byId.get(p)) if (p === id) return bad(reply, 400, 'A folder cannot go inside itself.');
    }
    db.prepare(`INSERT INTO folders (id, project_id, parent_id, name, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET parent_id = excluded.parent_id, name = excluded.name, updated_at = excluded.updated_at`)
      .run(id, projectId, parentId, name, Date.now());
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/folders/:id', async (req, reply) => {
    const f = db.prepare('SELECT * FROM folders WHERE id = ?').get(req.params.id) as { id: string; project_id: string; parent_id: string | null } | undefined;
    if (!f) return { ok: true };
    if (!need(req, reply, f.project_id, 'editor')) return;
    db.transaction(() => {
      db.prepare('UPDATE drawings SET folder_id = ? WHERE folder_id = ?').run(f.parent_id, f.id);
      db.prepare('UPDATE folders SET parent_id = ? WHERE parent_id = ?').run(f.parent_id, f.id);
      db.prepare('DELETE FROM folders WHERE id = ?').run(f.id);
    })();
    return { ok: true };
  });

  // ---------------------------------------------------------------- drawings

  app.put<{ Params: { id: string }; Body: { projectId: string; folderId: string | null; name: string; width: number; height: number; template?: boolean } }>(
    '/api/drawings/:id', async (req, reply) => {
      const { id } = req.params;
      const { projectId, folderId, name, width, height, template } = req.body ?? ({} as never);
      if (template !== undefined && typeof template !== 'boolean') return bad(reply, 400, 'Bad drawing.');
      const dimsOk = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= cfg.maxCanvas;
      if (!ID_RE.test(id) || typeof projectId !== 'string' || !okName(name) || !dimsOk(width) || !dimsOk(height) ||
        (folderId !== null && (typeof folderId !== 'string' || !ID_RE.test(folderId))))
        return bad(reply, 400, 'Bad drawing.');
      if (!need(req, reply, projectId, 'editor')) return;
      const existing = db.prepare('SELECT project_id FROM drawings WHERE id = ?').get(id) as { project_id: string } | undefined;
      if (existing && existing.project_id !== projectId) return bad(reply, 400, 'Drawings cannot move between projects.');
      if (folderId && !db.prepare('SELECT 1 FROM folders WHERE id = ? AND project_id = ?').get(folderId, projectId)) return bad(reply, 400, 'Folder not found.');
      if (!existing) {
        const owner = (db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(projectId) as { owner_id: string }).owner_id;
        if (rooms.quotas.over(owner)) return bad(reply, 507, QUOTA_ERROR);
      }
      const now = Date.now();
      const tpl = template === undefined ? null : template ? 1 : 0; // left out: keep the current flag
      db.prepare(`INSERT INTO drawings (id, project_id, folder_id, name, width, height, created_by, created_at, updated_at, template)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, 0))
        ON CONFLICT(id) DO UPDATE SET folder_id = excluded.folder_id, name = excluded.name, width = excluded.width, height = excluded.height,
          updated_at = excluded.updated_at, template = COALESCE(?, template)`)
        .run(id, projectId, folderId, name, width, height, req.user!.id, now, now, tpl, tpl);
      db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, projectId);
      return { ok: true, created: !existing };
    });

  const access = (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, min: Role) => {
    const me = requireUser(req, reply);
    if (!me) return null;
    const a = drawingAccess(db, req.params.id, me.id);
    if (!a) { bad(reply, 404, 'Drawing not found.'); return null; }
    if (RANK[a.role] < RANK[min]) { bad(reply, 403, 'You can only view this drawing.'); return null; }
    return a;
  };

  app.delete<{ Params: { id: string } }>('/api/drawings/:id', async (req, reply) => {
    if (!access(req, reply, 'editor')) return;
    rooms.close(req.params.id, 'deleted');
    db.prepare('DELETE FROM drawings WHERE id = ?').run(req.params.id);
    audit(db, 'drawing_deleted', req.user!.id, req.ip, { id: req.params.id });
    return { ok: true };
  });

  app.addContentTypeParser('image/png', { parseAs: 'buffer', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));

  app.put<{ Params: { id: string }; Body: Buffer }>('/api/drawings/:id/thumb', async (req, reply) => {
    if (!access(req, reply, 'editor')) return;
    const b = req.body;
    if (!Buffer.isBuffer(b) || b.length < 8 || b.readUInt32BE(0) !== 0x89504e47) return bad(reply, 400, 'Thumbnails must be PNG.');
    db.prepare('UPDATE drawings SET thumb = ? WHERE id = ?').run(b, req.params.id);
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/drawings/:id/thumb', async (req, reply) => {
    const a = access(req, reply, 'viewer'); if (!a) return;
    const row = db.prepare('SELECT thumb FROM drawings WHERE id = ?').get(req.params.id) as { thumb: Buffer | null };
    if (!row.thumb) return bad(reply, 404, 'No thumbnail yet.');
    return reply.header('Content-Type', 'image/png').header('Cache-Control', 'private, no-cache').send(row.thumb);
  });

  /** The whole document (a Yjs update), for exporting drawings this device hasn't downloaded. */
  app.get<{ Params: { id: string } }>('/api/drawings/:id/state', async (req, reply) => {
    if (!access(req, reply, 'viewer')) return;
    const state = rooms.currentState(req.params.id);
    if (!state) return bad(reply, 404, 'Drawing not found.');
    return reply.header('Content-Type', 'application/octet-stream').header('Cache-Control', 'private, no-store').send(Buffer.from(state));
  });

  // ---------------------------------------------------------------- edit log & snapshots

  app.get<{ Params: { id: string }; Querystring: { before?: string; limit?: string } }>('/api/drawings/:id/log', async (req, reply) => {
    if (!access(req, reply, 'viewer')) return;
    const before = req.query.before ? +req.query.before : Number.MAX_SAFE_INTEGER;
    const limit = Math.min(200, Math.max(1, +(req.query.limit ?? 50)));
    const entries = db.prepare(`SELECT e.id, e.server_time AS serverTime, e.client_time AS clientTime, e.offline, e.tool, e.layer_id AS layerId,
      e.frame_id AS frameId, e.x0, e.y0, e.x1, e.y1, e.pixel_count AS pixelCount, e.structural, u.username
      FROM edit_log e LEFT JOIN users u ON u.id = e.user_id WHERE e.drawing_id = ? AND e.id < ? ORDER BY e.id DESC LIMIT ?`)
      .all(req.params.id, before, limit);
    return { entries };
  });

  app.get<{ Params: { id: string } }>('/api/drawings/:id/snapshots', async (req, reply) => {
    if (!access(req, reply, 'viewer')) return;
    const snapshots = db.prepare(`SELECT s.id, s.created_at AS createdAt, s.label, s.upto_log_id AS uptoLogId, u.username
      FROM snapshots s LEFT JOIN users u ON u.id = s.created_by WHERE s.drawing_id = ? ORDER BY s.id DESC LIMIT 200`).all(req.params.id);
    return { snapshots };
  });

  app.post<{ Params: { id: string }; Body: { label?: string } }>('/api/drawings/:id/snapshots', async (req, reply) => {
    const a = access(req, reply, 'editor'); if (!a) return;
    const owner = (db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(a.drawing.project_id) as { owner_id: string }).owner_id;
    if (rooms.quotas.over(owner)) return bad(reply, 507, QUOTA_ERROR);
    const label = typeof req.body?.label === 'string' ? req.body.label.slice(0, 80) : null;
    const id = await rooms.snapshot(req.params.id, req.user!.id, label || 'Saved version');
    return { id };
  });

  app.get<{ Params: { id: string; sid: string } }>('/api/drawings/:id/snapshots/:sid/png', async (req, reply) => {
    if (!access(req, reply, 'viewer')) return;
    const s = db.prepare('SELECT state FROM snapshots WHERE id = ? AND drawing_id = ?').get(+req.params.sid, req.params.id) as { state: Buffer } | undefined;
    if (!s) return bad(reply, 404, 'Version not found.');
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(s.state));
    const d = new Drawing(doc);
    const frame = d.frames()[0];
    if (!frame) return bad(reply, 404, 'Empty version.');
    return reply.header('Content-Type', 'image/png').header('Cache-Control', 'private, max-age=86400').send(Buffer.from(encodePng(flatten(d, frame.id))));
  });

  app.post<{ Params: { id: string; sid: string } }>('/api/drawings/:id/snapshots/:sid/restore', async (req, reply) => {
    if (!access(req, reply, 'editor')) return;
    const ok = await rooms.restore(req.params.id, +req.params.sid, req.user!.id);
    if (!ok) return bad(reply, 404, 'Version not found.');
    audit(db, 'snapshot_restored', req.user!.id, req.ip, { drawing: req.params.id, snapshot: +req.params.sid });
    return { ok: true };
  });
}
