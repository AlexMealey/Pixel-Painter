import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import { MSG_SYNC, MSG_EDIT, MSG_ACK, MSG_ERROR, MSG_AWARENESS, MSG_NOTIFY, EditMeta, ID_RE, validateUpdate, sanitizePresence, userHue } from '@pp/core';
import type { Config } from './config.js';
import { DB } from './db.js';
import { drawingAccess, DrawingRow, Role } from './projects.js';
import { events } from './events.js';
import { Quotas, QUOTA_ERROR } from './quota.js';

const SAVE_DELAY = 3000;
const UNLOAD_DELAY = 30_000;
const SNAPSHOT_EVERY_EDITS = 100;
const SNAPSHOT_EVERY_MS = 10 * 60_000;
const MERGE_WINDOW_MS = 10 * 60_000;
/** Edits touching more pixels than this keep only their bounding box in the log (no per-pixel heatmap data). */
const MAX_LOGGED_PIXELS = 8192;
const MAX_PRESENCE_CLIENTS_PER_CONN = 4;

interface Conn {
  ws: WebSocket;
  userId: string;
  username: string;
  sessionId: string;
  role: Role;
  /** Yjs awareness client ids this connection speaks for. */
  clientIds: Set<number>;
}

interface Presence { conn: Conn; clock: number; state: string }

/** Transaction origins on the server. */
type Origin =
  | { kind: 'edit'; conn: Conn; meta: EditMeta }
  | { kind: 'sync'; conn: Conn }
  | { kind: 'server'; tool: string; userId: string | null };

function send(ws: WebSocket, data: Uint8Array) {
  if (ws.readyState === ws.OPEN) ws.send(data);
}

export function notifyMsg(kind: string, data: unknown = {}) {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG_NOTIFY);
  encoding.writeVarString(e, kind);
  encoding.writeVarString(e, JSON.stringify(data));
  return encoding.toUint8Array(e);
}

function awarenessMsg(entries: { clientId: number; clock: number; state: string }[]) {
  const inner = encoding.createEncoder();
  encoding.writeVarUint(inner, entries.length);
  for (const en of entries) {
    encoding.writeVarUint(inner, en.clientId);
    encoding.writeVarUint(inner, en.clock);
    encoding.writeVarString(inner, en.state);
  }
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG_AWARENESS);
  encoding.writeVarUint8Array(e, encoding.toUint8Array(inner));
  return encoding.toUint8Array(e);
}

function errorMsg(code: string, message: string) {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG_ERROR);
  encoding.writeVarString(e, code);
  encoding.writeVarString(e, message);
  return encoding.toUint8Array(e);
}

/** One live drawing: the authoritative Y.Doc plus its connections. */
class Room {
  readonly doc = new Y.Doc({ gc: true });
  readonly conns = new Set<Conn>();
  private saveTimer: NodeJS.Timeout | null = null;
  private unloadTimer: NodeJS.Timeout | null = null;
  private lastSnapshotAt = 0;
  private presence = new Map<number, Presence>();
  readonly projectId: string;
  readonly ownerId: string;

  constructor(readonly id: string, private db: DB, private rooms: Rooms) {
    const row = db.prepare('SELECT d.state, d.state_upto, d.project_id, p.owner_id FROM drawings d JOIN projects p ON p.id = d.project_id WHERE d.id = ?')
      .get(id) as Pick<DrawingRow, 'state' | 'state_upto' | 'project_id'> & { owner_id: string };
    this.projectId = row.project_id;
    this.ownerId = row.owner_id;
    if (row.state) Y.applyUpdate(this.doc, new Uint8Array(row.state));
    // replay anything stored after the last state save (crash safety)
    for (const u of db.prepare('SELECT data FROM doc_updates WHERE drawing_id = ? AND id > ? ORDER BY id').iterate(id, row.state_upto) as Iterable<{ data: Buffer }>)
      Y.applyUpdate(this.doc, new Uint8Array(u.data));
    const last = db.prepare('SELECT MAX(created_at) AS t FROM snapshots WHERE drawing_id = ?').get(id) as { t: number | null };
    this.lastSnapshotAt = last.t ?? 0;

    this.doc.on('afterTransaction', (tx) => this.logTransaction(tx));
    this.doc.on('update', (update: Uint8Array, origin: Origin | null, _doc: Y.Doc, tx: Y.Transaction) => {
      const logId = (tx.meta.get('logId') as number | undefined) ?? null;
      const r = this.db.prepare('INSERT INTO doc_updates (drawing_id, log_id, server_time, data) VALUES (?, ?, ?, ?)')
        .run(this.id, logId, Date.now(), Buffer.from(update));
      tx.meta.set('updateId', r.lastInsertRowid);
      this.broadcast(update, origin && origin.kind !== 'server' ? origin.conn : null);
      this.scheduleSave();
    });
  }

  send(msg: Uint8Array, except: Conn | null = null) {
    for (const c of this.conns) if (c !== except) send(c.ws, msg);
  }

  private broadcast(update: Uint8Array, except: Conn | null) {
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MSG_SYNC);
    syncProtocol.writeUpdate(e, update);
    const msg = encoding.toUint8Array(e);
    for (const c of this.conns) if (c !== except) send(c.ws, msg);
  }

  /** Record who changed what: one edit-log row per stroke/operation, with the affected area. */
  private logTransaction(tx: Y.Transaction) {
    const origin = tx.origin as Origin | null;
    if (!origin || tx.changed.size === 0) return;
    const originX = (this.doc.getMap('meta').get('originX') as number) ?? 0;
    const originY = (this.doc.getMap('meta').get('originY') as number) ?? 0;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, count = 0, structural = false;
    let layerId: string | null = null, frameId: string | null = null;
    const pixels: number[] = [];
    for (const [type, keys] of tx.changed) {
      const name = type._item ? null : findName(this.doc, type);
      if (!name || !name.startsWith('px:')) { structural = true; continue; }
      const [, l, f] = name.split(':');
      layerId ??= l; frameId ??= f;
      for (const k of keys) {
        if (k === null) continue;
        const i = k.indexOf(',');
        const ax = +k.slice(0, i), ay = +k.slice(i + 1);
        if (pixels.length < MAX_LOGGED_PIXELS * 2) pixels.push(ax, ay);
        const x = ax - originX, y = ay - originY;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        count++;
      }
    }
    const userId = origin.kind === 'server' ? origin.userId : origin.conn.userId;
    const meta = origin.kind === 'edit' ? origin.meta : null;
    const tool = origin.kind === 'edit' ? String(meta!.tool).slice(0, 40) : origin.kind === 'sync' ? 'sync' : origin.tool;
    const now = Date.now();
    const box = count ? [x0, y0, x1, y1] : [null, null, null, null];
    const pxBlob = count && count <= MAX_LOGGED_PIXELS ? Buffer.from(new Int16Array(pixels).buffer) : null;
    let logId: number | null = null;
    if (meta?.changeId) {
      const prev = this.db.prepare('SELECT id, x0, y0, x1, y1, pixels, pixel_count FROM edit_log WHERE drawing_id = ? AND user_id = ? AND change_id = ? AND server_time > ? ORDER BY id DESC LIMIT 1')
        .get(this.id, userId, meta.changeId, now - MERGE_WINDOW_MS) as
        { id: number; x0: number | null; y0: number | null; x1: number | null; y1: number | null; pixels: Buffer | null; pixel_count: number } | undefined;
      if (prev) {
        const merge = (a: number | null, b: number | null, f: (...n: number[]) => number) => (a === null ? b : b === null ? a : f(a, b));
        // keep per-pixel data only while the whole change stays small enough
        const mergedPx = (prev.pixels || !prev.pixel_count) && (prev.pixel_count + count) <= MAX_LOGGED_PIXELS
          ? Buffer.concat([prev.pixels ?? Buffer.alloc(0), pxBlob ?? Buffer.alloc(0)]) : null;
        this.db.prepare('UPDATE edit_log SET x0 = ?, y0 = ?, x1 = ?, y1 = ?, pixel_count = pixel_count + ?, structural = MAX(structural, ?), server_time = ?, pixels = ? WHERE id = ?')
          .run(merge(prev.x0, box[0], Math.min), merge(prev.y0, box[1], Math.min), merge(prev.x1, box[2], Math.max), merge(prev.y1, box[3], Math.max),
            count, structural ? 1 : 0, now, mergedPx && mergedPx.length ? mergedPx : null, prev.id);
        logId = prev.id;
      }
    }
    if (logId === null) {
      const r = this.db.prepare(`INSERT INTO edit_log (drawing_id, user_id, change_id, server_time, client_time, offline, tool, layer_id, frame_id, x0, y0, x1, y1, pixel_count, structural, pixels)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(this.id, userId, meta?.changeId ?? null, now, meta?.clientTime ?? null, meta?.offline ? 1 : 0, tool,
          (meta?.layerId ?? layerId)?.slice(0, 40) ?? null, (meta?.frameId ?? frameId)?.slice(0, 40) ?? null, ...box, count, structural ? 1 : 0, pxBlob);
      logId = Number(r.lastInsertRowid);
      this.db.prepare('UPDATE drawings SET edits_since_snapshot = edits_since_snapshot + 1, updated_at = ? WHERE id = ?').run(now, this.id);
    }
    tx.meta.set('logId', logId);
    this.maybeSnapshot();
  }

  private maybeSnapshot() {
    const { edits_since_snapshot: n } = this.db.prepare('SELECT edits_since_snapshot FROM drawings WHERE id = ?').get(this.id) as { edits_since_snapshot: number };
    if (n >= SNAPSHOT_EVERY_EDITS || (n > 0 && Date.now() - this.lastSnapshotAt > SNAPSHOT_EVERY_MS)) this.snapshot(null, null);
  }

  snapshot(userId: string | null, label: string | null): number {
    const upto = (this.db.prepare('SELECT MAX(id) AS id FROM edit_log WHERE drawing_id = ?').get(this.id) as { id: number | null }).id;
    const r = this.db.prepare('INSERT INTO snapshots (drawing_id, created_at, created_by, label, upto_log_id, state) VALUES (?, ?, ?, ?, ?, ?)')
      .run(this.id, Date.now(), userId, label, upto, Buffer.from(Y.encodeStateAsUpdate(this.doc)));
    this.db.prepare('UPDATE drawings SET edits_since_snapshot = 0 WHERE id = ?').run(this.id);
    this.lastSnapshotAt = Date.now();
    return Number(r.lastInsertRowid);
  }

  /** Make the live document equal a snapshot, as one new (logged, undoable-by-restoring) edit. */
  restore(state: Uint8Array, userId: string) {
    const target = new Y.Doc();
    Y.applyUpdate(target, state);
    const names = new Set([...this.doc.share.keys(), ...target.share.keys()]);
    this.doc.transact(() => {
      for (const name of names) {
        const live = this.doc.getMap<unknown>(name);
        const want = target.getMap<unknown>(name);
        for (const k of [...live.keys()]) if (!want.has(k)) live.delete(k);
        want.forEach((v, k) => {
          const cur = live.get(k);
          if (v instanceof Y.Map) {
            const json = v.toJSON();
            if (!(cur instanceof Y.Map) || JSON.stringify(cur.toJSON()) !== JSON.stringify(json)) {
              const m = new Y.Map<unknown>();
              for (const [mk, mv] of Object.entries(json)) m.set(mk, mv);
              live.set(k, m);
            }
          } else if (cur !== v) live.set(k, v);
        });
      }
    }, { kind: 'server', tool: 'restore', userId } satisfies Origin);
  }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.save(); }, SAVE_DELAY);
  }

  save() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const upto = (this.db.prepare('SELECT MAX(id) AS id FROM doc_updates WHERE drawing_id = ?').get(this.id) as { id: number | null }).id ?? 0;
    const meta = this.doc.getMap('meta');
    this.db.prepare('UPDATE drawings SET state = ?, state_upto = ?, width = COALESCE(?, width), height = COALESCE(?, height) WHERE id = ?')
      .run(Buffer.from(Y.encodeStateAsUpdate(this.doc)), upto, (meta.get('width') as number) ?? null, (meta.get('height') as number) ?? null, this.id);
  }

  join(c: Conn) {
    if (this.unloadTimer) { clearTimeout(this.unloadTimer); this.unloadTimer = null; }
    this.conns.add(c);
    // server starts the handshake: send our state vector (step 1) and our full state (step 2)
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MSG_SYNC);
    syncProtocol.writeSyncStep1(e, this.doc);
    send(c.ws, encoding.toUint8Array(e));
    // who else is here
    if (this.presence.size)
      send(c.ws, awarenessMsg([...this.presence].map(([clientId, p]) => ({ clientId, clock: p.clock, state: p.state }))));
  }

  leave(c: Conn) {
    this.conns.delete(c);
    this.dropPresence(c);
    if (this.conns.size === 0 && !this.unloadTimer)
      this.unloadTimer = setTimeout(() => this.rooms.unload(this.id), UNLOAD_DELAY);
  }

  handle(c: Conn, data: Uint8Array, maxCanvas: number) {
    const dec = decoding.createDecoder(data);
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      const sub = decoding.readVarUint(dec);
      if (sub === syncProtocol.messageYjsSyncStep1) {
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, MSG_SYNC);
        syncProtocol.writeSyncStep2(e, this.doc, decoding.readVarUint8Array(dec));
        send(c.ws, encoding.toUint8Array(e));
        return;
      }
      const update = decoding.readVarUint8Array(dec);
      if (!this.accept(c, update, maxCanvas)) return;
      Y.applyUpdate(this.doc, update, { kind: 'sync', conn: c } satisfies Origin);
      return;
    }
    if (type === MSG_EDIT) {
      let meta: EditMeta;
      try { meta = JSON.parse(decoding.readVarString(dec)); } catch { return send(c.ws, errorMsg('bad-message', 'Unreadable edit.')); }
      const update = decoding.readVarUint8Array(dec);
      if (typeof meta?.seq !== 'number' || typeof meta.changeId !== 'string' || meta.changeId.length > 40) return send(c.ws, errorMsg('bad-message', 'Bad edit metadata.'));
      if (this.accept(c, update, maxCanvas)) {
        Y.applyUpdate(this.doc, update, { kind: 'edit', conn: c, meta } satisfies Origin);
      }
      // acknowledge even rejected/duplicate edits so the client's outbox can't get stuck on them
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MSG_ACK);
      encoding.writeVarUint(e, meta.seq);
      send(c.ws, encoding.toUint8Array(e));
      return;
    }
    if (type === MSG_AWARENESS) return this.handlePresence(c, decoding.readVarUint8Array(dec));
    send(c.ws, errorMsg('bad-message', 'Unknown message type.'));
  }

  /**
   * Relay presence. Each awareness client id belongs to the first connection that uses it, and the
   * server replaces the claimed identity with the real one, so nobody can show up as someone else.
   */
  private handlePresence(c: Conn, update: Uint8Array) {
    const dec = decoding.createDecoder(update);
    const n = decoding.readVarUint(dec);
    const out: { clientId: number; clock: number; state: string }[] = [];
    for (let i = 0; i < Math.min(n, 16); i++) {
      const clientId = decoding.readVarUint(dec);
      const clock = decoding.readVarUint(dec);
      let raw: unknown;
      try { raw = JSON.parse(decoding.readVarString(dec)); } catch { return; }
      const owner = this.presence.get(clientId);
      if (owner && owner.conn !== c) continue;
      if (!owner && !c.clientIds.has(clientId) && c.clientIds.size >= MAX_PRESENCE_CLIENTS_PER_CONN) continue;
      if (owner && clock < owner.clock) continue;
      c.clientIds.add(clientId);
      const clean = raw === null ? null : sanitizePresence(raw);
      if (clean === null) {
        this.presence.delete(clientId);
        out.push({ clientId, clock, state: 'null' });
      } else {
        const state = JSON.stringify({ ...clean, user: { id: c.userId, name: c.username, hue: userHue(c.userId) } });
        this.presence.set(clientId, { conn: c, clock, state });
        out.push({ clientId, clock, state });
      }
    }
    if (out.length) this.send(awarenessMsg(out), c);
  }

  private dropPresence(c: Conn) {
    const gone: { clientId: number; clock: number; state: string }[] = [];
    for (const id of c.clientIds) {
      const p = this.presence.get(id);
      if (p?.conn !== c) continue;
      this.presence.delete(id);
      gone.push({ clientId: id, clock: p.clock + 1, state: 'null' });
    }
    if (gone.length) this.send(awarenessMsg(gone));
  }

  private accept(c: Conn, update: Uint8Array, maxCanvas: number): boolean {
    if (isEmptyUpdate(update)) return false; // e.g. a viewer's sync reply with nothing new: nothing to refuse
    if (c.role === 'viewer') { send(c.ws, errorMsg('read-only', 'You can only view this drawing.')); return false; }
    if (this.rooms.quotas.over(this.ownerId)) { send(c.ws, errorMsg('quota', QUOTA_ERROR)); return false; }
    const problem = validateUpdate(update, maxCanvas, this.doc);
    if (problem) { send(c.ws, errorMsg('rejected', `Change rejected: ${problem}`)); return false; }
    return true;
  }
}

function isEmptyUpdate(update: Uint8Array): boolean {
  try {
    const d = Y.decodeUpdate(update);
    return d.structs.length === 0 && d.ds.clients.size === 0;
  } catch {
    return false;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function findName(doc: Y.Doc, type: Y.AbstractType<any>): string | null {
  for (const [k, v] of doc.share) if (v === type) return k;
  return null;
}

export class Rooms {
  private rooms = new Map<string, Room>();
  constructor(private db: DB, readonly quotas: Quotas) {}

  /** The drawing's current document state (from the live room when it is open). */
  currentState(id: string): Uint8Array | null {
    const live = this.rooms.get(id);
    if (live) return Y.encodeStateAsUpdate(live.doc);
    const row = this.db.prepare('SELECT state, state_upto FROM drawings WHERE id = ?').get(id) as Pick<DrawingRow, 'state' | 'state_upto'> | undefined;
    if (!row) return null;
    const doc = new Y.Doc();
    if (row.state) Y.applyUpdate(doc, new Uint8Array(row.state));
    for (const u of this.db.prepare('SELECT data FROM doc_updates WHERE drawing_id = ? AND id > ? ORDER BY id').iterate(id, row.state_upto) as Iterable<{ data: Buffer }>)
      Y.applyUpdate(doc, new Uint8Array(u.data));
    const out = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    return out;
  }

  /** Tell everyone with the drawing open that something changed (e.g. comments). */
  notify(drawingId: string, kind: string, data: unknown = {}) {
    this.rooms.get(drawingId)?.send(notifyMsg(kind, data));
  }

  /** A user's role in a project changed (or they were removed): update or close their open sockets. */
  membershipChanged(projectId: string, userId: string) {
    for (const r of this.rooms.values()) {
      if (r.projectId !== projectId) continue;
      for (const c of r.conns) {
        if (c.userId !== userId) continue;
        const a = drawingAccess(this.db, r.id, userId);
        if (!a) { send(c.ws, errorMsg('removed', 'You no longer have access to this project.')); c.ws.close(4410, 'access removed'); continue; }
        c.role = a.role;
        send(c.ws, notifyMsg('access', { role: a.role }));
      }
    }
  }

  get(id: string): Room {
    let r = this.rooms.get(id);
    if (!r) { r = new Room(id, this.db, this); this.rooms.set(id, r); }
    return r;
  }

  unload(id: string) {
    const r = this.rooms.get(id);
    if (!r || r.conns.size) return;
    r.save();
    r.doc.destroy();
    this.rooms.delete(id);
  }

  close(id: string, reason: string) {
    const r = this.rooms.get(id);
    if (!r) return;
    for (const c of r.conns) { send(c.ws, errorMsg(reason, 'This drawing was removed.')); c.ws.close(4404, reason); }
    r.doc.destroy();
    this.rooms.delete(id);
  }

  async snapshot(id: string, userId: string, label: string) {
    return this.get(id).snapshot(userId, label);
  }

  async restore(id: string, snapshotId: number, userId: string) {
    const s = this.db.prepare('SELECT state FROM snapshots WHERE id = ? AND drawing_id = ?').get(snapshotId, id) as { state: Buffer } | undefined;
    if (!s) return false;
    const room = this.get(id);
    room.restore(new Uint8Array(s.state), userId);
    if (room.conns.size === 0) this.unload(id);
    return true;
  }

  /** Close sockets of an ended session (or all of a user's sessions except one). */
  kick(match: (c: Conn) => boolean) {
    for (const r of this.rooms.values()) for (const c of r.conns) if (match(c)) c.ws.close(4401, 'signed out');
  }

  saveAll() {
    for (const r of this.rooms.values()) r.save();
  }
}

export function registerSync(app: FastifyInstance, db: DB, cfg: Config, quotas: Quotas): Rooms {
  const rooms = new Rooms(db, quotas);
  events.on('session-ended', (sessionId: string) => rooms.kick((c) => c.sessionId === sessionId));
  events.on('user-sessions-ended', (userId: string, keep?: string) => rooms.kick((c) => c.userId === userId && c.sessionId !== keep));

  app.get<{ Params: { id: string } }>('/ws/doc/:id', { websocket: true }, (ws, req) => {
    const fail = (code: number, reason: string) => { ws.send(errorMsg('denied', reason)); ws.close(code, reason); };
    if (req.headers.origin !== cfg.publicOrigin) return fail(4403, 'bad origin');
    if (!req.user) return fail(4401, 'Sign in first.');
    if (!ID_RE.test(req.params.id)) return fail(4400, 'bad id');
    const access = drawingAccess(db, req.params.id, req.user.id);
    if (!access) return fail(4404, 'Drawing not found.');
    const conn: Conn = { ws, userId: req.user.id, username: req.user.username, sessionId: req.user.sessionId, role: access.role, clientIds: new Set() };
    const room = rooms.get(req.params.id);
    room.join(conn);
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (!isBinary) return;
      try {
        room.handle(conn, new Uint8Array(data.buffer, data.byteOffset, data.byteLength), cfg.maxCanvas);
      } catch (e) {
        req.log.warn({ err: e }, 'bad sync message');
        send(ws, errorMsg('bad-message', 'Could not process message.'));
      }
    });
    ws.on('close', () => room.leave(conn));
  });

  return rooms;
}
