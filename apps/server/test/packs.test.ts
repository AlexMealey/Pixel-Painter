import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as Y from 'yjs';
import { Drawing } from '@pp/core';
import { createFromTemplate, templateById } from '@pp/mc';
import { startHarness, Harness, wsClient, until } from './harness';

let h: Harness;
beforeEach(async () => { h = await startHarness(); });
afterEach(async () => { await h.close(); });

describe('phase 4: project settings, templates, state export', () => {
  it('editors share pack settings; viewers cannot change them', async () => {
    const admin = await h.admin();
    const owner = await h.user('owner', admin);
    const bob = await h.user('bob', admin);
    await owner.req('PUT', '/api/projects/proj000001', { name: 'Pack' });
    await owner.req('POST', '/api/projects/proj000001/members', { username: 'bob', role: 'viewer' });
    const settings = { pack: { version: '1.21.4', description: 'Hi', paths: { draw000001: 'block/stone' } } };
    expect((await bob.req('PUT', '/api/projects/proj000001/settings', { settings })).status).toBe(403);
    expect((await owner.req('PUT', '/api/projects/proj000001/settings', { settings: [1] })).status).toBe(400);
    expect((await owner.req('PUT', '/api/projects/proj000001/settings', { settings: { big: 'x'.repeat(200_000) } })).status).toBe(413);
    expect((await owner.req('PUT', '/api/projects/proj000001/settings', { settings })).status).toBe(200);
    expect((await bob.req('GET', '/api/library')).body.projects[0].settings).toEqual(settings);
    await owner.req('PATCH', `/api/projects/proj000001/members/${bob.id}`, { role: 'editor' });
    expect((await bob.req('PUT', '/api/projects/proj000001/settings', { settings: {} })).status).toBe(200);
  });

  it('keeps the template flag unless a client sets it', async () => {
    const owner = await h.user('owner', await h.admin());
    await owner.req('PUT', '/api/projects/proj000001', { name: 'Pack' });
    const body = { projectId: 'proj000001', folderId: null, name: 'Tpl', width: 16, height: 16 };
    await owner.req('PUT', '/api/drawings/draw000001', { ...body, template: true });
    await owner.req('PUT', '/api/drawings/draw000001', { ...body, name: 'Renamed' }); // an older client
    expect((await owner.req('GET', '/api/library')).body.drawings[0]).toMatchObject({ name: 'Renamed', template: 1 });
    await owner.req('PUT', '/api/drawings/draw000001', { ...body, template: false });
    expect((await owner.req('GET', '/api/library')).body.drawings[0].template).toBe(0);
    expect((await owner.req('PUT', '/api/drawings/draw000001', { ...body, template: 'yes' })).status).toBe(400);
  });

  it('accepts template drawings (guide metadata) live and exports the state to members only', async () => {
    const admin = await h.admin();
    const owner = await h.user('owner', admin);
    const eve = await h.user('eve', admin);
    await owner.req('PUT', '/api/projects/proj000001', { name: 'Pack' });
    await owner.req('PUT', '/api/drawings/draw000001', { projectId: 'proj000001', folderId: null, name: 'Skin', width: 64, height: 64 });
    const port = await h.port();
    const c = wsClient(port, 'draw000001', owner.cookie);
    await until(() => c.synced);
    createFromTemplate(templateById('skin-classic')!, c.doc, 'Skin');
    c.edit({ seq: 1, changeId: 'create', tool: 'create', clientTime: Date.now(), offline: false }, Y.encodeStateAsUpdate(c.doc));
    await until(() => c.acks.includes(1));
    expect(c.errors).toEqual([]);

    expect((await eve.req('GET', '/api/drawings/draw000001/state')).status).toBe(404);
    const res = await owner.req('GET', '/api/drawings/draw000001/state');
    expect(res.status).toBe(200);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(res.raw));
    const d = new Drawing(doc);
    expect([d.width, d.meta.get('guide'), d.layers().map((l) => l.name)]).toEqual([64, 'skin-classic', ['UV guide', 'Texture']]);
    c.ws.close();
  });
});
