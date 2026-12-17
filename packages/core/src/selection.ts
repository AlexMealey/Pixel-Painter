import { Raster } from './raster';

export interface Floating {
  /** Pixels of the lifted selection, cropped to its bounding box (transparent outside the mask). */
  raster: Raster;
  /** Top-left position on the canvas. */
  x: number;
  y: number;
}

export function maskBounds(mask: Uint8Array, w: number, h: number) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    if (mask[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export function rectMask(w: number, h: number, x0: number, y0: number, x1: number, y1: number): Uint8Array {
  const m = new Uint8Array(w * h);
  const ax = Math.max(0, Math.min(x0, x1)), bx = Math.min(w - 1, Math.max(x0, x1));
  const ay = Math.max(0, Math.min(y0, y1)), by = Math.min(h - 1, Math.max(y0, y1));
  for (let y = ay; y <= by; y++) m.fill(1, y * w + ax, y * w + bx + 1);
  return m;
}

/** Combine masks: replace, add (union), subtract. */
export function combineMasks(base: Uint8Array | null, next: Uint8Array, mode: 'replace' | 'add' | 'subtract'): Uint8Array {
  if (!base || mode === 'replace') return next;
  const out = base.slice();
  for (let i = 0; i < out.length; i++) out[i] = mode === 'add' ? (out[i] | next[i]) : (out[i] & (next[i] ^ 1));
  return out;
}

/** Copy the masked pixels of a raster into a floating piece. */
export function extract(src: Raster, mask: Uint8Array): Floating | null {
  const b = maskBounds(mask, src.width, src.height);
  if (!b) return null;
  const r = new Raster(b.w, b.h);
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
    const i = (y + b.y) * src.width + x + b.x;
    if (mask[i]) r.data[y * b.w + x] = src.data[i];
  }
  return { raster: r, x: b.x, y: b.y };
}

export function flipH(r: Raster): Raster {
  const o = new Raster(r.width, r.height);
  for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) o.data[y * r.width + x] = r.data[y * r.width + (r.width - 1 - x)];
  return o;
}

export function flipV(r: Raster): Raster {
  const o = new Raster(r.width, r.height);
  for (let y = 0; y < r.height; y++) o.data.set(r.data.subarray((r.height - 1 - y) * r.width, (r.height - y) * r.width), y * r.width);
  return o;
}

/** Rotate 90 degrees clockwise (or counter-clockwise when cw=false). */
export function rotate90(r: Raster, cw = true): Raster {
  const o = new Raster(r.height, r.width);
  for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) {
    const [nx, ny] = cw ? [r.height - 1 - y, x] : [y, r.width - 1 - x];
    o.data[ny * o.width + nx] = r.data[y * r.width + x];
  }
  return o;
}

/** Mask covering the opaque pixels of a floating piece at its position. */
export function floatingMask(f: Floating, w: number, h: number): Uint8Array {
  const m = new Uint8Array(w * h);
  for (let y = 0; y < f.raster.height; y++) for (let x = 0; x < f.raster.width; x++) {
    const tx = x + f.x, ty = y + f.y;
    if (tx >= 0 && ty >= 0 && tx < w && ty < h && (f.raster.data[y * f.raster.width + x] & 255)) m[ty * w + tx] = 1;
  }
  return m;
}
