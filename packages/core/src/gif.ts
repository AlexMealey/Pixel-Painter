import { Raster } from './raster';
import { RGBA } from './color';
import { medianCut } from './imageImport';
import { scaleNearest } from './canvasOps';

/**
 * Animated GIF encoder (GIF89a, global palette, LZW). Pixels with alpha below 128 become transparent
 * and other alpha is dropped (GIF has 1-bit transparency). Art with more than 255 colours is reduced
 * with median cut.
 */
export interface GifFrame { raster: Raster; /** milliseconds */ delay: number }
export interface GifOptions { scale?: number; /** 0 = forever, n = play n+1 times, -1 = play once */ loop?: number }

const opaque = (c: RGBA) => ((c | 255) >>> 0);

export function encodeGif(frames: GifFrame[], opts: GifOptions = {}): Uint8Array {
  if (!frames.length) throw new Error('No frames');
  const scale = Math.max(1, Math.round(opts.scale ?? 1));
  const loop = opts.loop ?? 0;
  const rasters = frames.map((f) => (scale === 1 ? f.raster : scaleNearest(f.raster, f.raster.width * scale, f.raster.height * scale)));
  const w = rasters[0].width, h = rasters[0].height;
  if (w > 65535 || h > 65535) throw new Error('Image too large for GIF');

  // palette: index 0 is transparent (if needed), then the colours
  let transparent = false;
  const colors = new Set<number>();
  for (const r of rasters) for (const c of r.data) {
    if ((c & 255) < 128) transparent = true;
    else colors.add(opaque(c));
  }
  let palette = [...colors];
  const room = transparent ? 255 : 256;
  let mapColor: (c: number) => number;
  if (palette.length > room) {
    const all = new Raster(w, h * rasters.length);
    rasters.forEach((r, i) => all.data.set(r.data, i * w * h));
    palette = medianCut(all, room).map(opaque);
    const cache = new Map<number, number>();
    mapColor = (c) => {
      let i = cache.get(c);
      if (i === undefined) { i = nearest(palette, c); cache.set(c, i); }
      return i;
    };
  } else {
    const index = new Map(palette.map((c, i) => [c, i]));
    mapColor = (c) => index.get(c)!;
  }
  const offset = transparent ? 1 : 0;
  const count = palette.length + offset;
  let bits = 1;
  while ((1 << bits) < count) bits++;
  const tableSize = 1 << bits;

  const out = new ByteWriter();
  out.str('GIF89a');
  out.u16(w); out.u16(h);
  out.u8(0x80 | 0x70 | (bits - 1)); // global table, 8-bit colour resolution
  out.u8(0); out.u8(0);
  for (let i = 0; i < tableSize; i++) {
    const c = i < offset ? 0 : palette[i - offset] ?? 0;
    out.u8(c >>> 24); out.u8((c >>> 16) & 255); out.u8((c >>> 8) & 255);
  }
  if (rasters.length > 1 && loop >= 0) {
    out.bytes([0x21, 0xff, 0x0b]); out.str('NETSCAPE2.0'); out.bytes([0x03, 0x01]); out.u16(loop); out.u8(0);
  }
  const minCode = Math.max(2, bits);
  rasters.forEach((r, fi) => {
    const delay = Math.max(2, Math.round(frames[fi].delay / 10));
    // graphic control: restore to background so transparent pixels don't keep the previous frame
    out.bytes([0x21, 0xf9, 0x04, (transparent ? 2 << 2 : 1 << 2) | (transparent ? 1 : 0)]);
    out.u16(delay); out.u8(0); out.u8(0);
    out.u8(0x2c); out.u16(0); out.u16(0); out.u16(w); out.u16(h); out.u8(0);
    const idx = new Uint8Array(w * h);
    for (let i = 0; i < idx.length; i++) {
      const c = r.data[i];
      idx[i] = (c & 255) < 128 ? 0 : mapColor(opaque(c)) + offset;
    }
    out.u8(minCode);
    const data = lzw(idx, minCode);
    for (let i = 0; i < data.length; i += 255) {
      const n = Math.min(255, data.length - i);
      out.u8(n); out.bytes(data.subarray(i, i + n));
    }
    out.u8(0);
  });
  out.u8(0x3b);
  return out.done();
}

function nearest(palette: number[], c: number) {
  let best = 0, bd = Infinity;
  const r = c >>> 24, g = (c >>> 16) & 255, b = (c >>> 8) & 255;
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i];
    const dr = r - (p >>> 24), dg = g - ((p >>> 16) & 255), db = b - ((p >>> 8) & 255);
    const dist = dr * dr * 3 + dg * dg * 4 + db * db * 2;
    if (dist < bd) { bd = dist; best = i; }
  }
  return best;
}

/** GIF-flavoured LZW (variable code size up to 12 bits, clear code when the table is full). */
export function lzw(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clear = 1 << minCodeSize, eoi = clear + 1;
  let codeSize = minCodeSize + 1, next = eoi + 1;
  let table = new Map<number, number>();
  const out: number[] = [];
  let acc = 0, accBits = 0;
  const emit = (code: number) => {
    acc |= code << accBits;
    accBits += codeSize;
    while (accBits >= 8) { out.push(acc & 255); acc >>>= 8; accBits -= 8; }
  };
  emit(clear);
  if (!indices.length) { emit(eoi); if (accBits) out.push(acc & 255); return Uint8Array.from(out); }
  let cur = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (cur << 8) | k;
    const hit = table.get(key);
    if (hit !== undefined) { cur = hit; continue; }
    emit(cur);
    if (next === 4096) {
      emit(clear);
      table = new Map(); next = eoi + 1; codeSize = minCodeSize + 1;
    } else {
      if (next >= 1 << codeSize) codeSize++;
      table.set(key, next++);
    }
    cur = k;
  }
  emit(cur);
  emit(eoi);
  if (accBits > 0) out.push(acc & 255);
  return Uint8Array.from(out);
}

export class ByteWriter {
  private buf = new Uint8Array(1024);
  private n = 0;
  private grow(k: number) {
    if (this.n + k <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.n + k) size *= 2;
    const b = new Uint8Array(size); b.set(this.buf.subarray(0, this.n)); this.buf = b;
  }
  get length() { return this.n; }
  u8(v: number) { this.grow(1); this.buf[this.n++] = v & 255; }
  u16(v: number) { this.u8(v); this.u8(v >>> 8); }
  i16(v: number) { this.u16(v & 0xffff); }
  u32(v: number) { this.u16(v & 0xffff); this.u16(v >>> 16); }
  bytes(a: ArrayLike<number>) { this.grow(a.length); this.buf.set(a, this.n); this.n += a.length; }
  str(s: string) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i)); }
  zeros(k: number) { this.grow(k); this.n += k; }
  setU32(at: number, v: number) { this.buf[at] = v & 255; this.buf[at + 1] = (v >>> 8) & 255; this.buf[at + 2] = (v >>> 16) & 255; this.buf[at + 3] = (v >>> 24) & 255; }
  setU16(at: number, v: number) { this.buf[at] = v & 255; this.buf[at + 1] = (v >>> 8) & 255; }
  done() { return this.buf.slice(0, this.n); }
}
