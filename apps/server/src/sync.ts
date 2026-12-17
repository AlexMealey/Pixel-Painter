import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import { MSG_SYNC, MSG_EDIT, MSG_ACK, MSG_ERROR, MSG_AWARENESS, EditMeta, ID_RE, validateUpdate } from '@pp/core';
import type { Config } from './config.js';
import { DB } from './db.js';
import { drawingAccess, DrawingRow, Role } from './projects.js';
import { events } from './events.js';

const SAVE_DELAY = 3000;
const UNLOAD_DELAY = 30_000;
const SNAPSHOT_EVERY_EDITS = 100;
const SNAPSHOT_EVERY_MS = 10 * 60_000;
const MERGE_WINDOW_MS = 10 * 60_000;

interface Conn {
  ws: WebSocket;
  userId: string;
  sessionId: string;
  role: Role;
}

/** Transaction origins on the server. */
type Origin =
  | { kind: 'edit'; conn: Conn; meta: EditMeta }
  | { kind: 'sync'; conn: Conn }
  | { kind: 'server'; tool: string; userId: string | null };

function send(ws: WebSocket, data: Uint8Array) {
  if (ws.readyState === ws.OPEN) ws.send(data);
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

  constructor(readonly id: string, private db: DB, private rooms: Rooms) {
    const row = db.prepare('SELECT state, state_upto FROM drawings WHERE id = ?').get(id) as Pick<DrawingRow, 'state' | 'state_upto'>;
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
    for (const [type, keys] of tx.changed) {
      const name = type._item ? null : findName(this.doc, type);
      if (!name || !name.startsWith('px:')) { structural = true; continue; }
      const [, l, f] = name.split(':');
      layerId ??= l; frameId ??= f;
      for (const k of keys) {
        if (k === null) continue;
        const i = k.indexOf(',');
        const x = +k.slice(0, i) - originX, y = +k.slice(i + 1) - originY;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        count++;
      }
    }
    const userId = origin.kind === 'server' ? origin.userId : origin.conn.userId;
    const meta = origin.kind === 'edit' ? origin.meta : null;
    const tool = origin.kind === 'edit' ? String(meta!.tool).slice(0, 40) : origin.kind === 'sync' ? 'sync' : origin.tool;
    const now = Date.now();
    const box = count ? [x0, y0, x1, y1] : [null, null, null, null];
    let logId: number | null = null;
    if (meta?.changeId) {
      const prev = this.db.prepare('SELECT id, x0, y0, x1, y1 FROM edit_log WHERE drawing_id = ? AND user_id = ? AND change_id = ? AND server_time > ? ORDER BY id DESC LIMIT 1')
        .get(this.id, userId, meta.changeId, now - MERGE_WINDOW_MS) as { id: number; x0: number | null; y0: number | null; x1: number | null; y1: number | null } | undefined;
      if (prev) {
        const merge = (a: number | null, b: number | null, f: (...n: number[]) => number) => (a === null ? b : b === null ? a : f(a, b));
        this.db.prepare('UPDATE edit_log SET x0 = ?, y0 = ?, x1 = ?, y1 = ?, pixel_count = pixel_count + ?, structural = MAX(structural, ?), server_time = ? WHERE id = ?')
          .run(merge(prev.x0, box[0], Math.min), merge(prev.y0, box[1], Math.min), merge(prev.x1, box[2], Math.max), merge(prev.y1, box[3], Math.max),
            count, structural ? 1 : 0, now, prev.id);
        logId = prev.id;
      }
    }
    if (logId === null) {
      const r = this.db.prepare(`INSERT INTO edit_log (drawing_id, user_id, change_id, server_time, client_time, offline, tool, layer_id, frame_id, x0, y0, x1, y1, pixel_count, structural)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(this.id, userId, meta?.changeId ?? null, now, meta?.clientTime ?? null, meta?.offline ? 1 : 0, tool,
          (meta?.layerId ?? layerId)?.slice(0, 40) ?? null, (meta?.frameId ?? frameId)?.slice(0, 40) ?? null, ...box, count, structural ? 1 : 0);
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
  }

  leave(c: Conn) {
    this.conns.delete(c);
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
    if (type === MSG_AWARENESS) return; // presence arrives in phase 3
    send(c.ws, errorMsg('bad-message', 'Unknown message type.'));
  }

  private accept(c: Conn, update: Uint8Array, maxCanvas: number): boolean {
    if (c.role === 'viewer') { send(c.ws, errorMsg('read-only', 'You can only view this drawing.')); return false; }
    const problem = validateUpdate(update, maxCanvas, this.doc);
    if (problem) { send(c.ws, errorMsg('rejected', `Change rejected: ${problem}`)); return false; }
    return true;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function findName(doc: Y.Doc, type: Y.AbstractType<any>): string | null {
  for (const [k, v] of doc.share) if (v === type) return k;
  return null;
}

export class Rooms {
  private rooms = new Map<string, Room>();
  constructor(private db: DB) {}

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

export function registerSync(app: FastifyInstance, db: DB, cfg: Config): Rooms {
  const rooms = new Rooms(db);
  events.on('session-ended', (sessionId: string) => rooms.kick((c) => c.sessionId === sessionId));
  events.on('user-sessions-ended', (userId: string, keep?: string) => rooms.kick((c) => c.userId === userId && c.sessionId !== keep));

  app.get<{ Params: { id: string } }>('/ws/doc/:id', { websocket: true }, (ws, req) => {
    const fail = (code: number, reason: string) => { ws.send(errorMsg('denied', reason)); ws.close(code, reason); };
    if (req.headers.origin !== cfg.publicOrigin) return fail(4403, 'bad origin');
    if (!req.user) return fail(4401, 'Sign in first.');
    if (!ID_RE.test(req.params.id)) return fail(4400, 'bad id');
    const access = drawingAccess(db, req.params.id, req.user.id);
    if (!access) return fail(4404, 'Drawing not found.');
    const conn: Conn = { ws, userId: req.user.id, sessionId: req.user.sessionId, role: access.role };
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
