import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import { Drawing, MSG_SYNC, MSG_EDIT, MSG_ACK, MSG_ERROR, rgba } from '@pp/core';
import { loadConfig, Config } from '../src/config';
import { openDb, DB } from '../src/db';
import { buildApp } from '../src/app';
import { totpAt, totpCounter, hashPassword, verifyPassword } from '../src/security';

const ORIGIN = 'http://localhost:9999';
const PASSWORD = 'correct horse battery';

let dir: string, cfg: Config, db: DB, app: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pp-test-'));
  cfg = loadConfig({ DATA_DIR: dir, PUBLIC_ORIGIN: ORIGIN, PEPPER: 'p'.repeat(40), BREACH_CHECK: 'off', SETUP_TOKEN: 'setup-token-123' } as NodeJS.ProcessEnv);
  db = openDb(':memory:');
  ({ app } = await buildApp(cfg, db, { logger: false }));
});
afterEach(async () => {
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

class Client {
  cookie = '';
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({
      method: method as 'GET', url, payload: body as object,
      headers: { origin: ORIGIN, 'x-pp': '1', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
    });
    const set = res.headers['set-cookie'];
    if (set) {
      const c = (Array.isArray(set) ? set : [set]).find((x) => x.startsWith(cfg.cookieName + '='));
      if (c) this.cookie = c.split(';')[0].endsWith('=') ? '' : c.split(';')[0];
    }
    return { status: res.statusCode, body: res.headers['content-type']?.includes('json') ? res.json() : res.body };
  }
}

async function makeAdmin() {
  const a = new Client();
  const r = await a.req('POST', '/api/setup', { token: 'setup-token-123', username: 'admin', password: PASSWORD });
  expect(r.status).toBe(200);
  return a;
}

async function makeUser(admin: Client, username: string) {
  const inv = await admin.req('POST', '/api/admin/invites', { days: 7 });
  const u = new Client();
  const r = await u.req('POST', '/api/auth/register', { invite: inv.body.code, username, password: PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return u;
}

describe('setup and CSRF', () => {
  it('creates the first admin only with the setup token, once', async () => {
    const c = new Client();
    expect((await c.req('GET', '/api/setup')).body).toEqual({ needed: true });
    expect((await c.req('POST', '/api/setup', { token: 'nope', username: 'admin', password: PASSWORD })).status).toBe(403);
    await makeAdmin();
    expect((await c.req('GET', '/api/setup')).body).toEqual({ needed: false });
    expect((await c.req('POST', '/api/setup', { token: 'setup-token-123', username: 'x2', password: PASSWORD })).status).toBe(409);
  });

  it('blocks cross-site and header-less state changes', async () => {
    const c = new Client();
    expect((await c.req('POST', '/api/auth/login', { username: 'a', password: 'b' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await c.req('POST', '/api/auth/login', { username: 'a', password: 'b' }, { 'x-pp': '' })).status).toBe(403);
  });

  it('sets a strict, httpOnly session cookie and security headers', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/setup', headers: { origin: ORIGIN, 'x-pp': '1' }, payload: { token: 'setup-token-123', username: 'admin', password: PASSWORD } });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    const h = await app.inject({ method: 'GET', url: '/api/health' });
    expect(h.headers['content-security-policy']).toContain("default-src 'self'");
    expect(h.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('passwords', () => {
  it('salts (different hashes) and peppers (wrong pepper fails)', async () => {
    const pepper = Buffer.from('a'.repeat(40));
    const h1 = await hashPassword(PASSWORD, pepper), h2 = await hashPassword(PASSWORD, pepper);
    expect(h1).not.toBe(h2);
    expect(h1).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(h1, PASSWORD, pepper)).toBe(true);
    expect(await verifyPassword(h1, PASSWORD, Buffer.from('b'.repeat(40)))).toBe(false);
  });

  it('stores no plain or unpeppered password', async () => {
    await makeAdmin();
    const row = db.prepare('SELECT password_hash FROM users').get() as { password_hash: string };
    expect(row.password_hash).not.toContain(PASSWORD);
    expect(await verifyPassword(row.password_hash, PASSWORD, Buffer.from('nope'.repeat(10)))).toBe(false);
  });
});

describe('invites and login', () => {
  it('requires a valid, unused, unexpired invite', async () => {
    const admin = await makeAdmin();
    const inv = await admin.req('POST', '/api/admin/invites', { days: 1 });
    const u = new Client();
    expect((await u.req('POST', '/api/auth/register', { invite: 'WRONG-CODE', username: 'bob', password: PASSWORD })).status).toBe(400);
    expect((await u.req('POST', '/api/auth/register', { invite: inv.body.code, username: 'bob', password: 'short' })).status).toBe(400);
    expect((await u.req('POST', '/api/auth/register', { invite: inv.body.code, username: 'bob', password: 'bob-is-the-best-1' })).body.error).toMatch(/username/);
    expect((await u.req('POST', '/api/auth/register', { invite: inv.body.code.toLowerCase(), username: 'bob', password: PASSWORD })).status).toBe(200);
    expect((await new Client().req('POST', '/api/auth/register', { invite: inv.body.code, username: 'carol', password: PASSWORD })).status).toBe(400);
    const inv2 = await admin.req('POST', '/api/admin/invites', { days: 1 });
    db.prepare('UPDATE invites SET expires_at = 1 WHERE id = ?').run(inv2.body.id);
    expect((await new Client().req('POST', '/api/auth/register', { invite: inv2.body.code, username: 'dave', password: PASSWORD })).status).toBe(400);
    const inv3 = await admin.req('POST', '/api/admin/invites', {});
    await admin.req('DELETE', `/api/admin/invites/${inv3.body.id}`);
    expect((await new Client().req('POST', '/api/auth/register', { invite: inv3.body.code, username: 'erin', password: PASSWORD })).status).toBe(400);
    // non-admins can't make invites
    expect((await u.req('POST', '/api/admin/invites', {})).status).toBe(403);
  });

  it('gives the same error for unknown users and wrong passwords, and locks after repeated failures', async () => {
    const admin = await makeAdmin();
    await makeUser(admin, 'bob');
    const c = new Client();
    const unknown = await c.req('POST', '/api/auth/login', { username: 'nobody', password: PASSWORD });
    const wrong = await c.req('POST', '/api/auth/login', { username: 'bob', password: 'wrong password!!' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error).toBe(wrong.body.error);
    for (let i = 0; i < 4; i++) await c.req('POST', '/api/auth/login', { username: 'bob', password: 'wrong password!!' });
    const locked = await c.req('POST', '/api/auth/login', { username: 'bob', password: PASSWORD });
    expect(locked.status).toBe(429);
    db.prepare('DELETE FROM login_failures').run();
    expect((await c.req('POST', '/api/auth/login', { username: 'BOB', password: PASSWORD })).status).toBe(200);
    expect((await c.req('GET', '/api/auth/me')).body.user.username).toBe('bob');
  });

  it('logout and password change end sessions', async () => {
    const admin = await makeAdmin();
    const bob = await makeUser(admin, 'bob');
    const bob2 = new Client();
    await bob2.req('POST', '/api/auth/login', { username: 'bob', password: PASSWORD });
    expect((await bob.req('POST', '/api/auth/password', { current: PASSWORD, next: 'an even better passphrase' })).status).toBe(200);
    expect((await bob2.req('GET', '/api/auth/me')).status).toBe(401);
    expect((await bob.req('GET', '/api/auth/me')).status).toBe(200);
    await bob.req('POST', '/api/auth/logout');
    expect((await bob.req('GET', '/api/auth/me')).status).toBe(401);
  });
});

describe('TOTP', () => {
  it('enrols, requires the code at login, rejects replays, accepts a recovery code once', async () => {
    const admin = await makeAdmin();
    const setup = await admin.req('POST', '/api/auth/totp/setup');
    expect(setup.body.uri).toMatch(/^otpauth:\/\/totp\//);
    expect(setup.body.qrSvg).toContain('<svg');
    const secret = setup.body.secret as string;
    expect((await admin.req('POST', '/api/auth/totp/enable', { code: '000000' })).status).toBe(400);
    const en = await admin.req('POST', '/api/auth/totp/enable', { code: totpAt(secret, totpCounter() - 1) });
    expect(en.body.recoveryCodes).toHaveLength(10);

    const c = new Client();
    const step1 = await c.req('POST', '/api/auth/login', { username: 'admin', password: PASSWORD });
    expect(step1.body.totpRequired).toBe(true);
    expect(c.cookie).toBe('');
    const code = totpAt(secret, totpCounter());
    expect((await c.req('POST', '/api/auth/login/totp', { ticket: step1.body.ticket, code })).status).toBe(200);

    const d = new Client();
    const s2 = await d.req('POST', '/api/auth/login', { username: 'admin', password: PASSWORD });
    expect((await d.req('POST', '/api/auth/login/totp', { ticket: s2.body.ticket, code })).status).toBe(401); // replay
    const rc = en.body.recoveryCodes[0];
    expect((await d.req('POST', '/api/auth/login/totp', { ticket: s2.body.ticket, code: rc.toUpperCase() })).status).toBe(200);
    const e = new Client();
    const s3 = await e.req('POST', '/api/auth/login', { username: 'admin', password: PASSWORD });
    expect((await e.req('POST', '/api/auth/login/totp', { ticket: s3.body.ticket, code: rc })).status).toBe(401);
  });
});

describe('projects', () => {
  it('creates projects, folders and drawings that only members can see', async () => {
    const admin = await makeAdmin();
    const bob = await makeUser(admin, 'bob');
    expect((await bob.req('PUT', '/api/projects/proj000001', { name: 'Pack' })).status).toBe(200);
    expect((await bob.req('PUT', '/api/folders/fold000001', { projectId: 'proj000001', parentId: null, name: 'blocks' })).status).toBe(200);
    expect((await bob.req('PUT', '/api/folders/fold000001', { projectId: 'proj000001', parentId: 'fold000001', name: 'loop' })).status).toBe(400);
    expect((await bob.req('PUT', '/api/drawings/draw000001', { projectId: 'proj000001', folderId: 'fold000001', name: 'stone', width: 16, height: 16 })).status).toBe(200);
    expect((await bob.req('PUT', '/api/drawings/draw000002', { projectId: 'proj000001', folderId: null, name: 'big', width: 4096, height: 16 })).status).toBe(400);
    const lib = await bob.req('GET', '/api/library');
    expect(lib.body.projects).toHaveLength(1);
    expect(lib.body.drawings[0]).toMatchObject({ id: 'draw000001', folderId: 'fold000001', name: 'stone' });
    // another user sees nothing and cannot write
    const carol = await makeUser(admin, 'carol');
    expect((await carol.req('GET', '/api/library')).body.projects).toHaveLength(0);
    expect((await carol.req('PUT', '/api/drawings/draw000001', { projectId: 'proj000001', folderId: null, name: 'x', width: 1, height: 1 })).status).toBe(404);
    expect((await carol.req('PUT', '/api/projects/proj000001', { name: 'mine now' })).status).toBe(404);
    expect((await carol.req('GET', '/api/drawings/draw000001/log')).status).toBe(404);
  });
});

// ---------------------------------------------------------------- live sync

function wsClient(port: number, drawingId: string, cookie: string, origin = ORIGIN) {
  const doc = new Y.Doc();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/doc/${drawingId}`, { headers: { cookie, origin } });
  ws.binaryType = 'nodebuffer';
  const acks: number[] = [];
  const errors: string[] = [];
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
  });
  const open = new Promise<void>((res, rej) => { ws.on('open', () => res()); ws.on('error', rej); });
  const closed = new Promise<number>((res) => ws.on('close', (code) => res(code)));
  // ask for the server's state (our step 1)
  open.then(() => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, doc);
    ws.send(encoding.toUint8Array(enc));
  });
  return {
    doc, ws, acks, errors, open, closed,
    get synced() { return synced; },
    edit(meta: object, update: Uint8Array) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_EDIT);
      encoding.writeVarString(enc, JSON.stringify(meta));
      encoding.writeVarUint8Array(enc, update);
      ws.send(encoding.toUint8Array(enc));
    },
  };
}

const until = async (f: () => boolean, ms = 3000) => {
  const t = Date.now();
  while (!f()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); }
};

describe('live sync', () => {
  it('syncs edits between clients, logs who/what/where, persists, and enforces access', async () => {
    const admin = await makeAdmin();
    const bob = await makeUser(admin, 'bob');
    await bob.req('PUT', '/api/projects/proj000001', { name: 'Pack' });
    await bob.req('PUT', '/api/drawings/draw000001', { projectId: 'proj000001', folderId: null, name: 'stone', width: 8, height: 8 });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;

    // the first client uploads its locally created drawing
    const local = Drawing.create({ width: 8, height: 8, name: 'stone' });
    const a = wsClient(port, 'draw000001', bob.cookie);
    await a.open;
    await until(() => a.synced);
    a.edit({ seq: 1, changeId: 'create', tool: 'create', clientTime: Date.now(), offline: false }, Y.encodeStateAsUpdate(local.doc));
    await until(() => a.acks.includes(1));
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(local.doc));

    const b = wsClient(port, 'draw000001', bob.cookie);
    await b.open;
    await until(() => b.synced && new Drawing(b.doc).width === 8);

    // a paints two pixels in one stroke (two messages, same changeId)
    const da = new Drawing(a.doc);
    const l = da.layers()[0].id, f = da.frames()[0].id;
    const updates: Uint8Array[] = [];
    a.doc.on('update', (u: Uint8Array, origin: unknown) => { if (origin !== 'server') updates.push(u); });
    const ch = da.change({ tool: 'pencil', layerId: l, frameId: f });
    ch.setPixel(l, f, 2, 3, rgba(255, 0, 0));
    ch.setPixel(l, f, 5, 6, rgba(255, 0, 0));
    updates.forEach((u, i) => a.edit({ seq: 10 + i, changeId: 'stroke-1', tool: 'pencil', layerId: l, frameId: f, clientTime: Date.now() - 5000, offline: true }, u));
    await until(() => new Drawing(b.doc).getPixel(l, f, 5, 6) === rgba(255, 0, 0));

    const log = await bob.req('GET', '/api/drawings/draw000001/log');
    const stroke = log.body.entries.find((e: { tool: string }) => e.tool === 'pencil');
    expect(stroke).toMatchObject({ username: 'bob', x0: 2, y0: 3, x1: 5, y1: 6, pixelCount: 2, offline: 1, layerId: l });
    expect(log.body.entries.filter((e: { tool: string }) => e.tool === 'pencil')).toHaveLength(1);

    // invalid content is rejected and not applied
    const evil = new Y.Doc();
    evil.getMap('junk').set('x', 'y'.repeat(1000));
    a.edit({ seq: 99, changeId: 'evil', tool: 'pencil', clientTime: Date.now(), offline: false }, Y.encodeStateAsUpdate(evil));
    await until(() => a.acks.includes(99));
    expect(a.errors.some((e) => e.startsWith('rejected'))).toBe(true);

    // wrong origin and signed-out sockets are refused
    const x = wsClient(port, 'draw000001', bob.cookie, 'https://evil.example');
    expect(await x.closed).toBe(4403);
    const y = wsClient(port, 'draw000001', '');
    expect(await y.closed).toBe(4401);

    // a viewer can read but not write
    const carol = await makeUser(admin, 'carol');
    const carolId = (db.prepare("SELECT id FROM users WHERE username = 'carol'").get() as { id: string }).id;
    db.prepare("INSERT INTO members (project_id, user_id, role, added_at) VALUES ('proj000001', ?, 'viewer', 0)").run(carolId);
    const v = wsClient(port, 'draw000001', carol.cookie);
    await until(() => v.synced && new Drawing(v.doc).getPixel(l, f, 2, 3) === rgba(255, 0, 0));
    const vd = new Drawing(v.doc);
    const vu: Uint8Array[] = [];
    v.doc.on('update', (u: Uint8Array, o: unknown) => { if (o !== 'server') vu.push(u); });
    vd.change({ tool: 'pencil' }).setPixel(l, f, 0, 0, rgba(0, 255, 0));
    v.edit({ seq: 1, changeId: 'v', tool: 'pencil', clientTime: Date.now(), offline: false }, vu[0]);
    await until(() => v.errors.some((e) => e.startsWith('read-only')));
    expect(new Drawing(b.doc).getPixel(l, f, 0, 0)).toBe(0);

    // signing out drops the socket
    await bob.req('POST', '/api/auth/logout');
    expect(await a.closed).toBe(4401);
    b.ws.close(); v.ws.close();

    // state survives a restart
    await app.close();
    ({ app } = await buildApp(cfg, db, { logger: false }));
    const bob2 = new Client();
    await bob2.req('POST', '/api/auth/login', { username: 'bob', password: PASSWORD });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port2 = (app.server.address() as { port: number }).port;
    const c = wsClient(port2, 'draw000001', bob2.cookie);
    await until(() => c.synced && new Drawing(c.doc).getPixel(l, f, 2, 3) === rgba(255, 0, 0));
    c.ws.close();
  });

  it('snapshots and restores a version as a new logged edit', async () => {
    const admin = await makeAdmin();
    await admin.req('PUT', '/api/projects/proj000001', { name: 'P' });
    await admin.req('PUT', '/api/drawings/draw000001', { projectId: 'proj000001', folderId: null, name: 'd', width: 4, height: 4 });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const a = wsClient(port, 'draw000001', admin.cookie);
    await until(() => a.synced);
    const local = Drawing.create({ width: 4, height: 4 }, a.doc);
    const l = local.layers()[0].id, f = local.frames()[0].id;
    a.edit({ seq: 1, changeId: 'c1', tool: 'create', clientTime: Date.now(), offline: false }, Y.encodeStateAsUpdate(a.doc));
    await until(() => a.acks.includes(1));
    const snap = await admin.req('POST', '/api/drawings/draw000001/snapshots', { label: 'blank' });
    const sv = Y.encodeStateVector(a.doc);
    local.change({ tool: 'pencil' }).setPixel(l, f, 1, 1, rgba(1, 2, 3));
    a.edit({ seq: 2, changeId: 'c2', tool: 'pencil', clientTime: Date.now(), offline: false }, Y.encodeStateAsUpdate(a.doc, sv));
    await until(() => a.acks.includes(2));
    expect((await admin.req('POST', `/api/drawings/draw000001/snapshots/${snap.body.id}/restore`)).status).toBe(200);
    await until(() => local.getPixel(l, f, 1, 1) === 0);
    const png = await app.inject({ method: 'GET', url: `/api/drawings/draw000001/snapshots/${snap.body.id}/png`, headers: { cookie: admin.cookie } });
    expect(png.headers['content-type']).toBe('image/png');
    const log = await admin.req('GET', '/api/drawings/draw000001/log');
    expect(log.body.entries[0]).toMatchObject({ tool: 'restore', username: 'admin' });
    a.ws.close();
  });
});
