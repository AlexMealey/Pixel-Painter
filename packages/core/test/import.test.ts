import { describe, it, expect } from 'vitest';
import { Raster, rgba, importImage, medianCut, mapToPalette, parsePalette, serializePalette, BUILTIN_PALETTES, extract, rotate90, flipH, rectMask } from '../src';

const RED = rgba(255, 0, 0), BLUE = rgba(0, 0, 255);

describe('image import', () => {
  const src = new Raster(4, 2);
  for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) src.set(x, y, x < 2 ? RED : BLUE);

  it('fits with letterbox', () => {
    const out = importImage(src, { width: 4, height: 4, fit: 'fit', resample: 'nearest', color: { kind: 'keep' }, dither: 'none', alphaThreshold: null });
    expect(out.get(0, 0)).toBe(0);
    expect(out.get(0, 1)).toBe(RED);
    expect(out.get(3, 2)).toBe(BLUE);
  });
  it('fills by cropping', () => {
    const out = importImage(src, { width: 2, height: 2, fit: 'fill', resample: 'nearest', color: { kind: 'keep' }, dither: 'none', alphaThreshold: null });
    expect(out.get(0, 0)).toBe(RED);
    expect(out.get(1, 0)).toBe(BLUE);
  });
  it('box downscale averages', () => {
    const out = importImage(src, { width: 1, height: 1, fit: 'stretch', resample: 'box', color: { kind: 'keep' }, dither: 'none', alphaThreshold: null });
    expect(out.get(0, 0)).toBe(rgba(128, 0, 128));
  });
  it('quantizes and maps to palette', () => {
    expect(medianCut(src, 2).sort()).toEqual([RED, BLUE].sort());
    const mapped = mapToPalette(src, [rgba(200, 0, 0), rgba(0, 0, 200)], 'floyd-steinberg');
    expect(mapped.get(0, 0)).toBe(rgba(200, 0, 0));
  });
});

describe('palettes', () => {
  it('round-trips gpl, pal and hex', () => {
    const p = BUILTIN_PALETTES[0];
    for (const fmt of ['gpl', 'pal', 'hex'] as const) expect(parsePalette(serializePalette(p, fmt)).colors).toEqual(p.colors);
  });
});

describe('selection', () => {
  it('extracts and rotates', () => {
    const r = new Raster(4, 4);
    r.set(1, 1, RED); r.set(2, 1, BLUE);
    const f = extract(r, rectMask(4, 4, 1, 1, 2, 1))!;
    expect(f).toMatchObject({ x: 1, y: 1 });
    expect(f.raster.width).toBe(2);
    const rot = rotate90(f.raster);
    expect(rot.width).toBe(1);
    expect(rot.get(0, 0)).toBe(RED);
    expect(flipH(f.raster).get(0, 0)).toBe(BLUE);
  });
});
