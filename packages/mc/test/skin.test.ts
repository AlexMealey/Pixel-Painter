import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { History, Raster, writeRaster } from '@pp/core';
import {
  CAPE_PATH, ELYTRA_PATH, SkinId, boxFaces, buildResourcePack, convertArms, convertSkin, createFromTemplate, detectSkin, drawingTemplate, guideRaster,
  listPackTextures, modelById, pathFromFile, scaleModel, setDrawingModel, templateById, textureFile, validPaths,
} from '../src';

/** A skin with a different colour for every pixel of the body, and sleeves on the arms. */
function skin(id: SkinId, k = 1, empty = 0) {
  const r = new Raster(64 * k, 64 * k).fill(empty);
  for (const b of modelById(id)!.boxes) if (!b.overlay || b.name.includes('sleeve'))
    for (const f of boxFaces(b, k)) for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++) r.set(x, y, ((x + 1) << 24 | (y + 1) << 16 | 0x40ff) >>> 0);
  return r;
}
const face = (r: Raster, id: SkinId, box: string, side: string) => {
  const f = boxFaces(modelById(id)!.boxes.find((b) => b.name === box)!).find((x) => x.face === side)!;
  return Array.from({ length: f.w }, (_, i) => r.get(f.x + i, f.y) >>> 24);
};

describe('recognising skins', () => {
  it('tells slim from classic, at any size and with filled empty areas', () => {
    for (const id of ['skin-classic', 'skin-slim'] as const) for (const k of [1, 2]) for (const empty of [0, 0x000000ff, 0xffffffff, 0x336699ff])
      expect(detectSkin(skin(id, k, empty)), `${id} ×${k} on ${empty.toString(16)}`).toBe(id);
  });
  it('allows a few stray pixels in the empty strips', () => {
    const r = skin('skin-slim', 1, 0x000000ff);
    r.set(42, 48, 0x030303ff);
    expect(detectSkin(r)).toBe('skin-slim');
  });
  it('is not fooled by plain arms, or by images that are no skins', () => {
    const black = skin('skin-classic');
    for (const b of modelById('skin-classic')!.boxes) if (b.name.endsWith(' arm')) for (const f of boxFaces(b)) for (let y = f.y; y < f.y + f.h; y++) black.data.fill(0x000000ff, y * 64 + f.x, y * 64 + f.x + f.w);
    expect(detectSkin(black)).toBe('skin-classic');
    const photo = new Raster(64, 64);
    photo.data.forEach((_, i) => { photo.data[i] = ((i * 2654435761) | 255) >>> 0; });
    expect([photo, new Raster(64, 64), new Raster(64, 64).fill(0xff0000ff), new Raster(64, 32).fill(0xff0000ff), new Raster(16, 16)].map(detectSkin)).toEqual([null, null, null, null, null]);
  });
});

describe('converting arms', () => {
  it('leaves out the column second from the body, on both sides of each arm', () => {
    const classic = skin('skin-classic'), slim = convertArms(classic, 'skin-slim');
    const pick = (box: string, side: string, cols: number[]) => { const c = face(classic, 'skin-classic', box, side); return cols.map((i) => c[i]); };
    expect(face(slim, 'skin-slim', 'Right arm', 'front')).toEqual(pick('Right arm', 'front', [0, 1, 3]));
    expect(face(slim, 'skin-slim', 'Right arm', 'back')).toEqual(pick('Right arm', 'back', [0, 2, 3]));
    expect(face(slim, 'skin-slim', 'Left arm', 'front')).toEqual(pick('Left arm', 'front', [0, 2, 3]));
    expect(face(slim, 'skin-slim', 'Left sleeve', 'left')).toEqual(pick('Left sleeve', 'left', [0, 1, 2, 3]));
    expect(detectSkin(slim)).toBe('skin-slim');
    expect(face(slim, 'skin-slim', 'Head', 'front')).toEqual(face(classic, 'skin-classic', 'Head', 'front'));
  });
  it('gives back the same slim skin after going to classic and back', () => {
    for (const k of [1, 2]) {
      const slim = skin('skin-slim', k), classic = convertArms(slim, 'skin-classic');
      expect(detectSkin(classic)).toBe('skin-classic');
      expect(convertArms(classic, 'skin-slim').data).toEqual(slim.data);
    }
  });
  it('converts every layer and frame with the guide, and undoes in one step', () => {
    const d = createFromTemplate(templateById('skin-classic')!, new Y.Doc(), 'x', 2);
    const [guide, art] = d.layers().map((l) => l.id), h = new History();
    const setup = d.change({ tool: 'x' });
    setup.create('frames', 'second', { duration: 100, order: 5 });
    const frames = d.frames().map((f) => f.id);
    for (const f of frames) writeRaster(setup, art, f, skin('skin-classic', 2));
    const c = d.change({ tool: 'convert' });
    c.run(() => convertSkin(c, 'skin-slim'));
    h.push({ label: 'convert', time: 0, info: c.info, ops: c.ops() });
    const at = (id: SkinId) => guideRaster(scaleModel(modelById(id)!, 2)).data;
    expect(drawingTemplate(d)?.id).toBe('skin-slim');
    expect(frames.map((f) => detectSkin(d.readRaster(art, f)))).toEqual(['skin-slim', 'skin-slim']);
    expect(d.readRaster(guide, frames[0]).data).toEqual(at('skin-slim'));
    h.undo(d);
    expect(drawingTemplate(d)?.id).toBe('skin-classic');
    expect(d.readRaster(art, frames[1]).data).toEqual(skin('skin-classic', 2).data);
    expect(d.readRaster(guide, frames[0]).data).toEqual(at('skin-classic'));
  });
  it('leaves an edited guide layer alone when the model changes', () => {
    const d = createFromTemplate(templateById('skin-classic')!, new Y.Doc(), 'x'), guide = d.layers()[0].id, frame = d.frames()[0].id;
    const c = d.change({ tool: 'x' });
    c.setPixel(guide, frame, 0, 0, 0x123456ff);
    const before = d.readRaster(guide, frame).data.slice();
    setDrawingModel(c, 'skin-slim');
    expect(d.readRaster(guide, frame).data).toEqual(before);
    setDrawingModel(c, undefined);
    expect(drawingTemplate(d)).toBeUndefined();
  });
});

describe('capes in a resource pack', () => {
  const cape = { frames: [new Raster(64, 32).fill(0xff0000ff)], durations: [100] };
  const build = (format: number, paths: string[], t = cape) => buildResourcePack({ description: '', format: [format, 0], textures: paths.map((path) => ({ ...t, path })) });
  it('puts the elytra where each version looks for it, whichever path was entered', () => {
    for (const path of [ELYTRA_PATH, 'entity/elytra']) {
      expect(build(34, [path]).files).toContain('assets/minecraft/textures/entity/elytra.png');
      expect(build(42, [path]).files).toContain('assets/minecraft/textures/entity/equipment/wings/elytra.png');
    }
    expect(build(46, [ELYTRA_PATH, 'entity/elytra']).warnings.join()).toMatch(/Two drawings use/);
  });
  it('writes the CapeChanger file outside the textures folder and reads it back', () => {
    const { zip, files, warnings } = build(22, [CAPE_PATH, ELYTRA_PATH]);
    expect([files.includes('assets/capechanger/cape.png'), warnings]).toEqual([true, []]);
    expect(pathFromFile(textureFile(CAPE_PATH))).toBe(CAPE_PATH);
    expect(listPackTextures(zip).map((t) => t.path)).toEqual([CAPE_PATH, 'entity/elytra']);
  });
  it('uses the first frame of an animated cape, and warns about that and odd shapes', () => {
    const r = new Raster(64, 64).fill(0xff0000ff);
    const { files, warnings } = build(46, [ELYTRA_PATH], { frames: [r, r], durations: [100, 100] });
    expect(files.some((f) => f.endsWith('.png.mcmeta'))).toBe(false);
    expect(warnings.join()).toMatch(/twice as wide[\s\S]*first frame/);
  });
  it('accepts several paths for one drawing', () => {
    expect(['', 'block/stone', `${CAPE_PATH} ${ELYTRA_PATH}`, 'block/stone Bad', '../x'].map(validPaths)).toEqual([true, true, true, false, false]);
  });
});
