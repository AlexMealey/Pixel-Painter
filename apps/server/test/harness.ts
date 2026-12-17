import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { MSG_SYNC, MSG_EDIT, MSG_ACK, MSG_ERROR, MSG_AWARENESS, MSG_NOTIFY } from '@pp/core';
import { loadConfig, Config } from '../src/config';
import { openDb, DB } from '../src/db';
import { buildApp } from '../src/app';

export const ORIGIN = 'http://localhost:9999';
export const PASSWORD = 'correct horse battery';

export const until = async (f: () => boolean, ms = 3000) => {
  const t = Date.now();
  while (!f()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); }
};

export interface Harness {
  app: FastifyInstance; db: DB; cfg: Config; dir: string;
  client(): Client;
  admin(): Promise<Client>;
  user(name: string, admin: Client): Promise<Client & { id: string }>;
  port(): Promise<number>;
  close(): Promise<void>;
}

export class Client {
  cookie = '';
  constructor(private h: { app: FastifyInstance; cfg: Config }) {}
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.h.app.inject({
      method: method as 'GET', url, payload: body as object,
      headers: { origin: ORIGIN, 'x-pp': '1', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
    });
    const set = res.headers['set-cookie'];
    if (set) {
      const c = (Array.isArray(set) ? set : [set]).find((x) => x.startsWith(this.h.cfg.cookieName + '='));
      if (c) this.cookie = c.split(';')[0].endsWith('=') ? '' : c.split(';')[0];
    }
    const json = res.headers['content-type']?.includes('json');
    return { status: res.statusCode, body: json ? res.json() : res.body, raw: res.rawPayload, headers: res.headers };
  }
}

export async function startHarness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'pp-test-'));
  const cfg = loadConfig({ DATA_DIR: dir, PUBLIC_ORIGIN: ORIGIN, PEPPER: 'p'.repeat(40), BREACH_CHECK: 'off', SETUP_TOKEN: 'setup-token-123', AUTH_RATE_LIMIT: '1000' } as NodeJS.ProcessEnv);
  const db = openDb(':memory:');
  const { app } = await buildApp(cfg, db, { logger: false });
  let listening: number | null = null;
  const h: Harness = {
    app, db, cfg, dir,
    client: () => new Client(h),
    async admin() {
      const a = h.client();
      const r = await a.req('POST', '/api/setup', { token: 'setup-token-123', username: 'admin', password: PASSWORD });
      if (r.status !== 200) throw new Error('setup failed');
      return a;
    },
    async user(name, admin) {
      const inv = await admin.req('POST', '/api/admin/invites', { days: 7 });
      const u = h.client() as Client & { id: string };
      const r = await u.req('POST', '/api/auth/register', { invite: inv.body.code, username: name, password: PASSWORD });
      if (r.status !== 200) throw new Error(JSON.stringify(r.body));
      u.id = r.body.user.id;
      return u;
    },
    async port() {
      if (listening === null) {
        await app.listen({ port: 0, host: '127.0.0.1' });
        listening = (app.server.address() as { port: number }).port;
      }
      return listening;
    },
    async close() {
      await app.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return h;
}

/** A minimal sync client speaking the app's WebSocket protocol. */
export function wsClient(port: number, drawingId: string, cookie: string, origin = ORIGIN) {
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/doc/${drawingId}`, { headers: { cookie, origin } });
  ws.binaryType = 'nodebuffer';
  const acks: number[] = [];
  const errors: string[] = [];
  const notes: { kind: string; data: unknown }[] = [];
  let synced = false;
  ws.on('message', (data: Buffer) => {
    const dec = decoding.createDecoder(new Uint8Array(data));
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      const sub = syncProtocol.readSyncMessage(dec, enc, doc, 'server');
      if (encoding.length(enc) > 1) ws.send(encoding.toUint8Array(enc));
      if (sub === syncProtocol.messageYjsSyncStep2) synced = true;
    } else if (type === MSG_ACK) acks.push(decoding.readVarUint(dec));
    else if (type === MSG_ERROR) errors.push(decoding.readVarString(dec) + ': ' + decoding.readVarString(dec));
    else if (type === MSG_AWARENESS) awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(dec), 'server');
    else if (type === MSG_NOTIFY) notes.push({ kind: decoding.readVarString(dec), data: JSON.parse(decoding.readVarString(dec)) });
  });
  const open = new Promise<void>((res, rej) => { ws.on('open', () => res()); ws.on('error', rej); });
  const closed = new Promise<number>((res) => ws.on('close', (code) => res(code)));
  open.then(() => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, doc);
    ws.send(encoding.toUint8Array(enc));
  }, () => undefined);
  return {
    doc, ws, acks, errors, notes, awareness, open, closed,
    get synced() { return synced; },
    edit(meta: object, update: Uint8Array) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_EDIT);
      encoding.writeVarString(enc, JSON.stringify(meta));
      encoding.writeVarUint8Array(enc, update);
      ws.send(encoding.toUint8Array(enc));
    },
    sendPresence(state: unknown) {
      awareness.setLocalState(state as Record<string, unknown> | null);
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(awareness, [doc.clientID]));
      ws.send(encoding.toUint8Array(enc));
    },
  };
}
