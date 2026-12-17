import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import { gunzipSync } from 'node:zlib';
import { Drawing, rgba } from '@pp/core';
import { startHarness, Harness, Client, wsClient, until, PASSWORD } from './harness';

let h: Harness;
beforeEach(async () => { h = await startHarness(); });
afterEach(async () => { await h.close(); });

/** Owner creates project + 8×8 drawing and uploads its initial content over the socket. */
async function seed(owner: Client, pid = 'proj000001', did = 'draw000001') {
  await owner.req('PUT', `/api/projects/${pid}`, { name: 'Pack' });
  await owner.req('PUT', `/api/drawings/${did}`, { projectId: pid, folderId: null, name: 'stone', width: 8, height: 8 });
  const port = await h.port();
  const c = wsClient(port, did, owner.cookie);
  await until(() => c.synced);
  const d = Drawing.create({ width: 8, height: 8, name: 'stone' }, c.doc);
  c.edit({ seq: 1, changeId: 'create', tool: 'create', clientTime: Date.now(), offline: false }, Y.encodeStateAsUpdate(c.doc));
  await until(() => c.acks.includes(1));
  return { c, d, port, layer: d.layers()[0].id, frame: d.frames()[0].id };
}

/** Paint pixels as one stroke from a socket client. */
function paint(c: ReturnType<typeof wsClient>, seq: number, layer: string, frame: string, pts: [number, number][], color = rgba(255, 0, 0)) {
  const d = new Drawing(c.doc);
  const sv = Y.encodeStateVector(c.doc);
  const ch = d.change({ tool: 'pencil', layerId: layer, frameId: frame });
  ch.run(() => { for (const [x, y] of pts) ch.setPixel(layer, frame, x, y, color); });
  c.edit({ seq, changeId: 'stroke-' + seq, tool: 'pencil', layerId: layer, frameId: frame, clientTime: Date.now(), offline: false }, Y.encodeStateAsUpdate(c.doc, sv));
}

describe('project members', () => {
  it('owners add existing users with a role; roles are enforced; members can leave', async () => {
    const admin = await h.admin();
    const owner = await h.user('owner', admin);
    const bob = await h.user('bob', admin);
    await owner.req('PUT', '/api/projects/proj000001', { name: 'Pack' });

    expect((await owner.req('POST', '/api/projects/proj000001/members', { username: 'nobody', role: 'editor' })).status).toBe(404);
    expect((await owner.req('POST', '/api/projects/proj000001/members', { username: 'bob', role: 'owner' })).status).toBe(400);
    expect((await owner.req('POST', '/api/projects/proj000001/members', { username: 'BOB', role: 'viewer' })).status).toBe(200);
    expect((await owner.req('POST', '/api/projects/proj000001/members', { username: 'bob', role: 'viewer' })).status).toBe(409);

    const lib = await bob.req('GET', '/api/library');
    expect(lib.body.projects[0]).toMatchObject({ id: 'proj000001', role: 'viewer', ownerName: 'owner' });
    const draw = { projectId: 'proj000001', folderId: null, name: 'x', width: 8, height: 8 };
    expect((await bob.req('PUT', '/api/drawings/draw000009', draw)).status).toBe(403);
    // only the owner manages members
    expect((await bob.req('POST', '/api/projects/proj000001/members', { username: 'admin', role: 'editor' })).status).toBe(403);

    expect((await owner.req('PATCH', `/api/projects/proj000001/members/${bob.id}`, { role: 'editor' })).status).toBe(200);
    expect((await bob.req('PUT', '/api/drawings/draw000009', draw)).status).toBe(200);
    const members = (await bob.req('GET', '/api/projects/proj000001/members')).body.members;
    expect(members.map((m: { username: string; role: string }) => `${m.username}:${m.role}`)).toEqual(['owner:owner', 'bob:editor']);

    expect((await owner.req('DELETE', `/api/projects/proj000001/members/${owner.id}`)).status).toBe(400);
    expect((await bob.req('DELETE', `/api/projects/proj000001/members/${bob.id}`)).status).toBe(200);
    expect((await bob.req('GET', '/api/library')).body.projects).toHaveLength(0);
  });

  it('role changes reach open sockets; removal closes them', async () => {
    const admin = await h.admin();
    const owner = await h.user('owner', admin);
    const bob = await h.user('bob', admin);
    const { port, layer, frame } = await seed(owner);
    await owner.req('POST', '/api/projects/proj000001/members', { username: 'bob', role: 'viewer' });
    const b = wsClient(port, 'draw000001', bob.cookie);
    await until(() => b.synced && new Drawing(b.doc).initialized);
    paint(b, 1, layer, frame, [[0, 0]]);
    await until(() => b.errors.some((e) => e.startsWith('read-only')));

    await owner.req('PATCH', `/api/projects/proj000001/members/${bob.id}`, { role: 'editor' });
    await until(() => b.notes.some((n) => n.kind === 'access'));
    expect(b.notes.find((n) => n.kind === 'access')!.data).toEqual({ role: 'editor' });
    paint(b, 2, layer, frame, [[1, 1]]);
    await until(() => b.acks.includes(2));
    expect(b.errors.filter((e) => e.startsWith('read-only'))).toHaveLength(1);
    // a client whose edit was refused reloads the server's copy (the app does this) and then edits normally
    const b2 = wsClient(port, 'draw000001', bob.cookie);
    await until(() => b2.synced && new Drawing(b2.doc).initialized);
    paint(b2, 1, layer, frame, [[5, 5]]);
    await until(() => b2.acks.includes(1));
    const check = wsClient(port, 'draw000001', owner.cookie);
    await until(() => check.synced && new Drawing(check.doc).getPixel(layer, frame, 5, 5) !== 0);
    check.ws.close(); b2.ws.close();

    await owner.req('DELETE', `/api/projects/proj000001/members/${bob.id}`);
    expect(await b.closed).toBe(4410);
  });
});

describe('presence', () => {
  it('relays cursors with the real identity and announces departures', async () => {
    const admin = await h.admin();
    const owner = await h.user('owner', admin);
    const bob = await h.user('bob', admin);
    const { c: a, port } = await seed(owner);
    await owner.req('POST', '/api/projects/proj000001/members', { username: 'bob', role: 'viewer' });

    a.sendPresence({ cursor: [3, 4], tool: 'pencil', color: rgba(1, 2, 3), user: { id: 'x', name: 'the admin', hue: 1 }, extra: 'x'.repeat(5000) });
    const b = wsClient(port, 'draw000001', bob.cookie);
    await until(() => b.awareness.getStates().has(a.doc.clientID)); // late joiner receives the current states
    const st = b.awareness.getStates().get(a.doc.clientID)!;
    expect(st).toMatchObject({ cursor: [3, 4], tool: 'pencil', color: rgba(1, 2, 3), user: { name: 'owner', id: owner.id } });
    expect(st.extra).toBeUndefined();

    // b can't speak for a's client id
    b.ws.send(Buffer.from(await (async () => {
      const { encodeAwarenessUpdate, Awareness } = await import('y-protocols/awareness');
      const fake = new Awareness(new Y.Doc());
      (fake as unknown as { clientID: number }).clientID = a.doc.clientID;
      fake.setLocalState({ cursor: [7, 7], tool: 'x', color: 0 });
      const enc = await import('lib0/encoding');
      const e = enc.createEncoder();
      enc.writeVarUint(e, 1);
      enc.writeVarUint8Array(e, encodeAwarenessUpdate(fake, [a.doc.clientID], new Map([[a.doc.clientID, { clock: 99, lastUpdated: 0 }]]) as never));
      return enc.toUint8Array(e);
    })()));
    b.sendPresence({ cursor: [1, 1], tool: 'picker', color: 0 });
    await until(() => a.awareness.getStates().has(b.doc.clientID));
    expect(a.awareness.getStates().get(b.doc.clientID)!.user.name).toBe('bob');
    await new Promise((r) => setTimeout(r, 50));
    expect(b.awareness.getStates().get(a.doc.clientID)!.cursor).toEqual([3, 4]);

    b.ws.close();
    await until(() => !a.awareness.getStates().has(b.doc.clientID));
    a.ws.close();
  });
});

describe('comments', () => {
  it('threads pinned to an area: viewers comment, replies reopen, editors resolve, live notices', async () => {
    const admin = await h.admin();
    const owner = await h.user('owner', admin);
    const bob = await h.user('bob', admin);
    const { c: a } = await seed(owner);
    await owner.req('POST', '/api/projects/proj000001/members', { username: 'bob', role: 'viewer' });

    expect((await bob.req('POST', '/api/drawings/draw000001/comments', { body: 'no area' })).status).toBe(400);
    const t = await bob.req('POST', '/api/drawings/draw000001/comments', { ax: 2, ay: 3, w: 2, h: 1, body: 'This edge looks off' });
    expect(t.status).toBe(200);
    await until(() => a.notes.some((n) => n.kind === 'comments'));

    expect((await bob.req('PATCH', `/api/comments/${t.body.id}`, { resolved: true })).status).toBe(200); // author may resolve
    await owner.req('POST', '/api/drawings/draw000001/comments', { threadId: t.body.id, body: 'Fixed?' });
    let list = (await owner.req('GET', '/api/drawings/draw000001/comments')).body.comments;
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ ax: 2, ay: 3, w: 2, h: 1, username: 'bob', resolvedAt: null }); // the reply reopened it
    expect(list[1]).toMatchObject({ threadId: t.body.id, username: 'owner' });

    // a viewer can't resolve someone else's thread or edit their comment
    const t2 = await owner.req('POST', '/api/drawings/draw000001/comments', { ax: 0, ay: 0, w: 1, h: 1, body: 'owner note' });
    expect((await bob.req('PATCH', `/api/comments/${t2.body.id}`, { resolved: true })).status).toBe(403);
    expect((await bob.req('PATCH', `/api/comments/${t2.body.id}`, { body: 'hacked' })).status).toBe(403);
    expect((await bob.req('DELETE', `/api/comments/${t2.body.id}`)).status).toBe(403);
    // the owner can delete any comment; replies go with the thread
    expect((await owner.req('DELETE', `/api/comments/${t.body.id}`)).status).toBe(200);
    list = (await owner.req('GET', '/api/drawings/draw000001/comments')).body.comments;
    expect(list.map((c: { body: string }) => c.body)).toEqual(['owner note']);
    // outsiders see nothing
    const carol = await h.user('carol', admin);
    expect((await carol.req('GET', '/api/drawings/draw000001/comments')).status).toBe(404);
    a.ws.close();
  });
});

describe('heatmap and timelapse', () => {
  it('counts edits per pixel with the last editor, and replays every update', async () => {
    const admin = await h.admin();
    const owner = await h.user('owner', admin);
    const bob = await h.user('bob', admin);
    const { c: a, port, layer, frame } = await seed(owner);
    await owner.req('POST', '/api/projects/proj000001/members', { username: 'bob', role: 'editor' });
    paint(a, 2, layer, frame, [[1, 1], [2, 1]]);
    await until(() => a.acks.includes(2));
    const b = wsClient(port, 'draw000001', bob.cookie);
    await until(() => b.synced && new Drawing(b.doc).initialized);
    paint(b, 1, layer, frame, [[2, 1]], rgba(0, 0, 255));
    await until(() => b.acks.includes(1));

    const hm = (await owner.req('GET', '/api/drawings/draw000001/heatmap')).body;
    expect(hm).toMatchObject({ width: 8, height: 8, max: 2 });
    const cell = (x: number, y: number) => hm.cells.find((c: number[]) => c[0] === x && c[1] === y);
    expect(cell(1, 1)[2]).toBe(1);
    expect(cell(2, 1)[2]).toBe(2);
    expect(hm.users[cell(2, 1)[3]].username).toBe('bob');
    expect(hm.users[cell(1, 1)[3]].username).toBe('owner');
    const onlyBob = (await owner.req('GET', `/api/drawings/draw000001/heatmap?user=${bob.id}`)).body;
    expect(onlyBob.cells).toHaveLength(1);

    const res = await owner.req('GET', '/api/drawings/draw000001/updates');
    const dec = decoding.createDecoder(new Uint8Array(res.raw));
    const n = decoding.readVarUint(dec);
    const replay = new Y.Doc();
    const who: string[] = [];
    for (let i = 0; i < n; i++) {
      decoding.readFloat64(dec);
      who.push(decoding.readVarString(dec));
      decoding.readVarString(dec);
      Y.applyUpdate(replay, decoding.readVarUint8Array(dec));
    }
    expect(who).toEqual(['owner', 'owner', 'bob']);
    expect(new Drawing(replay).getPixel(layer, frame, 2, 1)).toBe(rgba(0, 0, 255));
    a.ws.close(); b.ws.close();
  });
});

describe('public share links', () => {
  it('editors make read-only links that work without an account until turned off', async () => {
    const admin = await h.admin();
    const owner = await h.user('owner', admin);
    const viewer = await h.user('viewer', admin);
    const { c: a, layer, frame } = await seed(owner);
    paint(a, 2, layer, frame, [[0, 0]]);
    await until(() => a.acks.includes(2));
    await owner.req('POST', '/api/projects/proj000001/members', { username: 'viewer', role: 'viewer' });
    expect((await viewer.req('POST', '/api/drawings/draw000001/shares')).status).toBe(403);

    const s = await owner.req('POST', '/api/drawings/draw000001/shares');
    const anon = h.client();
    const meta = await anon.req('GET', `/api/public/${s.body.token}`);
    expect(meta.body).toMatchObject({ name: 'stone', width: 8, height: 8 });
    expect(meta.headers['x-robots-tag']).toBe('noindex');
    const png = await anon.req('GET', `/api/public/${s.body.token}/png?scale=4`);
    expect(png.headers['content-type']).toBe('image/png');
    expect(png.raw.readUInt32BE(16)).toBe(32); // IHDR width = 8 × 4
    expect((await anon.req('GET', '/api/public/not-a-real-token')).status).toBe(404);

    const list = (await owner.req('GET', '/api/drawings/draw000001/shares')).body.shares;
    expect(list[0]).toMatchObject({ views: 1, revoked: 0, createdBy: 'owner' });
    expect((await owner.req('DELETE', `/api/shares/${s.body.id}`)).status).toBe(200);
    expect((await anon.req('GET', `/api/public/${s.body.token}`)).status).toBe(404);
    a.ws.close();
  });
});

describe('admin tools', () => {
  it('reset codes let a user choose a new password once and sign everyone out', async () => {
    const admin = await h.admin();
    const bob = await h.user('bob', admin);
    expect((await bob.req('POST', `/api/admin/users/${bob.id}/reset`)).status).toBe(403);
    const r = await admin.req('POST', `/api/admin/users/${bob.id}/reset`);
    const anon = h.client();
    expect((await anon.req('POST', '/api/auth/reset', { code: 'WRONG', password: 'a brand new password' })).status).toBe(400);
    expect((await anon.req('POST', '/api/auth/reset', { code: r.body.code.toLowerCase(), password: 'a brand new password' })).body).toMatchObject({ ok: true, username: 'bob' });
    expect((await bob.req('GET', '/api/auth/me')).status).toBe(401);
    expect((await anon.req('POST', '/api/auth/reset', { code: r.body.code, password: 'another new password' })).status).toBe(400);
    expect((await anon.req('POST', '/api/auth/login', { username: 'bob', password: PASSWORD })).status).toBe(401);
    expect((await anon.req('POST', '/api/auth/login', { username: 'bob', password: 'a brand new password' })).status).toBe(200);
  });

  it('quotas block new content when the owner is over their limit', async () => {
    const admin = await h.admin();
    const owner = await h.user('owner', admin);
    const { c: a, layer, frame } = await seed(owner);
    expect((await admin.req('PUT', `/api/admin/users/${owner.id}/quota`, { quotaMb: 1 })).status).toBe(200);
    h.db.prepare('UPDATE drawings SET thumb = zeroblob(2 * 1024 * 1024)').run();
    const users = (await admin.req('GET', '/api/admin/users')).body.users;
    expect(users.find((u: { username: string }) => u.username === 'owner').usageBytes).toBeGreaterThan(2 * 1024 * 1024);
    paint(a, 2, layer, frame, [[0, 0]]);
    await until(() => a.errors.some((e) => e.startsWith('quota')));
    expect((await owner.req('PUT', '/api/drawings/draw000002', { projectId: 'proj000001', folderId: null, name: 'y', width: 8, height: 8 })).status).toBe(507);
    await admin.req('PUT', `/api/admin/users/${owner.id}/quota`, { quotaMb: 0 }); // unlimited
    paint(a, 3, layer, frame, [[1, 0]]);
    await until(() => a.acks.includes(3));
    expect(a.errors.filter((e) => e.startsWith('quota'))).toHaveLength(1);
    a.ws.close();
  });

  it('audit log, settings, backups, and deleting a user with their projects', async () => {
    const admin = await h.admin();
    const owner = await h.user('owner', admin);
    const { c: a } = await seed(owner);
    a.ws.close();
    const audit = (await admin.req('GET', '/api/admin/audit?kind=registered')).body;
    expect(audit.entries[0]).toMatchObject({ kind: 'registered', username: 'owner' });
    expect(audit.kinds).toContain('login');

    expect((await admin.req('PUT', '/api/admin/settings', { backupEveryHours: 24, backupKeep: 2, defaultQuotaMb: 100 })).body)
      .toEqual({ backupEveryHours: 24, backupKeep: 2, defaultQuotaMb: 100 });
    expect((await admin.req('PUT', '/api/admin/settings', { backupKeep: 0 })).status).toBe(400);

    const b = await admin.req('POST', '/api/admin/backups');
    expect(b.body.name).toMatch(/^pixel-painter-\d{8}-\d{6}\.db\.gz$/);
    expect((await admin.req('GET', '/api/admin/backups')).body.backups).toHaveLength(1);
    const dl = await admin.req('GET', `/api/admin/backups/${b.body.name}`);
    expect(gunzipSync(dl.raw).subarray(0, 15).toString()).toBe('SQLite format 3');
    expect((await owner.req('GET', `/api/admin/backups/${b.body.name}`)).status).toBe(403);
    expect((await admin.req('GET', '/api/admin/backups/..%2F..%2Fetc%2Fpasswd')).status).toBe(400);
    const storage = (await admin.req('GET', '/api/admin/storage')).body;
    expect(storage.counts).toEqual({ users: 2, projects: 1, drawings: 1 });

    expect((await admin.req('DELETE', `/api/admin/users/${owner.id}`, { confirm: 'wrong' })).status).toBe(400);
    expect((await admin.req('DELETE', `/api/admin/users/${owner.id}`, { confirm: 'owner' })).status).toBe(200);
    expect((await admin.req('GET', '/api/admin/storage')).body.counts).toEqual({ users: 1, projects: 0, drawings: 0 });
    expect((await owner.req('GET', '/api/auth/me')).status).toBe(401);
  });
});
