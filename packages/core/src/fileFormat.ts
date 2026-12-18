import * as Y from 'yjs';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { encode, decode } from 'fast-png';
import { Drawing, FrameInfo, LayerInfo, pxMapName } from './doc';
import { Raster, composite } from './raster';
import { scaleNearest } from './canvasOps';
import { formatGuide, parseGuide } from './iso';

export const PXP_VERSION = 1;
const TEMPLATE_RE = /^[a-z0-9-]{1,40}$/;
const templateId = (v: unknown) => (typeof v === 'string' && TEMPLATE_RE.test(v) ? v : undefined);

export interface PxpManifest {
  format: 'pxp';
  version: number;
  name: string;
  width: number;
  height: number;
  layers: LayerInfo[];
  frames: FrameInfo[];
  /** Template the drawing was made from; decides its 3D model and guide labels. */
  guide?: string;
  /** Isometric grid in canvas coordinates (see iso.ts). */
  iso?: string;
  /** Optional extras (palette hexes, MC mapping, ...) carried through untouched. */
  extra?: Record<string, unknown>;
}

export function encodePng(r: Raster): Uint8Array {
  return encode({ width: r.width, height: r.height, data: new Uint8Array(r.toRGBABytes().buffer), channels: 4, depth: 8 });
}

export function decodePng(bytes: Uint8Array): Raster {
  const img = decode(bytes);
  const { width, height } = img;
  const ch = img.channels;
  const src = img.data;
  const max = img.depth === 16 ? 65535 : 255;
  const r = new Raster(width, height);
  for (let i = 0; i < width * height; i++) {
    const v = (k: number) => Math.round((src[i * ch + k] * 255) / max);
    let cr, cg, cb, ca = 255;
    if (ch >= 3) { cr = v(0); cg = v(1); cb = v(2); if (ch === 4) ca = v(3); }
    else { cr = cg = cb = v(0); if (ch === 2) ca = v(1); }
    r.data[i] = ((cr << 24) | (cg << 16) | (cb << 8) | ca) >>> 0;
  }
  return r;
}

/** Layers that end up in exports (visible, not reference/tracing layers). */
export function exportLayers(d: Drawing) {
  return d.layers().filter((l) => l.visible && !l.isReference);
}

export function flatten(d: Drawing, frameId: string): Raster {
  return composite(d.width, d.height, exportLayers(d).map((l) => ({ raster: d.readRaster(l.id, frameId), opacity: l.opacity, visible: true })));
}

export function exportPng(d: Drawing, frameId: string, scale = 1): Uint8Array {
  const flat = flatten(d, frameId);
  return encodePng(scale === 1 ? flat : scaleNearest(flat, flat.width * scale, flat.height * scale));
}

/** Serialise a drawing to a .pxp (zip of manifest.json + one PNG per layer/frame). */
export function writePxp(d: Drawing, extra?: Record<string, unknown>): Uint8Array {
  const manifest: PxpManifest = {
    format: 'pxp', version: PXP_VERSION, name: d.name, width: d.width, height: d.height,
    layers: d.layers(), frames: d.frames(), guide: templateId(d.meta.get('guide')), iso: d.isoGuide ? formatGuide(d.isoGuide) : undefined, extra,
  };
  const files: Record<string, Uint8Array> = { 'manifest.json': strToU8(JSON.stringify(manifest, null, 2)) };
  for (const l of manifest.layers) for (const f of manifest.frames)
    files[`cels/${l.id}_${f.id}.png`] = encodePng(d.readRaster(l.id, f.id));
  return zipSync(files, { level: 6 });
}

/** Read a .pxp into a new drawing (in a fresh Y.Doc unless one is given). */
export function readPxp(bytes: Uint8Array, doc = new Y.Doc()): { drawing: Drawing; manifest: PxpManifest } {
  const files = unzipSync(bytes);
  const mf = files['manifest.json'];
  if (!mf) throw new Error('Not a .pxp file: manifest.json missing');
  const manifest = JSON.parse(strFromU8(mf)) as PxpManifest;
  if (manifest.format !== 'pxp') throw new Error('Not a .pxp file');
  if (manifest.version > PXP_VERSION) throw new Error(`.pxp version ${manifest.version} is newer than this app supports`);
  const d = new Drawing(doc);
  doc.transact(() => {
    d.meta.set('width', manifest.width);
    d.meta.set('height', manifest.height);
    d.meta.set('originX', 0);
    d.meta.set('originY', 0);
    d.meta.set('name', manifest.name);
    d.meta.set('createdAt', Date.now());
    if (templateId(manifest.guide)) d.meta.set('guide', manifest.guide);
    if (parseGuide(manifest.iso)) d.meta.set('iso', manifest.iso);
    for (const { id, ...rest } of manifest.layers) d.writeObj('layers', id, rest);
    for (const { id, ...rest } of manifest.frames) d.writeObj('frames', id, rest);
    for (const l of manifest.layers) for (const f of manifest.frames) {
      const png = files[`cels/${l.id}_${f.id}.png`];
      if (!png) continue;
      const r = decodePng(png);
      const m = doc.getMap<number>(pxMapName(l.id, f.id));
      for (let y = 0; y < Math.min(r.height, manifest.height); y++)
        for (let x = 0; x < Math.min(r.width, manifest.width); x++) {
          const c = r.data[y * r.width + x];
          if (c & 255) m.set(`${x},${y}`, c);
        }
    }
  });
  return { drawing: d, manifest };
}
