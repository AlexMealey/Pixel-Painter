import { describe, it, expect } from 'vitest';
import { line, constrainLine, shapeBox, rectPoints, ellipsePoints, pixelPerfect, brushOffsets, floodMask, Raster, rgba, symmetryPoints, polygonMask, gradientT } from '../src';

describe('geometry', () => {
  it('draws inclusive lines', () => {
    expect(line(0, 0, 3, 0)).toEqual([[0, 0], [1, 0], [2, 0], [3, 0]]);
    expect(line(0, 0, 2, 2)).toEqual([[0, 0], [1, 1], [2, 2]]);
    expect(line(1, 1, 1, 1)).toEqual([[1, 1]]);
  });
  it('constrains lines to pixel-art angles', () => {
    expect(constrainLine(0, 0, 10, 1)).toEqual([10, 0]);
    expect(constrainLine(0, 0, 9, 10)).toEqual([10, 10]);
    expect(constrainLine(0, 0, 10, 5)).toEqual([10, 5]);
    expect(constrainLine(0, 0, -1, -12)).toEqual([0, -12]);
  });
  it('builds square and centred boxes', () => {
    expect(shapeBox(0, 0, 5, 2, true, false)).toEqual({ x0: 0, y0: 0, x1: 5, y1: 5 });
    expect(shapeBox(5, 5, 7, 6, false, true)).toEqual({ x0: 3, y0: 4, x1: 7, y1: 6 });
  });
  it('rect outline vs filled', () => {
    const b = { x0: 0, y0: 0, x1: 2, y1: 2 };
    expect(rectPoints(b, true)).toHaveLength(9);
    expect(rectPoints(b, false)).toHaveLength(8);
  });
  it('ellipse stays inside its box and is symmetric', () => {
    for (const [w, h] of [[8, 8], [7, 5], [16, 4], [2, 2]]) {
      const b = { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
      const pts = ellipsePoints(b, false);
      for (const [x, y] of pts) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThan(w); expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThan(h); }
      const set = new Set(pts.map((p) => p.join()));
      for (const [x, y] of pts) expect(set.has(`${w - 1 - x},${y}`)).toBe(true);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      expect(Math.min(...xs)).toBe(0); expect(Math.max(...xs)).toBe(w - 1);
      expect(Math.min(...ys)).toBe(0); expect(Math.max(...ys)).toBe(h - 1);
    }
    expect(ellipsePoints({ x0: 0, y0: 0, x1: 7, y1: 7 }, true).length).toBeGreaterThan(ellipsePoints({ x0: 0, y0: 0, x1: 7, y1: 7 }, false).length);
  });
  it('pixel-perfect removes L corners', () => {
    expect(pixelPerfect([[0, 0], [1, 0], [1, 1], [2, 1], [2, 2]])).toEqual([[0, 0], [1, 1], [2, 2]]);
    expect(pixelPerfect([[0, 0], [1, 0], [2, 0]])).toEqual([[0, 0], [1, 0], [2, 0]]);
  });
  it('brush sizes', () => {
    expect(brushOffsets(1, 'square')).toEqual([[0, 0]]);
    expect(brushOffsets(3, 'square')).toHaveLength(9);
    expect(brushOffsets(5, 'circle').length).toBeLessThan(25);
  });
  it('flood fills contiguously and globally', () => {
    const r = new Raster(4, 4);
    const wall = rgba(0, 0, 0);
    for (let y = 0; y < 4; y++) r.set(2, y, wall);
    expect(floodMask(r, 0, 0, 0, true).reduce((a, b) => a + b, 0)).toBe(8);
    expect(floodMask(r, 0, 0, 0, false).reduce((a, b) => a + b, 0)).toBe(12);
    expect(floodMask(r, 2, 0, 0, true).reduce((a, b) => a + b, 0)).toBe(4);
  });
  it('mirrors points', () => {
    expect(symmetryPoints(0, 0, { horizontal: true, vertical: true, width: 8, height: 8 })).toHaveLength(4);
    expect(symmetryPoints(3, 0, { horizontal: true, vertical: false, width: 7, height: 8 })).toHaveLength(1);
  });
  it('lasso polygon mask', () => {
    const m = polygonMask(10, 10, [[0, 0], [9, 0], [9, 9], [0, 9]]);
    expect(m.reduce((a, b) => a + b, 0)).toBe(100);
  });
  it('gradient goes 0..1', () => {
    expect(gradientT(0, 0, [0, 0], [10, 0], 4, false)).toBe(0);
    expect(gradientT(10, 0, [0, 0], [10, 0], 4, false)).toBe(1);
  });
});
