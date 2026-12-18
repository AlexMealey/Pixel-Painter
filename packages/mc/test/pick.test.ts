import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate';
import { readPxp, writePxp } from '@pp/core';
import {
  Camera, MC_MODELS, blockSolid, boxFaces, createFromTemplate, drawingTemplate, mirrorTexel, modelById, modelFaces, modelParts, modelSolids,
  pickTexel, templateById,
} from '../src';

const skin = modelById('skin-classic')!;
const body = modelSolids(skin, { outer: false });
const outer = modelSolids(skin, { outer: true }).filter((s) => s.box.overlay);
const cam = (yaw = 0, pitch = 0, extra: Partial<Camera> = {}): Camera => ({ yaw, pitch, scale: 10, panX: 0, panY: 0, ...extra });

describe('picking on the model', () => {
  // the head is centred 12 units above the middle of the model
  const at = (c: Camera, dx = 0, dy = 0, solids = body) => {
    const h = pickTexel(solids, c, dx * 10, dy * 10);
    return h && [h.solid.box.name, h.face, h.x, h.y];
  };
  it('finds the right pixel on the head from every side', () => {
    expect(at(cam(0), -3.5, -15.5)).toEqual(['Head', 'front', 8, 8]);
    expect(at(cam(0), 3.5, -8.6)).toEqual(['Head', 'front', 15, 15]);
    expect(at(cam(180), -3.5, -15.5)).toEqual(['Head', 'back', 24, 8]);
    expect(at(cam(90), -3.5, -15.5)).toEqual(['Head', 'right', 0, 8]); // the model's right side, back edge on the left
    expect(at(cam(-90), -3.5, -15.5)).toEqual(['Head', 'left', 16, 8]);
    expect(at(cam(0, -90), -3.5, -3.5)).toEqual(['Head', 'top', 8, 0]);
    expect(at(cam(0, 90), -1, 1)?.slice(0, 2)).toEqual(['Right leg', 'bottom']);
    expect(at(cam(0), 20, 0)).toBeNull();
  });
  it('hits the nearest part, and what lies behind a hidden one', () => {
    expect(at(cam(90), 0, 0)?.[0]).toBe('Right arm');
    const noArm = modelSolids(skin, { outer: false, hidden: ['Right arm'] });
    expect(at(cam(90), 0, 0, noArm)?.slice(0, 2)).toEqual(['Body', 'right']);
    expect(modelSolids(skin, { outer: true, hidden: ['Right arm'] })).toHaveLength(10);
    expect(modelParts(skin)).toEqual(['Head', 'Body', 'Right arm', 'Left arm', 'Right leg', 'Left leg']);
  });
  it('keeps body and outer layer apart', () => {
    expect(at(cam(0), -3.5, -16.5, outer)).toEqual(['Hat', 'front', 40, 8]);
    expect(at(cam(0), -3.5, -15.5, [...body, ...outer])?.[0]).toBe('Hat');
  });
  it('follows pan and zoom', () => {
    const c = cam(0, 0, { scale: 20, panX: 100, panY: -50 });
    const h = pickTexel(body, c, -3.5 * 20 + 100, -15.5 * 20 - 50)!;
    expect([h.x, h.y]).toEqual([8, 8]);
  });
  it('covers a block with the whole texture and marks faces of other textures', () => {
    const b = [blockSolid(32, 32, ['top'])];
    const h = pickTexel(b, cam(0), -8.3 * 10, 8.3 * 10)!; // the near side looks a little larger
    expect([h.face, h.x, h.y, h.locked]).toEqual(['front', 0, 31, false]);
    expect(pickTexel(b, cam(0, -90), 0, 0)).toMatchObject({ face: 'top', locked: true });
  });
});

describe('mirroring on the model', () => {
  it('is its own inverse on every used pixel of every model', () => {
    for (const m of MC_MODELS) for (const f of modelFaces(m)) for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++) {
      const t = mirrorTexel(m, x, y);
      expect(t, `${m.id} ${f.label}`).not.toBeNull();
      expect(mirrorTexel(m, ...t!)).toEqual([x, y]);
    }
  });
  it('pairs arms, halves of the face, and stays on the same layer', () => {
    expect(mirrorTexel(skin, 8, 10)).toEqual([15, 10]);
    const face = (box: string, name: string) => boxFaces(skin.boxes.find((b) => b.name === box)!).find((f) => f.face === name)!;
    const right = face('Right arm', 'right'), left = face('Left arm', 'left');
    expect(mirrorTexel(skin, right.x, right.y)).toEqual([left.x + 3, left.y]); // back edge to back edge
    const sleeve = face('Right sleeve', 'front'), other = face('Left sleeve', 'front');
    expect(mirrorTexel(skin, sleeve.x, sleeve.y)).toEqual([other.x + 3, other.y]);
    expect(mirrorTexel(skin, 0, 0)).toBeNull();
  });
});

describe('.pxp copies', () => {
  it('keep the template, so a copied skin still has its 3D model', () => {
    const d = createFromTemplate(templateById('skin-slim')!, new Y.Doc(), 'a');
    const bytes = writePxp(d);
    expect(drawingTemplate(readPxp(bytes).drawing)?.id).toBe('skin-slim');
    const files = unzipSync(bytes);
    const manifest = JSON.parse(strFromU8(files['manifest.json']));
    for (const guide of [undefined, 7, 'Not An Id', 'x'.repeat(99)]) {
      files['manifest.json'] = strToU8(JSON.stringify({ ...manifest, guide }));
      expect(readPxp(zipSync(files)).drawing.meta.has('guide')).toBe(false);
    }
  });
});
