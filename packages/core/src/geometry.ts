import { Raster } from './raster';
import { RGBA, colorsMatch } from './color';

export type Pt = [number, number];

/** Bresenham line, inclusive of both ends. */
export function line(x0: number, y0: number, x1: number, y1: number): Pt[] {
  const pts: Pt[] = [];
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    pts.push([x0, y0]);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
  return pts;
}

/** Directions a constrained line may take: horizontal, 2:1, 1:1, 1:2, vertical (pixel-art friendly). */
const LINE_DIRS: Pt[] = [[1, 0], [2, 1], [1, 1], [1, 2], [0, 1]];

/** Snap the end point so the line from start runs along a clean pixel-art angle. */
export function constrainLine(x0: number, y0: number, x1: number, y1: number): Pt {
  const vx = x1 - x0, vy = y1 - y0;
  if (vx === 0 && vy === 0) return [x1, y1];
  const ax = Math.abs(vx), ay = Math.abs(vy);
  let best: Pt = [1, 0], bestCos = -2;
  for (const d of LINE_DIRS) {
    const cos = (ax * d[0] + ay * d[1]) / (Math.hypot(ax, ay) * Math.hypot(d[0], d[1]));
    if (cos > bestCos) { bestCos = cos; best = d; }
  }
  const k = Math.round((ax * best[0] + ay * best[1]) / (best[0] * best[0] + best[1] * best[1]));
  return [x0 + Math.sign(vx || 1) * best[0] * k, y0 + Math.sign(vy || 1) * best[1] * k];
}

export interface ShapeBox { x0: number; y0: number; x1: number; y1: number }

/** Turn a drag (start → current) into a shape box, honouring square and from-centre constraints. */
export function shapeBox(sx: number, sy: number, ex: number, ey: number, square: boolean, fromCenter: boolean): ShapeBox {
  let dx = ex - sx, dy = ey - sy;
  if (square) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * m;
    dy = Math.sign(dy || 1) * m;
  }
  if (fromCenter) return norm({ x0: sx - dx, y0: sy - dy, x1: sx + dx, y1: sy + dy });
  return norm({ x0: sx, y0: sy, x1: sx + dx, y1: sy + dy });
}

function norm(b: ShapeBox): ShapeBox {
  return { x0: Math.min(b.x0, b.x1), y0: Math.min(b.y0, b.y1), x1: Math.max(b.x0, b.x1), y1: Math.max(b.y0, b.y1) };
}

export function rectPoints(b: ShapeBox, filled: boolean): Pt[] {
  const pts: Pt[] = [];
  for (let y = b.y0; y <= b.y1; y++)
    for (let x = b.x0; x <= b.x1; x++)
      if (filled || y === b.y0 || y === b.y1 || x === b.x0 || x === b.x1) pts.push([x, y]);
  return pts;
}

/** Ellipse inscribed in a box (Zingl's algorithm; handles even sizes). */
export function ellipsePoints(b: ShapeBox, filled: boolean): Pt[] {
  let { x0, y0, x1, y1 } = b;
  const out = new Map<string, Pt>();
  const put = (x: number, y: number) => out.set(x + ',' + y, [x, y]);
  let a = Math.abs(x1 - x0);
  const bb = Math.abs(y1 - y0);
  let b1 = bb & 1;
  let dx = 4 * (1 - a) * bb * bb, dy = 4 * (b1 + 1) * a * a;
  let err = dx + dy + b1 * a * a, e2;
  y0 += (bb + 1) >> 1;
  y1 = y0 - b1;
  a = 8 * a * a;
  b1 = 8 * bb * bb;
  do {
    put(x1, y0); put(x0, y0); put(x0, y1); put(x1, y1);
    e2 = 2 * err;
    if (e2 <= dy) { y0++; y1--; err += dy += a; }
    if (e2 >= dx || 2 * err > dy) { x0++; x1--; err += dx += b1; }
  } while (x0 <= x1);
  while (y0 - y1 <= bb) {
    put(x0 - 1, y0); put(x1 + 1, y0++);
    put(x0 - 1, y1); put(x1 + 1, y1--);
  }
  const pts = [...out.values()];
  if (!filled) return pts;
  const rows = new Map<number, [number, number]>();
  for (const [x, y] of pts) {
    const r = rows.get(y);
    if (!r) rows.set(y, [x, x]);
    else { r[0] = Math.min(r[0], x); r[1] = Math.max(r[1], x); }
  }
  const filledPts: Pt[] = [];
  for (const [y, [lo, hi]] of rows) for (let x = lo; x <= hi; x++) filledPts.push([x, y]);
  return filledPts;
}

/** True if b is an "L corner" between a and c that pixel-perfect mode should drop. */
export function isLCorner(a: Pt, b: Pt, c: Pt): boolean {
  return (a[0] === b[0] || a[1] === b[1]) && (c[0] === b[0] || c[1] === b[1]) && a[0] !== c[0] && a[1] !== c[1];
}

/** Remove L-shaped corners from a freehand path so diagonals stay one pixel wide. */
export function pixelPerfect(path: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of path) {
    if (out.length && out[out.length - 1][0] === p[0] && out[out.length - 1][1] === p[1]) continue;
    out.push(p);
    if (out.length >= 3 && isLCorner(out[out.length - 3], out[out.length - 2], out[out.length - 1])) out.splice(out.length - 2, 1);
  }
  return out;
}

export type BrushShape = 'square' | 'circle';

const stampCache = new Map<string, Pt[]>();
/** Offsets covered by a brush of `size` pixels. */
export function brushOffsets(size: number, shape: BrushShape): Pt[] {
  size = Math.max(1, Math.round(size));
  const key = size + shape;
  const hit = stampCache.get(key);
  if (hit) return hit;
  const pts: Pt[] = [];
  const lo = -Math.floor((size - 1) / 2) || 0, hi = lo + size - 1;
  const c = (lo + hi) / 2, r = size / 2;
  for (let y = lo; y <= hi; y++)
    for (let x = lo; x <= hi; x++)
      if (shape === 'square' || size <= 2 || (x - c) ** 2 + (y - c) ** 2 <= r * r - 0.25) pts.push([x, y]);
  stampCache.set(key, pts);
  return pts;
}

export interface SymmetryOpts { horizontal: boolean; vertical: boolean; width: number; height: number }

/** Mirror a point across the canvas centre lines. Returns the point itself plus its mirrors (deduplicated). */
export function symmetryPoints(x: number, y: number, s: SymmetryOpts): Pt[] {
  const pts: Pt[] = [[x, y]];
  const mx = s.width - 1 - x, my = s.height - 1 - y;
  if (s.horizontal) pts.push([mx, y]);
  if (s.vertical) pts.push([x, my]);
  if (s.horizontal && s.vertical) pts.push([mx, my]);
  const seen = new Set<string>();
  return pts.filter((p) => { const k = p[0] + ',' + p[1]; if (seen.has(k)) return false; seen.add(k); return true; });
}

export function wrap(x: number, y: number, w: number, h: number): Pt {
  return [((x % w) + w) % w, ((y % h) + h) % h];
}

/**
 * Flood fill. Returns a mask (1 = fill) of pixels matching the colour at (x, y).
 * contiguous=false selects every matching pixel. `limit` optionally restricts to a mask.
 */
export function floodMask(r: Raster, x: number, y: number, tolerance: number, contiguous: boolean, limit?: Uint8Array | null): Uint8Array {
  const w = r.width, h = r.height;
  const mask = new Uint8Array(w * h);
  if (!r.inBounds(x, y)) return mask;
  const target: RGBA = r.get(x, y);
  const ok = (i: number) => !mask[i] && (!limit || limit[i]) && colorsMatch(r.data[i], target, tolerance);
  if (!contiguous) {
    for (let i = 0; i < w * h; i++) if (ok(i)) mask[i] = 1;
    return mask;
  }
  const stack: number[] = [y * w + x];
  while (stack.length) {
    const i = stack.pop()!;
    if (!ok(i)) continue;
    const py = (i / w) | 0;
    let lx = i - py * w, rx = lx;
    while (lx > 0 && ok(py * w + lx - 1)) lx--;
    while (rx < w - 1 && ok(py * w + rx + 1)) rx++;
    for (let px = lx; px <= rx; px++) {
      mask[py * w + px] = 1;
      if (py > 0 && ok((py - 1) * w + px)) stack.push((py - 1) * w + px);
      if (py < h - 1 && ok((py + 1) * w + px)) stack.push((py + 1) * w + px);
    }
  }
  return mask;
}

/** 4x4 Bayer matrix, values 0..15. */
export const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** Ordered-dither test: is pixel (x, y) "on" at density level 0..16? */
export function ditherOn(x: number, y: number, level: number): boolean {
  return BAYER4[((y % 4) + 4) % 4][((x % 4) + 4) % 4] < level;
}

/**
 * Linear gradient from p0 to p1 quantised to `steps` bands, with ordered dithering between bands.
 * Returns t in [0,1] for pixel (x, y), already dithered to a band.
 */
export function gradientT(x: number, y: number, p0: Pt, p1: Pt, steps: number, dither: boolean): number {
  const vx = p1[0] - p0[0], vy = p1[1] - p0[1];
  const len2 = vx * vx + vy * vy || 1;
  let t = ((x - p0[0]) * vx + (y - p0[1]) * vy) / len2;
  t = Math.min(1, Math.max(0, t));
  const n = Math.max(2, steps) - 1;
  const scaled = t * n;
  let band = Math.floor(scaled);
  const frac = scaled - band;
  if (dither ? frac * 16 > BAYER4[((y % 4) + 4) % 4][((x % 4) + 4) % 4] + 0.5 : frac >= 0.5) band++;
  return Math.min(n, band) / n;
}

/** Simple polygon fill test (even-odd), used by the lasso selection. */
export function polygonMask(w: number, h: number, poly: Pt[]): Uint8Array {
  const mask = new Uint8Array(w * h);
  if (poly.length < 3) return mask;
  for (let y = 0; y < h; y++) {
    const cy = y + 0.5;
    const xs: number[] = [];
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = [poly[i][0] + 0.5, poly[i][1] + 0.5];
      const [xj, yj] = [poly[j][0] + 0.5, poly[j][1] + 0.5];
      if ((yi > cy) !== (yj > cy)) xs.push(xi + ((cy - yi) / (yj - yi)) * (xj - xi));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2)
      for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x < Math.min(w, Math.ceil(xs[k + 1] - 0.5)); x++) mask[y * w + x] = 1;
  }
  // include the outline itself so thin lassos still select pixels
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    for (const [x, y] of line(a[0], a[1], b[0], b[1])) if (x >= 0 && y >= 0 && x < w && y < h) mask[y * w + x] = 1;
  }
  return mask;
}
