import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { Drawing, validateUpdate, rgba } from '../src';

describe('validateUpdate', () => {
  it('accepts normal drawing edits', () => {
    const d = Drawing.create({ width: 16, height: 16 });
    const l = d.layers()[0].id, f = d.frames()[0].id;
    const c = d.change({ tool: 'p' });
    c.setPixel(l, f, 3, 3, rgba(1, 2, 3));
    c.setField('layers', l, 'name', 'Outline');
    expect(validateUpdate(Y.encodeStateAsUpdate(d.doc), 512)).toBeNull();
  });
  it('rejects unknown maps, bad keys and oversized canvases', () => {
    const a = new Y.Doc(); a.getMap('junk').set('x', 1);
    expect(validateUpdate(Y.encodeStateAsUpdate(a), 512)).toMatch(/unknown map/);
    const b = new Y.Doc(); b.getMap('px:aaaaaa:bbbbbb').set('hello', 1);
    expect(validateUpdate(Y.encodeStateAsUpdate(b), 512)).toMatch(/pixel key/);
    const c = new Y.Doc(); c.getMap('px:aaaaaa:bbbbbb').set('1,1', 'red');
    expect(validateUpdate(Y.encodeStateAsUpdate(c), 512)).toMatch(/pixel value/);
    const d = new Y.Doc(); d.getMap('meta').set('width', 5000);
    expect(validateUpdate(Y.encodeStateAsUpdate(d), 512)).toMatch(/out of range/);
    const e = new Y.Doc(); const m = new Y.Map(); e.getMap('layers').set('layer01', m); m.set('evil', { a: 1 });
    expect(validateUpdate(Y.encodeStateAsUpdate(e), 512)).toMatch(/not allowed/);
    expect(validateUpdate(new Uint8Array([1, 2, 3]), 512)).toMatch(/malformed/);
  });
});

describe('validateUpdate on the isometric grid', () => {
  const check = (v: unknown) => { const d = new Y.Doc(); d.getMap('meta').set('iso', v); return validateUpdate(Y.encodeStateAsUpdate(d), 512); };
  it('accepts stored guides and nothing else', () => {
    for (const v of ['iso:32:15:0', 'iso-off:8:-3:-2', undefined, null]) expect(check(v)).toBeNull();
    for (const v of ['iso:30:0:0', 'iso:999:0:0', 'iso:32:0', 'junk', 7, { on: true }, 'iso:32:15:0 ' + 'x'.repeat(500)]) expect(check(v)).toMatch(/bad isometric grid/);
  });
});

describe('validateUpdate with a receiving doc', () => {
  it('traces overwrites of existing keys to their map', () => {
    const server = Drawing.create({ width: 8, height: 8 });
    const l = server.layers()[0].id, f = server.frames()[0].id;
    const client = new Drawing(new Y.Doc());
    Y.applyUpdate(client.doc, Y.encodeStateAsUpdate(server.doc));
    const sv = Y.encodeStateVector(client.doc);
    const c = client.change({ tool: 'p' });
    c.setPixel(l, f, 1, 1, rgba(9, 9, 9));
    c.setField('layers', l, 'opacity', 0.5);
    c.setMeta('width', 16);
    const diff = Y.encodeStateAsUpdate(client.doc, sv);
    expect(validateUpdate(diff, 512, server.doc)).toBeNull();
    Y.applyUpdate(server.doc, diff); // the server applies accepted changes
    // overwriting an existing meta key with junk is still caught
    const sv2 = Y.encodeStateVector(client.doc);
    client.meta.set('width', 99999);
    expect(validateUpdate(Y.encodeStateAsUpdate(client.doc, sv2), 512, server.doc)).toMatch(/out of range/);
    // ...and an overwrite of a layer property with a forbidden key path is caught via its origin
    const sv3 = Y.encodeStateVector(client.doc);
    client.layersMap.get(l)!.set('opacity', { nested: true } as unknown as number);
    expect(validateUpdate(Y.encodeStateAsUpdate(client.doc, sv3), 512, server.doc)).toMatch(/plain/);
  });
});
