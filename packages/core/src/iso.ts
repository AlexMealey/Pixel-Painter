import type { Pt } from './geometry';

/**
 * Isometric guide: the 2:1 pixel-art projection (2 pixels across, 1 down). Tiles are `tile` pixels
 * wide and half as high, and their edges follow pixel edges as a staircase, so every grid line can
 * be drawn exactly. Pixels are handled in horizontal pairs, which is what makes the steps even.
 */
export interface IsoGuide {
  on: boolean;
  /** Tile width in pixels: a multiple of 4, so each half tile is a whole, even number of rows. */
  tile: number;
  /** Position of the left pixel of one tile's top tip. */
  x: number;
  y: number;
}

export const ISO_TILE_MIN = 4;
export const ISO_TILE_MAX = 256;
export const ISO_TILES = [8, 16, 32, 64, 128];

const GUIDE_RE = /^(iso|iso-off):(\d{1,3}):(-?\d{1,6}):(-?\d{1,6})$/;

export const clampTile = (n: number) => Math.max(ISO_TILE_MIN, Math.min(ISO_TILE_MAX, Math.round((n || 0) / 4) * 4));

/** Read the stored form ("iso:32:15:0", or "iso-off:..." which remembers the tile while hidden). */
export function parseGuide(v: unknown): IsoGuide | null {
  const m = typeof v === 'string' ? GUIDE_RE.exec(v) : null;
  if (!m || clampTile(+m[2]) !== +m[2]) return null;
  return { on: m[1] === 'iso', tile: +m[2], x: +m[3], y: +m[4] };
}

export function formatGuide(g: IsoGuide): string {
  return `${g.on ? 'iso' : 'iso-off'}:${clampTile(g.tile)}:${Math.round(g.x)}:${Math.round(g.y)}`;
}

/** A guide with a tile tip on the horizontal centre and tiles resting on the bottom edge. */
export function defaultGuide(width: number, height: number, tile = Math.max(8, Math.min(32, 2 ** Math.floor(Math.log2(width))))): IsoGuide {
  tile = clampTile(tile);
  return { on: true, tile, x: Math.floor(width / 2) - 1, y: height % (tile / 2) };
}

/** The tile (column, row) a pixel belongs to. Columns run down-right and rows run down-left. */
export function isoCell(x: number, y: number, g: IsoGuide): Pt {
  const n = g.tile / 2, px = Math.floor((x - g.x) / 2), py = y - g.y;
  return [Math.floor((px + py) / n), Math.floor((py - px) / n)];
}

const ISO_DIRS: Pt[] = [[1, 0], [2, 1], [0, 1]];

/**
 * Snap a line to horizontal, vertical or the two isometric directions. Isometric lines start and end
 * on whole pixel pairs of the grid (moving the start by at most one pixel), so every step is 2 wide.
 */
export function constrainIso(x0: number, y0: number, x1: number, y1: number, g: IsoGuide): { start: Pt; end: Pt } {
  const vx = x1 - x0, vy = y1 - y0;
  if (vx === 0 && vy === 0) return { start: [x0, y0], end: [x1, y1] };
  let best = ISO_DIRS[0], bestCos = -2;
  for (const d of ISO_DIRS) {
    const cos = (Math.abs(vx) * d[0] + Math.abs(vy) * d[1]) / Math.hypot(d[0], d[1]);
    if (cos > bestCos) { bestCos = cos; best = d; }
  }
  if (best[1] === 0) return { start: [x0, y0], end: [x1, y0] };
  if (best[0] === 0) return { start: [x0, y0], end: [x0, y1] };
  const sx = Math.sign(vx || 1), sy = Math.sign(vy || 1);
  const left = g.x + Math.floor((x0 - g.x) / 2) * 2;
  const start: Pt = [sx > 0 ? left : left + 1, y0];
  const k = Math.max(1, Math.round((Math.abs(x1 - start[0]) * 2 + Math.abs(vy)) / 5));
  return { start, end: [start[0] + sx * (2 * k + 1), y0 + sy * k] };
}

export type IsoPart = 'top' | 'left' | 'right' | 'line';

/**
 * A box standing on the tiles between two cells (inclusive), `height` pixels tall; 0 gives a flat
 * tile. Filled boxes are split into their three visible faces, outlines are all 'line'.
 */
export function isoBox(a: Pt, b: Pt, height: number, filled: boolean, g: IsoGuide): { x: number; y: number; part: IsoPart }[] {
  const n = g.tile / 2, H = Math.max(0, Math.round(height));
  const a0 = Math.min(a[0], b[0]) * n, a1 = (Math.max(a[0], b[0]) + 1) * n - 1;
  const b0 = Math.min(a[1], b[1]) * n, b1 = (Math.max(a[1], b[1]) + 1) * n - 1;
  // rows covered by the footprint in one column of pixel pairs; empty when lo > hi
  const lo = (c: number) => Math.max(a0 - c, b0 + c), hi = (c: number) => Math.min(a1 - c, b1 + c);
  const col = (x: number) => Math.floor(x / 2);
  const solid = (x: number, y: number) => { const c = col(x), l = lo(c), h = hi(c); return l <= h && y >= l - H && y <= h; };
  const top = (x: number, y: number) => { const c = col(x), h = hi(c) - H; return y >= lo(c) - H && y <= h; };
  const edge = (f: typeof solid, x: number, y: number) => f(x, y) && !(f(x - 1, y) && f(x + 1, y) && f(x, y - 1) && f(x, y + 1));
  const tip = a1 - b1; // left pixel of the bottom corner, where the two sides meet

  const out: { x: number; y: number; part: IsoPart }[] = [];
  // the footprint's outermost corners
  const c0 = Math.floor((a0 - b1) / 2), c1 = Math.ceil((a1 - b0) / 2);
  for (let x = c0 * 2; x <= c1 * 2 + 1; x++) {
    const c = col(x), l = lo(c), h = hi(c);
    if (l > h) continue;
    for (let y = l - H; y <= h; y++) {
      const isTop = y <= h - H;
      if (filled) out.push({ x: x + g.x, y: y + g.y, part: isTop ? 'top' : x <= tip ? 'left' : 'right' });
      else if (edge(solid, x, y) || edge(top, x, y) || (x === tip && !isTop)) out.push({ x: x + g.x, y: y + g.y, part: 'line' });
    }
  }
  return out;
}
