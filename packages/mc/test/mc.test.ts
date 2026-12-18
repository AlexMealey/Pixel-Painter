import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate';
import { Raster, rgba, encodePng, decodePng } from '@pp/core';
import {
  boxFaces, modelById, modelFaces, guideRaster, packMcmeta, parseFormat, buildResourcePack, listPackTextures, textureFrames,
  animationMcmeta, drawingFromFrames, textureFile, pathFromFile, validPath, createFromTemplate, templateById, drawingTemplate, MC_VERSIONS,
} from '../src';

describe('box UV layout', () => {
  it('matches the standard player skin layout', () => {
    const head = modelById('skin-classic')!.boxes[0];
    const at = Object.fromEntries(boxFaces(head).map((f) => [f.face, [f.x, f.y, f.w, f.h]]));
    expect(at).toEqual({ top: [8, 0, 8, 8], bottom: [16, 0, 8, 8], right: [0, 8, 8, 8], front: [8, 8, 8, 8], left: [16, 8, 8, 8], back: [24, 8, 8, 8] });
    const slimArm = modelById('skin-slim')!.boxes.find((b) => b.name === 'Left arm')!;
    expect(boxFaces(slimArm).find((f) => f.face === 'front')).toMatchObject({ x: 36, y: 52, w: 3, h: 12 });
  });
  it('stays inside the texture and never overlaps', () => {
    for (const id of ['skin-classic', 'skin-slim', 'cape', 'creeper']) {
      const m = modelById(id)!;
      const owner = new Map<number, string>();
      for (const f of modelFaces(m)) for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++) {
        expect(x < m.width && y < m.height, `${id} ${f.label}`).toBe(true);
        expect(owner.get(y * m.width + x), `${id} ${f.label}`).toBeUndefined();
        owner.set(y * m.width + x, f.label);
      }
    }
    expect(modelFaces(modelById('creeper')!).filter((f) => f.label.startsWith('Legs'))).toHaveLength(6);
  });
  it('makes a guide that colours only the used areas', () => {
    const g = guideRaster(modelById('skin-classic')!);
    expect(g.get(8, 8) & 255).toBe(255); // head front
    expect(g.get(0, 0)).toBe(0); // unused corner
    expect(g.get(56, 16)).toBe(0); // unused area right of the arm
  });
});

describe('templates', () => {
  it('creates a skin with a locked reference guide under the texture layer', () => {
    const d = createFromTemplate(templateById('skin-slim')!, new Y.Doc(), 'My skin');
    expect([d.width, d.height, d.name]).toEqual([64, 64, 'My skin']);
    d.change({ tool: 'g' }).setIso({ on: true, tile: 16, x: 0, y: 0 });
    expect([drawingTemplate(d)?.id, d.iso?.tile]).toEqual(['skin-slim', 16]);
    const [guide, tex] = d.layers();
    expect([guide.name, guide.isReference, guide.locked, tex.name]).toEqual(['UV guide', true, true, 'Texture']);
    expect(d.getPixel(guide.id, d.frames()[0].id, 8, 8)).not.toBe(0);
    expect(drawingTemplate(d)?.id).toBe('skin-slim');
    expect(createFromTemplate(templateById('block')!, new Y.Doc(), 'b').layers()).toHaveLength(1);
  });
});

describe('pack.mcmeta and paths', () => {
  it('uses pack_format before 1.21.9 and min/max_format after', () => {
    expect(packMcmeta([15, 0], 'x')).toEqual({ pack: { description: 'x', pack_format: 15 } });
    expect(packMcmeta([69, 0], 'x')).toEqual({ pack: { description: 'x', min_format: 69, max_format: 69 } });
    expect(packMcmeta([97, 1], 'x')).toEqual({ pack: { description: 'x', min_format: [97, 1], max_format: 97 } });
    expect(parseFormat('97.1')).toEqual([97, 1]);
    expect(parseFormat('46')).toEqual([46, 0]);
    expect(parseFormat('x')).toBeNull();
    const formats = MC_VERSIONS.map((v) => v.format[0] * 1000 + v.format[1]);
    expect([...formats].sort((a, b) => b - a)).toEqual(formats);
  });
  it('maps texture paths to files', () => {
    expect(textureFile('block/stone')).toBe('assets/minecraft/textures/block/stone.png');
    expect(textureFile('mymod:item/gem')).toBe('assets/mymod/textures/item/gem.png');
    expect(pathFromFile('assets/mymod/textures/item/gem.png')).toBe('mymod:item/gem');
    expect(['block/stone', 'mymod:item/a_b-c.d'].every(validPath)).toBe(true);
    expect(['Block/Stone', '../x', 'block/../x', '/block/x', 'block//x', ''].some(validPath)).toBe(false);
  });
  it('writes animation timing in ticks', () => {
    expect(animationMcmeta([100, 100], 16, 16)).toEqual({ animation: { frametime: 2 } });
    expect(animationMcmeta([50, 200], 16, 8)).toEqual({ animation: { frames: [{ index: 0, time: 1 }, { index: 1, time: 4 }], width: 16, height: 8 } });
  });
});

describe('resource packs', () => {
  const tex = (c: number) => new Raster(16, 16).fill(c);
  const RED = rgba(255, 0, 0), BLUE = rgba(0, 0, 255);
  it('builds a pack and reads it back, animations included', () => {
    const { zip, files, warnings } = buildResourcePack({
      description: 'My pack', format: [46, 0], icon: new Raster(16, 16).fill(RED),
      textures: [
        { path: 'block/stone', frames: [tex(RED)], durations: [100] },
        { path: 'block/magma', frames: [tex(RED), tex(BLUE)], durations: [100, 300] },
        { path: 'block/stone', frames: [tex(BLUE)], durations: [100] },
        { path: 'Bad Path', frames: [tex(BLUE)], durations: [100] },
        { path: 'item/odd', frames: [new Raster(12, 12)], durations: [100] },
      ],
    });
    expect(files).toEqual(['assets/minecraft/textures/block/magma.png', 'assets/minecraft/textures/block/magma.png.mcmeta',
      'assets/minecraft/textures/block/stone.png', 'assets/minecraft/textures/item/odd.png', 'pack.mcmeta', 'pack.png']);
    expect(warnings.join('\n')).toMatch(/Two drawings use block\/stone[\s\S]*Bad Path[\s\S]*12 pixels wide/);
    const raw = unzipSync(zip);
    expect(JSON.parse(strFromU8(raw['pack.mcmeta']))).toEqual({ pack: { description: 'My pack', pack_format: 46 } });
    expect(decodePng(raw['pack.png']).width).toBe(64);
    expect(decodePng(raw['assets/minecraft/textures/block/stone.png']).get(0, 0)).toBe(RED);

    const found = listPackTextures(zip);
    expect(found.map((f) => f.path)).toEqual(['block/magma', 'block/stone', 'item/odd']);
    const magma = textureFrames(found[0]);
    expect(magma.frames.map((f) => f.get(0, 0))).toEqual([RED, BLUE]);
    expect(magma.durations).toEqual([100, 300]);
    const d = drawingFromFrames(magma.frames, magma.durations, new Y.Doc(), 'magma');
    const fs = d.frames(), l = d.layers()[0].id;
    expect(fs.map((f) => f.duration)).toEqual([100, 300]);
    expect([d.getPixel(l, fs[0].id, 3, 3), d.getPixel(l, fs[1].id, 3, 3)]).toEqual([RED, BLUE]);
  });
  it('follows frame order, frametime and modded namespaces from other packs', () => {
    const strip = new Raster(8, 24);
    strip.drawOver(new Raster(8, 8).fill(RED), 0, 0); strip.drawOver(new Raster(8, 8).fill(BLUE), 0, 8);
    const zip = zipSync({
      'assets/mymod/textures/block/lamp.png': encodePng(strip),
      'assets/mymod/textures/block/lamp.png.mcmeta': strToU8(JSON.stringify({ animation: { frametime: 3, frames: [1, { index: 0, time: 10 }, 7] } })),
      'assets/minecraft/sounds/x.ogg': new Uint8Array(3),
      'data/x.json': strToU8('{}'),
    });
    const [lamp] = listPackTextures(zip);
    const t = textureFrames(lamp);
    expect(t.path).toBe('mymod:block/lamp');
    expect(t.frames.map((f) => f.get(0, 0))).toEqual([BLUE, RED]);
    expect(t.durations).toEqual([150, 500]);
  });
});
