import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { Drawing, History, rgba, resizeCanvas, scaleArt, cropCanvas, contentBounds, writePxp, readPxp, exportPng, decodePng } from '../src';

const RED = rgba(255, 0, 0), BLUE = rgba(0, 0, 255);

function setup(w = 8, h = 8) {
  const d = Drawing.create({ width: w, height: h });
  const l = d.layers()[0].id, f = d.frames()[0].id;
  return { d, l, f, h: new History() };
}

function sync(a: Y.Doc, b: Y.Doc) {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
}

describe('drawing + history', () => {
  it('sets pixels and undoes/redoes', () => {
    const { d, l, f, h } = setup();
    const c = d.change({ tool: 'pencil' });
    c.setPixel(l, f, 1, 1, RED);
    c.setPixel(l, f, 1, 1, BLUE);
    c.setPixel(l, f, 2, 1, RED);
    h.push({ label: 'pencil', time: 0, info: c.info, ops: c.ops() });
    expect(h.undoStack[0].ops).toHaveLength(2);
    expect(d.getPixel(l, f, 1, 1)).toBe(BLUE);
    h.undo(d);
    expect(d.getPixel(l, f, 1, 1)).toBe(0);
    expect(d.getPixel(l, f, 2, 1)).toBe(0);
    h.redo(d);
    expect(d.getPixel(l, f, 1, 1)).toBe(BLUE);
  });

  it('undo does not clobber a collaborator edit', () => {
    const { d, l, f, h } = setup();
    const other = new Drawing(new Y.Doc());
    sync(d.doc, other.doc);
    const c = d.change({ tool: 'pencil' });
    c.setPixel(l, f, 0, 0, RED);
    c.setPixel(l, f, 1, 0, RED);
    h.push({ label: 'p', time: 0, info: c.info, ops: c.ops() });
    sync(d.doc, other.doc);
    const c2 = other.change({ tool: 'pencil' });
    c2.setPixel(l, f, 0, 0, BLUE);
    sync(d.doc, other.doc);
    h.undo(d);
    expect(d.getPixel(l, f, 0, 0)).toBe(BLUE);
    expect(d.getPixel(l, f, 1, 0)).toBe(0);
  });

  it('merges offline edits from two replicas per pixel', () => {
    const { d, l, f } = setup();
    const other = new Drawing(new Y.Doc());
    sync(d.doc, other.doc);
    d.change({ tool: 'p' }).setPixel(l, f, 0, 0, RED);
    other.change({ tool: 'p' }).setPixel(l, f, 7, 7, BLUE);
    sync(d.doc, other.doc);
    for (const x of [d, other]) { expect(x.getPixel(l, f, 0, 0)).toBe(RED); expect(x.getPixel(l, f, 7, 7)).toBe(BLUE); }
  });

  it('history serialises to JSON and back', () => {
    const { d, l, f, h } = setup();
    const c = d.change({ tool: 'pencil' });
    c.setPixel(l, f, 3, 3, RED);
    h.push({ label: 'p', time: 0, info: c.info, ops: c.ops() });
    const h2 = new History();
    h2.load(JSON.parse(JSON.stringify(h.toJSON())));
    h2.undo(d);
    expect(d.getPixel(l, f, 3, 3)).toBe(0);
  });

  it('extends the canvas with an anchor without moving art', () => {
    const { d, l, f, h } = setup(8, 8);
    d.change({ tool: 'p' }).setPixel(l, f, 0, 0, RED);
    const c = d.change({ tool: 'resize' });
    resizeCanvas(c, 8, 32, [0.5, 1]); // grow upward: art moves to the bottom
    h.push({ label: 'resize', time: 0, info: c.info, ops: c.ops() });
    expect(d.height).toBe(32);
    expect(d.getPixel(l, f, 0, 24)).toBe(RED);
    const c2 = d.change({ tool: 'resize' });
    resizeCanvas(c2, 8, 32, [0, 0]);
    expect(d.getPixel(l, f, 0, 24)).toBe(RED);
    h.undo(d);
    expect(d.height).toBe(8);
    expect(d.getPixel(l, f, 0, 0)).toBe(RED);
  });

  it('shrinking drops pixels outside and undo restores them', () => {
    const { d, l, f, h } = setup(8, 8);
    d.change({ tool: 'p' }).setPixel(l, f, 7, 7, RED);
    const c = d.change({ tool: 'resize' });
    resizeCanvas(c, 4, 4, [0, 0]);
    h.push({ label: 'r', time: 0, info: c.info, ops: c.ops() });
    expect(d.pixels(l, f).size).toBe(0);
    h.undo(d);
    expect(d.getPixel(l, f, 7, 7)).toBe(RED);
  });

  it('scales art and crops to content', () => {
    const { d, l, f } = setup(2, 2);
    d.change({ tool: 'p' }).setPixel(l, f, 1, 1, RED);
    scaleArt(d.change({ tool: 'scale' }), 4, 4);
    expect(d.getPixel(l, f, 2, 2)).toBe(RED);
    expect(d.getPixel(l, f, 3, 3)).toBe(RED);
    expect(d.getPixel(l, f, 1, 1)).toBe(0);
    const b = contentBounds(d)!;
    expect(b).toEqual({ x: 2, y: 2, w: 2, h: 2 });
    cropCanvas(d.change({ tool: 'crop' }), b.x, b.y, b.w, b.h);
    expect(d.width).toBe(2);
    expect(d.getPixel(l, f, 0, 0)).toBe(RED);
  });

  it('adds and removes layers with undo', () => {
    const { d, l, f, h } = setup();
    const c = d.change({ tool: 'layer' });
    c.create('layers', 'L2', { name: 'Two', visible: true, locked: false, opacity: 1, isReference: false, order: 1 });
    c.setPixel('L2', f, 0, 0, RED);
    h.push({ label: 'add', time: 0, info: c.info, ops: c.ops() });
    const c2 = d.change({ tool: 'layer' });
    c2.remove('layers', 'L2');
    h.push({ label: 'rm', time: 0, info: c2.info, ops: c2.ops() });
    expect(d.layers()).toHaveLength(1);
    h.undo(d);
    expect(d.layers()).toHaveLength(2);
    expect(d.getPixel('L2', f, 0, 0)).toBe(RED);
    expect(l).toBeTruthy();
  });

  it('round-trips .pxp and exports PNG', () => {
    const { d, l, f } = setup(4, 3);
    const c = d.change({ tool: 'p' });
    c.setPixel(l, f, 0, 0, RED);
    c.setPixel(l, f, 3, 2, rgba(1, 2, 3, 128));
    const bytes = writePxp(d);
    const { drawing } = readPxp(bytes);
    expect(drawing.width).toBe(4);
    expect(drawing.getPixel(l, f, 0, 0)).toBe(RED);
    expect(drawing.getPixel(l, f, 3, 2)).toBe(rgba(1, 2, 3, 128));
    const png = decodePng(exportPng(d, f, 2));
    expect(png.width).toBe(8);
    expect(png.get(1, 1)).toBe(RED);
  });
});
