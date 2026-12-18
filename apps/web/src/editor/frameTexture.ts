import * as Y from 'yjs';
import { Drawing, Raster, blendOver, exportLayers } from '@pp/core';
import type { FaceArea } from '@pp/mc';

/** An image the 3D view shows. Listeners get the changed area, or null when all of it changed. */
export interface TextureSource {
  readonly raster: Raster;
  subscribe(fn: (changed: FaceArea | null) => void): () => void;
}

export const stillTexture = (raster: Raster): TextureSource => ({ raster, subscribe: () => () => {} });

/**
 * One frame of the drawing as it is exported (visible layers, no reference layers), kept up to date
 * while painting. Only changed pixels are blended again, and listeners run once per screen frame.
 */
export class FrameTexture implements TextureSource {
  raster: Raster;
  private layers: { opacity: number; raster: Raster }[] = [];
  private byId = new Map<string, Raster>();
  private listeners = new Set<(changed: FaceArea | null) => void>();
  private changed = new Set<number>();
  private rebuild = false;
  private raf = 0;
  private off: () => void;

  constructor(private drawing: Drawing, private frameId: string) {
    this.raster = new Raster(drawing.width, drawing.height);
    this.load();
    this.off = drawing.onChange((tx) => this.note(tx));
  }

  subscribe(fn: (changed: FaceArea | null) => void) {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  dispose() {
    this.off();
    cancelAnimationFrame(this.raf);
  }

  private load() {
    const d = this.drawing;
    if (this.raster.width !== d.width || this.raster.height !== d.height) this.raster = new Raster(d.width, d.height);
    this.byId = new Map(d.layers().map((l) => [l.id, d.readRaster(l.id, this.frameId)]));
    this.layers = exportLayers(d).map((l) => ({ opacity: l.opacity, raster: this.byId.get(l.id)! }));
    for (let i = 0; i < this.raster.data.length; i++) this.blend(i);
  }

  private blend(i: number) {
    let c = 0;
    for (const l of this.layers) if (l.raster.data[i] & 255 && l.opacity > 0) c = blendOver(c, l.raster.data[i], l.opacity);
    this.raster.data[i] = c;
  }

  private note(tx: Y.Transaction) {
    const d = this.drawing, w = this.raster.width;
    tx.changed.forEach((keys, type) => {
      let id: string | undefined;
      if (!type._item) for (const layer of this.byId.keys()) if ((type as unknown) === d.pixels(layer, this.frameId)) id = layer;
      if (id === undefined) {
        // pixels of another frame don't matter here; anything else (layers, size) may
        const structural = !!type._item || [d.meta, d.layersMap, d.framesMap].includes(type as never);
        if (structural) this.rebuild = true;
        return;
      }
      const r = this.byId.get(id)!, m = type as unknown as Y.Map<number>;
      for (const k of keys) {
        if (k === null) continue;
        const i = k.indexOf(',');
        const x = +k.slice(0, i) - d.originX, y = +k.slice(i + 1) - d.originY;
        if (!r.inBounds(x, y)) continue;
        r.set(x, y, m.get(k) ?? 0);
        this.changed.add(y * w + x);
      }
    });
    if ((this.rebuild || this.changed.size) && !this.raf) this.raf = requestAnimationFrame(() => this.flush());
  }

  private flush() {
    this.raf = 0;
    const w = this.raster.width;
    let area: FaceArea | null = null;
    if (this.rebuild) {
      if (!this.drawing.framesMap.has(this.frameId)) return; // the frame was deleted; another one is about to be shown
      this.load();
    } else {
      let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
      for (const i of this.changed) {
        this.blend(i);
        const x = i % w, y = (i / w) | 0;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      area = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    }
    this.rebuild = false;
    this.changed.clear();
    for (const fn of this.listeners) fn(area);
  }
}
