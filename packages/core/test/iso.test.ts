import { describe, it, expect } from 'vitest';
import {
  Drawing, IsoGuide, Pt, constrainIso, cropCanvas, defaultGuide, formatGuide, isoBox, isoCell, line, parseGuide, readPxp, resizeCanvas, writePxp,
} from '../src';

const guide = (tile = 16, x = 0, y = 0): IsoGuide => ({ on: true, tile, x, y });

function draw(px: { x: number; y: number; part: string }[], x0: number, y0: number, w: number, h: number) {
  const rows = Array.from({ length: h }, () => Array<string>(w).fill('.'));
  for (const p of px) rows[p.y - y0][p.x - x0] = p.part[0];
  return rows.map((r) => r.join(''));
}

describe('isometric tiles', () => {
  it('cover the plane with equal tiles, also at negative coordinates', () => {
    for (const tile of [4, 12, 32]) {
      const g = guide(tile, 5, -3), counts = new Map<string, number>();
      for (let y = -100; y < 100; y++) for (let x = -200; x < 200; x++) {
        const [c, r] = isoCell(x, y, g);
        if (Math.abs(c) <= 1 && Math.abs(r) <= 1) counts.set(`${c},${r}`, (counts.get(`${c},${r}`) ?? 0) + 1);
      }
      expect([...counts.values()]).toEqual(Array(9).fill((tile * tile) / 4));
    }
  });
  it('rest on the bottom edge, centred, by default', () => {
    const g = defaultGuide(32, 32);
    expect(g).toEqual({ on: true, tile: 32, x: 15, y: 0 });
    expect(isoCell(15, 31, g)).toEqual(isoCell(16, 31, g));
    expect(isoCell(15, 31, g)).not.toEqual(isoCell(15, 32, g));
    expect(defaultGuide(8, 8).tile).toBe(8);
  });
});

describe('lines along the isometric grid', () => {
  it('step two pixels at a time in all four directions, from odd and even starts', () => {
    for (const gx of [0, 1]) for (const sx of [20, 21]) for (const [dx, dy] of [[25, 11], [-25, 11], [25, -13], [-24, -12], [1, 1], [-1, 1]]) {
      const g = guide(16, gx);
      const { start, end } = constrainIso(sx, 20, sx + dx, 20 + dy, g);
      expect(Math.abs(start[0] - sx)).toBeLessThanOrEqual(1);
      const rows = new Map<number, number[]>();
      for (const [x, y] of line(...start, ...end)) rows.set(y, [...(rows.get(y) ?? []), x]);
      for (const xs of rows.values()) {
        expect(xs).toHaveLength(2);
        expect(Math.abs(Math.min(...xs) - gx) % 2).toBe(0); // whole pairs of the grid
      }
    }
  });
  it('also snap to horizontal and vertical', () => {
    expect(constrainIso(3, 3, 20, 4, guide())).toEqual({ start: [3, 3], end: [20, 3] });
    expect(constrainIso(3, 3, 4, 20, guide())).toEqual({ start: [3, 3], end: [3, 20] });
    expect(constrainIso(3, 3, 3, 3, guide())).toEqual({ start: [3, 3], end: [3, 3] });
  });
});

describe('isometric boxes', () => {
  const at: Pt = [0, 0];
  it('draws the three faces', () => {
    expect(draw(isoBox(at, at, 4, true, guide(16, 6)), 0, -4, 14, 12)).toEqual([
      '......tt......',
      '....tttttt....',
      '..tttttttttt..',
      'tttttttttttttt',
      'tttttttttttttt',
      'llttttttttttrr',
      'llllttttttrrrr',
      'llllllttrrrrrr',
      'lllllllrrrrrrr',
      '..lllllrrrrr..',
      '....lllrrr....',
      '......lr......',
    ]);
  });
  it('draws an outline with the inner edges', () => {
    const rows = draw(isoBox(at, at, 4, false, guide(16, 6)), 0, -4, 14, 12);
    expect(rows[0]).toBe('......ll......');
    expect(rows[1]).toBe('....ll..ll....');
    expect(rows[7]).toBe('l.....ll.....l');
    expect(rows[8]).toBe('ll....l.....ll');
  });
  it('is exactly the tiles when flat, in any drag direction', () => {
    const g = guide(16, 3, 2);
    const key = (p: { x: number; y: number }) => `${p.x},${p.y}`;
    const a = isoBox([0, 0], [2, 1], 0, true, g);
    expect(a).toHaveLength(6 * 64);
    for (const p of a) { const [c, r] = isoCell(p.x, p.y, g); expect(c >= 0 && c <= 2 && r >= 0 && r <= 1 && p.part === 'top').toBe(true); }
    expect(isoBox([2, 1], [0, 0], 0, true, g).map(key)).toEqual(a.map(key));
  });
});

describe('storing the guide', () => {
  it('round-trips and rejects junk', () => {
    for (const s of ['iso:32:15:0', 'iso-off:8:-3:-2']) expect(formatGuide(parseGuide(s)!)).toBe(s);
    for (const s of ['iso:30:0:0', 'iso:0:0:0', '', null, 5]) expect(parseGuide(s)).toBeNull();
  });
  it('stays on the art when the canvas changes, and is kept in .pxp files', () => {
    const d = Drawing.create({ width: 32, height: 32, iso: defaultGuide(32, 32) });
    expect(d.iso).toEqual(guide(32, 15, 0));
    resizeCanvas(d.change({ tool: 'resize' }), 48, 40, [1, 1]);
    expect(d.iso).toEqual(guide(32, 31, 8));
    cropCanvas(d.change({ tool: 'crop' }), 10, 3, 20, 20);
    expect(d.iso).toEqual(guide(32, 21, 5));
    expect(readPxp(writePxp(d)).drawing.iso).toEqual(d.iso);
    d.change({ tool: 'g' }).setIso({ ...d.isoGuide!, on: false });
    expect(d.iso).toBeNull();
    expect(d.isoGuide!.x).toBe(21);
  });
});
