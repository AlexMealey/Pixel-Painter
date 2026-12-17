import { Change, Drawing, MAX_CANVAS, pxMapName } from './doc';
import { Raster } from './raster';

/** Anchor as fractions: [0,0] = top-left, [0.5,0.5] = centre, [1,1] = bottom-right. */
export type Anchor = [number, number];

const clamp = (n: number) => Math.max(1, Math.min(MAX_CANVAS, Math.round(n)));

function allPixelMaps(d: Drawing): string[] {
  const out: string[] = [];
  for (const l of d.layers()) for (const f of d.frames()) out.push(pxMapName(l.id, f.id));
  return out;
}

/** Remove pixels that fall outside the current canvas window. */
function dropOutside(c: Change) {
  const d = c.drawing;
  const ox = d.originX, oy = d.originY, w = d.width, h = d.height;
  for (const name of allPixelMaps(d)) {
    const m = d.doc.getMap<number>(name);
    for (const k of [...m.keys()]) {
      const i = k.indexOf(',');
      const x = +k.slice(0, i) - ox, y = +k.slice(i + 1) - oy;
      if (x < 0 || y < 0 || x >= w || y >= h) c.setKey(name, k, undefined);
    }
  }
}

/** Grow or shrink the canvas, keeping the art fixed relative to the anchor (e.g. 8x8 -> 8x32 growing down). */
export function resizeCanvas(c: Change, width: number, height: number, anchor: Anchor) {
  const d = c.drawing;
  width = clamp(width);
  height = clamp(height);
  const dx = Math.round((width - d.width) * anchor[0]);
  const dy = Math.round((height - d.height) * anchor[1]);
  c.run(() => {
    c.setMeta('originX', d.originX - dx);
    c.setMeta('originY', d.originY - dy);
    c.setMeta('width', width);
    c.setMeta('height', height);
    dropOutside(c);
  });
}

/** Crop the canvas to a rectangle in canvas coordinates. */
export function cropCanvas(c: Change, x: number, y: number, width: number, height: number) {
  const d = c.drawing;
  c.run(() => {
    c.setMeta('originX', d.originX + x);
    c.setMeta('originY', d.originY + y);
    c.setMeta('width', clamp(width));
    c.setMeta('height', clamp(height));
    dropOutside(c);
  });
}

/** Bounding box of visible content across all layers and frames, or null if the drawing is empty. */
export function contentBounds(d: Drawing) {
  let box: { x: number; y: number; w: number; h: number } | null = null;
  for (const l of d.layers()) for (const f of d.frames()) {
    const b = d.readRaster(l.id, f.id).contentBounds();
    if (!b) continue;
    if (!box) box = b;
    else {
      const x0 = Math.min(box.x, b.x), y0 = Math.min(box.y, b.y);
      const x1 = Math.max(box.x + box.w, b.x + b.w), y1 = Math.max(box.y + box.h, b.y + b.h);
      box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
  }
  return box;
}

export function scaleNearest(src: Raster, width: number, height: number): Raster {
  const out = new Raster(width, height);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(src.height - 1, Math.floor(((y + 0.5) * src.height) / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(src.width - 1, Math.floor(((x + 0.5) * src.width) / width));
      out.data[y * width + x] = src.data[sy * src.width + sx];
    }
  }
  return out;
}

/** Resample all art to a new canvas size with nearest-neighbour. */
export function scaleArt(c: Change, width: number, height: number) {
  const d = c.drawing;
  width = clamp(width);
  height = clamp(height);
  const sources = d.layers().flatMap((l) => d.frames().map((f) => ({ l: l.id, f: f.id, r: d.readRaster(l.id, f.id) })));
  c.run(() => {
    for (const { l, f } of sources) {
      const name = pxMapName(l, f);
      for (const k of [...d.doc.getMap<number>(name).keys()]) c.setKey(name, k, undefined);
    }
    c.setMeta('width', width);
    c.setMeta('height', height);
    for (const { l, f, r } of sources) {
      const s = scaleNearest(r, width, height);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const px = s.data[y * width + x];
        if (px & 255) c.setPixel(l, f, x, y, px);
      }
    }
  });
}

/** Replace a whole layer/frame with a raster (used by import, selection commits, filters). */
export function writeRaster(c: Change, layerId: string, frameId: string, r: Raster, dx = 0, dy = 0, mask?: Uint8Array) {
  const d = c.drawing;
  c.run(() => {
    for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) {
      const tx = x + dx, ty = y + dy;
      if (tx < 0 || ty < 0 || tx >= d.width || ty >= d.height) continue;
      if (mask && !mask[ty * d.width + tx]) continue;
      c.setPixel(layerId, frameId, tx, ty, r.data[y * r.width + x]);
    }
  });
}
