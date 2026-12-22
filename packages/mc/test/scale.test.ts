import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import {
  Camera, MC_MODELS, MC_TEMPLATES, boxFaces, createFromTemplate, drawingModel, drawingTemplate, guideRaster, mirrorTexel, modelById,
  modelFaces, modelOutline, modelSolids, pickTexel, scaleModel, templateById, textureScale,
} from '../src';

const cam = (yaw: number, pitch = 0): Camera => ({ yaw, pitch, scale: 10, panX: 0, panY: 0 });

describe('models at higher resolutions', () => {
  it('fit the canvas, never overlap, and mirror back to the same pixel', () => {
    for (const base of MC_MODELS) for (const k of [1, 2, 4]) {
      const m = scaleModel(base, k), w = base.width * k, h = base.height * k;
      const seen = new Uint8Array(w * h);
      let bad = 0;
      for (const f of modelFaces(m)) for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++) {
        if (x >= w || y >= h || seen[y * w + x]) bad++;
        seen[y * w + x] = 1;
        const t = mirrorTexel(m, x, y);
        if (t && mirrorTexel(m, ...t)!.join() !== `${x},${y}`) bad++;
      }
      expect(bad, `${base.id} ×${k}`).toBe(0);
      expect(modelOutline(m).mask).toEqual(seen);
    }
  });
  it('has the outline of a cape and of the elytra beside it', () => {
    const count = (id: string, k: number) => modelOutline(scaleModel(modelById(id)!, k)).mask.reduce((a, b) => a + b, 0);
    expect([count('cape', 1), count('cape', 8), count('cape-elytra', 1), count('cape-elytra', 2)]).toEqual([372, 372 * 64, 892, 892 * 4]);
    expect(modelOutline(modelById('cape')!).bounds).toEqual({ x: 0, y: 0, w: 22, h: 17 });
    expect(modelOutline(modelById('cape-elytra')!).bounds).toEqual({ x: 0, y: 0, w: 46, h: 22 });
  });
  it('only accepts whole multiples of the normal size', () => {
    const cape = modelById('cape')!;
    expect([[64, 32], [128, 64], [512, 256], [128, 32], [96, 48], [32, 16]].map(([w, h]) => textureScale(cape, w, h))).toEqual([1, 2, 8, null, null, null]);
    expect(scaleModel(cape, 2)).toBe(scaleModel(cape, 2)); // the same object, so views don't rebuild
  });
  it('finds the pixel under the pointer on a cape twice the size', () => {
    const solids = modelSolids(scaleModel(modelById('cape')!, 2), { outer: true });
    const { x, y, w, h } = boxFaces(modelById('cape')!.boxes[0], 2).find((f) => f.face === 'front')!;
    expect([x, y, w, h]).toEqual([2, 2, 20, 32]);
    // the middle of the texture pixel right of and below the centre: half a pixel is 0.25 model units
    expect(pickTexel(solids, cam(0), 2.5, 2.5)).toMatchObject({ face: 'front', x: 12, y: 18 });
    expect(pickTexel(solids, cam(0), -47, -77)).toMatchObject({ x: 2, y: 2 });
  });
});

describe('elytra wings', () => {
  const m = modelById('cape-elytra')!;
  const solids = modelSolids(m, { outer: true, hidden: ['Cape'] });
  const wingY = 90; // the wings hang below the cape
  it('show the outside of the wing on both, the right one flipped', () => {
    const left = pickTexel(solids, cam(0), -100, wingY)!, right = pickTexel(solids, cam(0), 100, wingY)!;
    expect([left.solid.box.name, right.solid.box.name]).toEqual(['Left wing', 'Right wing']);
    // outside at (36, 2); the same distance from the middle is the same pixel
    expect([left.area.x, left.area.y, left.x]).toEqual([36, 2, 36]);
    expect([right.x, right.y]).toEqual([left.x, left.y]);
    expect(pickTexel(solids, cam(180), 100, wingY)).toMatchObject({ face: 'back', area: { x: 24, y: 2 } });
  });
  it('join up at their edges: the neighbour of the outside is the edge beside it', () => {
    // box UV order around the wing: right edge 22, inside 24, left edge 34, outside 36
    const [l, r] = m.boxes.filter((b) => b.part === 'Wings').map((b) => Object.fromEntries(boxFaces(b).map((f) => [f.face, f])));
    expect([l.front.x, l.right.x, l.back.x, l.left.x]).toEqual([36, 34, 24, 22]);
    expect([r.front.x, r.left.x, r.back.x, r.right.x]).toEqual([36, 34, 24, 22]);
    expect([l.front.flipX, r.front.flipX, r.left.flipX]).toEqual([undefined, true, true]);
  });
});

describe('templates at higher resolutions', () => {
  it('creates every offered size with its model at that scale', () => {
    for (const t of MC_TEMPLATES) for (const k of t.scales ?? [1]) {
      expect(Math.max(t.width, t.height) * k, t.id).toBeLessThanOrEqual(512);
      if (!t.model || k > 2) continue;
      const d = createFromTemplate(t, new Y.Doc(), 'x', k);
      expect([d.width, d.height, drawingTemplate(d)?.id]).toEqual([t.width * k, t.height * k, t.id]);
      expect(drawingModel(d)).toMatchObject({ fits: true, model: { id: t.model } });
      expect(drawingModel(d)!.model.scale ?? 1).toBe(k);
    }
  });
  it('keeps the largest cape small enough to sync, even fully painted', () => {
    const d = createFromTemplate(templateById('cape-elytra')!, new Y.Doc(), 'x', 8);
    expect(Y.encodeStateAsUpdate(d.doc).length).toBeLessThan(400 * 1024); // the guide alone
    const { mask } = modelOutline(drawingModel(d)!.model), layer = d.layers().find((l) => !l.isReference)!.id, frame = d.frames()[0].id;
    const c = d.change({ tool: 'x' });
    c.run(() => mask.forEach((v, i) => { if (v) c.setPixel(layer, frame, i % 512, (i / 512) | 0, 0x3f9b8fff); }));
    expect(Y.encodeStateAsUpdate(d.doc).length).toBeLessThan(3 * 1024 * 1024);
  });
  it('still fills the guide up to 4×, and only rims above', () => {
    const at = (k: number, edges: boolean) => guideRaster(scaleModel(modelById('cape')!, k), edges);
    expect([at(4, false).get(20, 40) & 255, at(8, true).get(8, 8) & 255, at(8, true).get(48, 72)]).toEqual([255, 255, 0]);
  });
  it('still knows the old HD block templates', () => {
    for (const id of ['block-32', 'block-64', 'block-128']) expect(templateById(id)?.block).toBe(true);
  });
});
