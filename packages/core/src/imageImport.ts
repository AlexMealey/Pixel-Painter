import { Raster } from './raster';
import { RGBA, unpack, rgba, nearestColor } from './color';
import { BAYER4 } from './geometry';

export type FitMode = 'fit' | 'fill' | 'stretch';
export type Resample = 'nearest' | 'box' | 'bilinear';
export type ColorMode = { kind: 'keep' } | { kind: 'quantize'; colors: number } | { kind: 'palette'; palette: RGBA[] };
export type Dither = 'none' | 'floyd-steinberg' | 'ordered';

export interface ImportOptions {
  width: number;
  height: number;
  fit: FitMode;
  resample: Resample;
  color: ColorMode;
  dither: Dither;
  /** Alpha below this becomes transparent, at or above becomes opaque. null keeps partial alpha. */
  alphaThreshold: number | null;
}

/** Scale (and optionally recolour) an image into a canvas of the requested size. */
export function importImage(src: Raster, o: ImportOptions): Raster {
  const { width: tw, height: th } = o;
  let dw = tw, dh = th;
  if (o.fit !== 'stretch') {
    const s = o.fit === 'fit' ? Math.min(tw / src.width, th / src.height) : Math.max(tw / src.width, th / src.height);
    dw = Math.max(1, Math.round(src.width * s));
    dh = Math.max(1, Math.round(src.height * s));
  }
  const scaled = resample(src, dw, dh, o.resample);
  const out = new Raster(tw, th);
  const ox = Math.floor((tw - dw) / 2), oy = Math.floor((th - dh) / 2);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    const sx = x - ox, sy = y - oy;
    if (sx >= 0 && sy >= 0 && sx < dw && sy < dh) out.data[y * tw + x] = scaled.data[sy * dw + sx];
  }
  if (o.alphaThreshold !== null) {
    const t = o.alphaThreshold;
    for (let i = 0; i < out.data.length; i++) {
      const c = out.data[i];
      out.data[i] = (c & 255) < t ? 0 : ((c | 255) >>> 0);
    }
  }
  if (o.color.kind === 'keep') return out;
  const palette = o.color.kind === 'palette' ? o.color.palette : medianCut(out, o.color.colors);
  return mapToPalette(out, palette, o.dither);
}

export function resample(src: Raster, w: number, h: number, mode: Resample): Raster {
  if (mode === 'nearest' || (mode === 'box' && w >= src.width && h >= src.height)) {
    const out = new Raster(w, h);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(src.height - 1, Math.floor(((y + 0.5) * src.height) / h));
      for (let x = 0; x < w; x++) out.data[y * w + x] = src.data[sy * src.width + Math.min(src.width - 1, Math.floor(((x + 0.5) * src.width) / w))];
    }
    return out;
  }
  const out = new Raster(w, h);
  const fx = src.width / w, fy = src.height / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    const add = (c: RGBA, wt: number) => {
      const [cr, cg, cb, ca] = unpack(c);
      const aw = (ca / 255) * wt; // alpha-weighted so transparent pixels don't darken edges
      r += cr * aw; g += cg * aw; b += cb * aw; a += ca * wt; n += wt;
    };
    if (mode === 'box') {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
      for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) add(src.get(sx, sy), 1);
    } else {
      const sx = (x + 0.5) * fx - 0.5, sy = (y + 0.5) * fy - 0.5;
      const ix = Math.floor(sx), iy = Math.floor(sy), tx = sx - ix, ty = sy - iy;
      const cx = (v: number) => Math.min(src.width - 1, Math.max(0, v));
      const cy = (v: number) => Math.min(src.height - 1, Math.max(0, v));
      add(src.get(cx(ix), cy(iy)), (1 - tx) * (1 - ty));
      add(src.get(cx(ix + 1), cy(iy)), tx * (1 - ty));
      add(src.get(cx(ix), cy(iy + 1)), (1 - tx) * ty);
      add(src.get(cx(ix + 1), cy(iy + 1)), tx * ty);
    }
    const aw = a / 255;
    out.data[y * w + x] = aw > 0 ? rgba(Math.round(r / aw), Math.round(g / aw), Math.round(b / aw), Math.round(a / n)) : 0;
  }
  return out;
}

/** Median-cut quantisation over opaque pixels. Returns up to `n` colours. */
export function medianCut(r: Raster, n: number): RGBA[] {
  const px: [number, number, number][] = [];
  for (const c of r.data) if ((c & 255) > 0) px.push(unpack(c).slice(0, 3) as [number, number, number]);
  if (!px.length) return [];
  let boxes = [px];
  while (boxes.length < n) {
    let bi = -1, bestRange = 0, bestCh = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let ch = 0; ch < 3; ch++) {
        let lo = 255, hi = 0;
        for (const p of b) { if (p[ch] < lo) lo = p[ch]; if (p[ch] > hi) hi = p[ch]; }
        if (hi - lo > bestRange) { bestRange = hi - lo; bi = i; bestCh = ch; }
      }
    });
    if (bi < 0) break;
    const b = boxes[bi].sort((p, q) => p[bestCh] - q[bestCh]);
    const mid = b.length >> 1;
    boxes = [...boxes.slice(0, bi), b.slice(0, mid), b.slice(mid), ...boxes.slice(bi + 1)];
  }
  return boxes.map((b) => {
    const s = [0, 0, 0];
    for (const p of b) { s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; }
    return rgba(Math.round(s[0] / b.length), Math.round(s[1] / b.length), Math.round(s[2] / b.length));
  });
}

/** Snap every opaque pixel to the nearest palette colour, with optional dithering. */
export function mapToPalette(src: Raster, palette: RGBA[], dither: Dither): Raster {
  const out = new Raster(src.width, src.height);
  if (!palette.length) return src.clone();
  const opaque = palette.map((c) => (c | 255) >>> 0);
  const w = src.width, h = src.height;
  if (dither === 'floyd-steinberg') {
    const err = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const c = src.data[i];
      if ((c & 255) === 0) continue;
      const [r, g, b] = unpack(c);
      const want = [r + err[i * 3], g + err[i * 3 + 1], b + err[i * 3 + 2]].map((v) => Math.max(0, Math.min(255, v)));
      const q = nearestColor(rgba(want[0], want[1], want[2]), opaque);
      out.data[i] = ((q & 0xffffff00) | (c & 255)) >>> 0;
      const qc = unpack(q);
      for (let ch = 0; ch < 3; ch++) {
        const e = want[ch] - qc[ch];
        const spread = (dx: number, dy: number, f: number) => {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && nx < w && ny < h && (src.data[ny * w + nx] & 255)) err[(ny * w + nx) * 3 + ch] += e * f;
        };
        spread(1, 0, 7 / 16); spread(-1, 1, 3 / 16); spread(0, 1, 5 / 16); spread(1, 1, 1 / 16);
      }
    }
    return out;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const c = src.data[i];
    if ((c & 255) === 0) continue;
    let [r, g, b] = unpack(c);
    if (dither === 'ordered') {
      const t = (BAYER4[y % 4][x % 4] / 16 - 0.5) * 48;
      r = Math.max(0, Math.min(255, r + t)); g = Math.max(0, Math.min(255, g + t)); b = Math.max(0, Math.min(255, b + t));
    }
    const q = nearestColor(rgba(r, g, b), opaque);
    out.data[i] = ((q & 0xffffff00) | (c & 255)) >>> 0;
  }
  return out;
}
