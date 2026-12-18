import * as Y from 'yjs';
import { zlibSync, unzlibSync } from 'fflate';
import { Drawing, MAX_CANVAS, pxMapName, uid } from './doc';
import { Raster } from './raster';
import { ByteWriter } from './gif';

/**
 * Aseprite (.aseprite / .ase) files, following Aseprite's published file format spec.
 * Reads RGBA, grayscale and indexed files: normal layers (groups are flattened into their children,
 * tilemap layers are skipped), raw/linked/compressed cels with cel opacity, frame durations.
 * Writes RGBA files with layers (visible, locked, opacity, reference), frames, durations and palette.
 */

const MAGIC = 0xa5e0, FRAME_MAGIC = 0xf1fa;
const CHUNK_OLD_PALETTE = 0x0004, CHUNK_OLD_PALETTE_64 = 0x0011, CHUNK_LAYER = 0x2004, CHUNK_CEL = 0x2005;
const CHUNK_COLOR_PROFILE = 0x2007, CHUNK_PALETTE = 0x2019;
const FLAG_VISIBLE = 1, FLAG_EDITABLE = 2, FLAG_REFERENCE = 64;

export const isAseprite = (b: Uint8Array) => b.length >= 128 && b[4] === (MAGIC & 255) && b[5] === MAGIC >> 8;

class Reader {
  private v: DataView;
  constructor(private b: Uint8Array, public p = 0) { this.v = new DataView(b.buffer, b.byteOffset, b.byteLength); }
  u8() { return this.v.getUint8(this.p++); }
  u16() { const x = this.v.getUint16(this.p, true); this.p += 2; return x; }
  i16() { const x = this.v.getInt16(this.p, true); this.p += 2; return x; }
  u32() { const x = this.v.getUint32(this.p, true); this.p += 4; return x; }
  bytes(n: number) { const x = this.b.subarray(this.p, this.p + n); this.p += n; return x; }
  str() { return new TextDecoder().decode(this.bytes(this.u16())); }
  skip(n: number) { this.p += n; }
}

interface AseLayer { name: string; type: number; level: number; flags: number; opacity: number; visible: boolean; skip: boolean }
interface AseCel { layer: number; x: number; y: number; opacity: number; raster: Raster | null; link: number | null }

export function readAseprite(bytes: Uint8Array, doc = new Y.Doc()): Drawing {
  if (!isAseprite(bytes)) throw new Error('Not an Aseprite file');
  const r = new Reader(bytes);
  r.u32();
  r.u16();
  const frameCount = r.u16(), width = r.u16(), height = r.u16(), depth = r.u16(), flags = r.u32();
  r.skip(2 + 8);
  const transparentIndex = r.u8();
  r.p = 128;
  if (![32, 16, 8].includes(depth)) throw new Error(`Unsupported colour depth ${depth}`);
  if (width > MAX_CANVAS || height > MAX_CANVAS) throw new Error(`The image is ${width} × ${height}; the largest canvas is ${MAX_CANVAS} × ${MAX_CANVAS}.`);
  const layerOpacityValid = (flags & 1) !== 0, layerUuids = (flags & 4) !== 0;

  const palette: number[] = new Array(256).fill(0);
  const layers: AseLayer[] = [];
  const frames: { duration: number; cels: AseCel[] }[] = [];

  const pixels = (data: Uint8Array, w: number, h: number) => {
    const out = new Raster(w, h);
    for (let i = 0; i < w * h; i++) {
      if (depth === 32) out.data[i] = ((data[i * 4] << 24) | (data[i * 4 + 1] << 16) | (data[i * 4 + 2] << 8) | data[i * 4 + 3]) >>> 0;
      else if (depth === 16) { const v = data[i * 2]; out.data[i] = ((v << 24) | (v << 16) | (v << 8) | data[i * 2 + 1]) >>> 0; }
      else { const k = data[i]; out.data[i] = k === transparentIndex ? 0 : palette[k]; }
    }
    return out;
  };

  for (let f = 0; f < frameCount; f++) {
    const start = r.p;
    const size = r.u32();
    if (r.u16() !== FRAME_MAGIC) throw new Error('Damaged Aseprite file (frame header)');
    const oldChunks = r.u16();
    const duration = r.u16();
    r.skip(2);
    const newChunks = r.u32();
    const chunks = newChunks || oldChunks;
    const frame = { duration: duration || 100, cels: [] as AseCel[] };
    for (let c = 0; c < chunks; c++) {
      const cs = r.p;
      const csize = r.u32();
      const type = r.u16();
      switch (type) {
        case CHUNK_LAYER: {
          const lf = r.u16(), lt = r.u16(), level = r.u16();
          r.skip(4);
          r.u16(); // blend mode: only normal is supported
          const opacity = r.u8();
          r.skip(3);
          const name = r.str();
          if (lt === 2) r.u32();
          if (layerUuids) r.skip(16);
          layers.push({ name, type: lt, level, flags: lf, opacity: layerOpacityValid ? opacity / 255 : 1, visible: (lf & FLAG_VISIBLE) !== 0, skip: lt !== 0 });
          break;
        }
        case CHUNK_CEL: {
          const layer = r.u16(), x = r.i16(), y = r.i16(), opacity = r.u8(), ct = r.u16();
          r.i16(); r.skip(5);
          let raster: Raster | null = null, link: number | null = null;
          if (ct === 0) { const w = r.u16(), h = r.u16(); raster = pixels(r.bytes(w * h * (depth / 8)), w, h); }
          else if (ct === 1) link = r.u16();
          else if (ct === 2) { const w = r.u16(), h = r.u16(); raster = pixels(unzlibSync(r.bytes(cs + csize - r.p)), w, h); }
          frame.cels.push({ layer, x, y, opacity, raster, link });
          break;
        }
        case CHUNK_PALETTE: {
          r.u32();
          const first = r.u32(), last = r.u32();
          r.skip(8);
          for (let i = first; i <= last; i++) {
            const pf = r.u16();
            const R = r.u8(), G = r.u8(), B = r.u8(), A = r.u8();
            if (pf & 1) r.str();
            if (i < 256) palette[i] = ((R << 24) | (G << 16) | (B << 8) | A) >>> 0;
          }
          break;
        }
        case CHUNK_OLD_PALETTE:
        case CHUNK_OLD_PALETTE_64: {
          const scale = type === CHUNK_OLD_PALETTE_64 ? 255 / 63 : 1;
          let i = 0;
          for (let p = r.u16(); p > 0; p--) {
            i += r.u8();
            let n = r.u8() || 256;
            for (; n > 0; n--, i++) {
              const R = Math.round(r.u8() * scale), G = Math.round(r.u8() * scale), B = Math.round(r.u8() * scale);
              if (i < 256 && !palette[i]) palette[i] = ((R << 24) | (G << 16) | (B << 8) | 255) >>> 0;
            }
          }
          break;
        }
      }
      r.p = cs + csize;
    }
    frames.push(frame);
    r.p = start + size;
  }

  // a layer is visible only if its groups are; groups themselves hold no pixels
  const stack: AseLayer[] = [];
  for (const l of layers) {
    stack.length = l.level;
    if (stack.some((g) => !g.visible)) l.visible = false;
    stack[l.level] = l;
  }

  const d = new Drawing(doc);
  const layerIds = layers.map(() => uid());
  const frameIds = frames.map(() => uid());
  doc.transact(() => {
    d.meta.set('width', width); d.meta.set('height', height);
    d.meta.set('originX', 0); d.meta.set('originY', 0);
    d.meta.set('name', 'Imported'); d.meta.set('createdAt', Date.now());
    let order = 0;
    layers.forEach((l, i) => {
      if (l.skip) return;
      d.writeObj('layers', layerIds[i], {
        name: l.name || `Layer ${order + 1}`, visible: l.visible, locked: (l.flags & FLAG_EDITABLE) === 0, opacity: l.opacity,
        isReference: (l.flags & FLAG_REFERENCE) !== 0, order: order++,
      });
    });
    if (order === 0) d.writeObj('layers', layerIds[0] ?? uid(), { name: 'Layer 1', visible: true, locked: false, opacity: 1, isReference: false, order: 0 });
    frames.forEach((f, i) => d.writeObj('frames', frameIds[i], { duration: f.duration, order: i }));
    frames.forEach((f, fi) => {
      for (const cel of f.cels) {
        const l = layers[cel.layer];
        if (!l || l.skip) continue;
        let src = cel;
        if (cel.link !== null) src = frames[cel.link]?.cels.find((c) => c.layer === cel.layer && c.raster) ?? cel;
        if (!src.raster) continue;
        const m = doc.getMap<number>(pxMapName(layerIds[cel.layer], frameIds[fi]));
        const op = src.opacity / 255;
        for (let y = 0; y < src.raster.height; y++) for (let x = 0; x < src.raster.width; x++) {
          const tx = x + src.x, ty = y + src.y;
          if (tx < 0 || ty < 0 || tx >= width || ty >= height) continue;
          let c = src.raster.data[y * src.raster.width + x];
          if (!(c & 255)) continue;
          if (op < 1) { const a = Math.round((c & 255) * op); if (!a) continue; c = ((c & 0xffffff00) | a) >>> 0; }
          m.set(`${tx},${ty}`, c);
        }
      }
    });
  });
  return d;
}

export function writeAseprite(d: Drawing): Uint8Array {
  const layers = d.layers();
  const frames = d.frames();
  const w = d.width, h = d.height;
  const out = new ByteWriter();
  out.u32(0); out.u16(MAGIC); out.u16(frames.length); out.u16(w); out.u16(h); out.u16(32);
  out.u32(1); // layer opacity is valid
  out.u16(Math.round(frames[0]?.duration ?? 100));
  out.u32(0); out.u32(0);
  out.u8(0); out.zeros(3);
  out.u16(0);
  out.u8(1); out.u8(1); // square pixels
  out.i16(0); out.i16(0); out.u16(16); out.u16(16);
  out.zeros(84);

  // palette: colours used (first 256)
  const used: number[] = [];
  const seen = new Set<number>();
  outer: for (const l of layers) for (const f of frames) for (const c of d.pixels(l.id, f.id).values()) {
    if (!seen.has(c)) { seen.add(c); used.push(c); if (used.length >= 256) break outer; }
  }
  if (!used.length) used.push(0x000000ff);

  const chunk = (type: number, body: (o: ByteWriter) => void, frame: ByteWriter) => {
    const start = frame.length;
    frame.u32(0); frame.u16(type);
    body(frame);
    frame.setU32(start, frame.length - start);
  };

  frames.forEach((f, fi) => {
    const fr = new ByteWriter();
    let chunks = 0;
    if (fi === 0) {
      chunk(CHUNK_COLOR_PROFILE, (o) => { o.u16(1); o.u16(0); o.u32(0); o.zeros(8); }, fr); chunks++;
      chunk(CHUNK_PALETTE, (o) => {
        o.u32(used.length); o.u32(0); o.u32(used.length - 1); o.zeros(8);
        for (const c of used) { o.u16(0); o.u8(c >>> 24); o.u8((c >>> 16) & 255); o.u8((c >>> 8) & 255); o.u8(c & 255); }
      }, fr); chunks++;
      for (const l of layers) {
        chunk(CHUNK_LAYER, (o) => {
          o.u16((l.visible ? FLAG_VISIBLE : 0) | (l.locked ? 0 : FLAG_EDITABLE) | (l.isReference ? FLAG_REFERENCE : 0));
          o.u16(0); o.u16(0); o.u16(0); o.u16(0); o.u16(0);
          o.u8(Math.round(l.opacity * 255)); o.zeros(3);
          const name = new TextEncoder().encode(l.name);
          o.u16(name.length); o.bytes(name);
        }, fr); chunks++;
      }
    }
    layers.forEach((l, li) => {
      const r = d.readRaster(l.id, f.id);
      const b = r.contentBounds();
      if (!b) return;
      const px = new Uint8Array(b.w * b.h * 4);
      for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
        const c = r.data[(y + b.y) * w + x + b.x], i = (y * b.w + x) * 4;
        px[i] = c >>> 24; px[i + 1] = (c >>> 16) & 255; px[i + 2] = (c >>> 8) & 255; px[i + 3] = c & 255;
      }
      chunk(CHUNK_CEL, (o) => {
        o.u16(li); o.i16(b.x); o.i16(b.y); o.u8(255); o.u16(2); o.i16(0); o.zeros(5);
        o.u16(b.w); o.u16(b.h); o.bytes(zlibSync(px, { level: 6 }));
      }, fr); chunks++;
    });
    const body = fr.done();
    out.u32(16 + body.length); out.u16(FRAME_MAGIC); out.u16(Math.min(chunks, 0xffff));
    out.u16(Math.max(1, Math.min(65535, Math.round(f.duration)))); out.zeros(2); out.u32(chunks);
    out.bytes(body);
  });
  out.setU32(0, out.length);
  return out.done();
}
