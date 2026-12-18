import * as Y from 'yjs';
import { Raster } from './raster';
import { RGBA } from './color';
import { IsoGuide, formatGuide, parseGuide } from './iso';

/**
 * A drawing is one Y.Doc:
 *  - map "meta": width, height, originX, originY, name, createdAt, guide (Minecraft template id), iso (isometric grid, see iso.ts)
 *  - map "layers": id -> Y.Map { name, visible, locked, opacity, isReference, order }
 *  - map "frames": id -> Y.Map { duration, order }
 *  - map "px:<layerId>:<frameId>": "x,y" -> RGBA (absolute coords; absent = transparent)
 *
 * Pixels are keyed by absolute coordinates and the canvas is a window [origin, origin+size),
 * so extending the canvas in any direction only changes meta and never re-keys pixels.
 * That keeps concurrent edits and undo valid across resizes.
 */

export const MAX_CANVAS = 512;

export interface LayerInfo {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number;
  isReference: boolean;
  order: number;
}

export interface FrameInfo {
  id: string;
  duration: number;
  order: number;
}

export type Collection = 'layers' | 'frames';

export type Op =
  | { k: 'px'; map: string; key: string; before?: RGBA; after?: RGBA }
  | { k: 'meta'; field: string; before: unknown; after: unknown }
  | { k: 'field'; coll: Collection; id: string; field: string; before: unknown; after: unknown }
  | { k: 'create'; coll: Collection; id: string; data: Record<string, unknown> }
  | { k: 'delete'; coll: Collection; id: string; data: Record<string, unknown> };

/** Metadata describing an edit, used for the history label and (later) the server edit log. */
export interface EditInfo {
  tool: string;
  layerId?: string;
  frameId?: string;
}

export interface TxOrigin extends EditInfo {
  local: true;
  clientTime: number;
  /** One id per Change (stroke / operation); the server groups an edit-log entry by it. */
  id: string;
}

export function uid(): string {
  const a = new Uint8Array(9);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
}

export const pxMapName = (layerId: string, frameId: string) => `px:${layerId}:${frameId}`;

export interface CreateOpts {
  width: number;
  height: number;
  name?: string;
  layerName?: string;
  /** Isometric grid, in canvas coordinates. */
  iso?: IsoGuide;
}

export class Drawing {
  readonly meta: Y.Map<unknown>;
  readonly layersMap: Y.Map<Y.Map<unknown>>;
  readonly framesMap: Y.Map<Y.Map<unknown>>;

  constructor(readonly doc: Y.Doc) {
    this.meta = doc.getMap('meta');
    this.layersMap = doc.getMap('layers');
    this.framesMap = doc.getMap('frames');
  }

  static create(opts: CreateOpts, doc = new Y.Doc()): Drawing {
    const d = new Drawing(doc);
    const w = clampSize(opts.width), h = clampSize(opts.height);
    doc.transact(() => {
      d.meta.set('width', w);
      d.meta.set('height', h);
      d.meta.set('originX', 0);
      d.meta.set('originY', 0);
      d.meta.set('name', opts.name ?? 'Untitled');
      d.meta.set('createdAt', Date.now());
      if (opts.iso) d.meta.set('iso', formatGuide(opts.iso));
      d.writeObj('layers', uid(), { name: opts.layerName ?? 'Layer 1', visible: true, locked: false, opacity: 1, isReference: false, order: 0 });
      d.writeObj('frames', uid(), { duration: 100, order: 0 });
    });
    return d;
  }

  get width() { return (this.meta.get('width') as number) ?? 0; }
  get height() { return (this.meta.get('height') as number) ?? 0; }
  get originX() { return (this.meta.get('originX') as number) ?? 0; }
  get originY() { return (this.meta.get('originY') as number) ?? 0; }
  get name() { return (this.meta.get('name') as string) ?? 'Untitled'; }
  /** The isometric grid in canvas coordinates (stored absolute, like pixels), even when switched off. */
  get isoGuide(): IsoGuide | null {
    const g = parseGuide(this.meta.get('iso'));
    return g && { ...g, x: g.x - this.originX, y: g.y - this.originY };
  }
  /** The isometric grid in canvas coordinates, or null when the drawing isn't in isometric mode. */
  get iso(): IsoGuide | null {
    const g = this.isoGuide;
    return g?.on ? g : null;
  }
  get initialized() { return this.width > 0; }

  layers(): LayerInfo[] {
    const out: LayerInfo[] = [];
    this.layersMap.forEach((m, id) => out.push({ id, ...(m.toJSON() as Omit<LayerInfo, 'id'>) }));
    return out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  frames(): FrameInfo[] {
    const out: FrameInfo[] = [];
    this.framesMap.forEach((m, id) => out.push({ id, ...(m.toJSON() as Omit<FrameInfo, 'id'>) }));
    return out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  pixels(layerId: string, frameId: string): Y.Map<number> {
    return this.doc.getMap(pxMapName(layerId, frameId));
  }

  key(x: number, y: number) {
    return `${x + this.originX},${y + this.originY}`;
  }

  getPixel(layerId: string, frameId: string, x: number, y: number): RGBA {
    return this.pixels(layerId, frameId).get(this.key(x, y)) ?? 0;
  }

  readRaster(layerId: string, frameId: string): Raster {
    const r = new Raster(this.width, this.height);
    const ox = this.originX, oy = this.originY;
    this.pixels(layerId, frameId).forEach((c, k) => {
      const i = k.indexOf(',');
      r.set(+k.slice(0, i) - ox, +k.slice(i + 1) - oy, c);
    });
    return r;
  }

  /** Begin a change. Edits apply to the doc immediately; commit() hands back the ops for undo. */
  change(info: EditInfo): Change {
    return new Change(this, info);
  }

  /** @internal create a collection entry without recording */
  writeObj(coll: Collection, id: string, data: Record<string, unknown>) {
    const m = new Y.Map<unknown>();
    for (const [k, v] of Object.entries(data)) m.set(k, v);
    (coll === 'layers' ? this.layersMap : this.framesMap).set(id, m);
  }

  /** Apply a single op forward (inverse=false) or backward. Returns false if skipped by a conflict check. */
  applyOp(op: Op, inverse: boolean, onlyIfUnchanged: boolean): boolean {
    switch (op.k) {
      case 'px': {
        const m = this.doc.getMap<number>(op.map);
        const want = inverse ? op.before : op.after;
        const expect = inverse ? op.after : op.before;
        if (onlyIfUnchanged && m.get(op.key) !== expect) return false;
        if (want === undefined || want === 0) m.delete(op.key);
        else m.set(op.key, want);
        return true;
      }
      case 'meta':
        this.meta.set(op.field, inverse ? op.before : op.after);
        return true;
      case 'field': {
        const m = this.coll(op.coll).get(op.id);
        if (!m) return false;
        m.set(op.field, inverse ? op.before : op.after);
        return true;
      }
      case 'create':
      case 'delete': {
        const create = (op.k === 'create') !== inverse;
        if (create) this.writeObj(op.coll, op.id, op.data);
        else this.coll(op.coll).delete(op.id);
        return true;
      }
    }
  }

  coll(c: Collection) {
    return c === 'layers' ? this.layersMap : this.framesMap;
  }

  /** Observe any change in this drawing (meta, layers, frames or pixels). */
  onChange(fn: (tx: Y.Transaction) => void): () => void {
    const h = (tx: Y.Transaction) => fn(tx);
    this.doc.on('afterTransaction', h);
    return () => this.doc.off('afterTransaction', h);
  }
}

function clampSize(n: number) {
  return Math.max(1, Math.min(MAX_CANVAS, Math.round(n)));
}

/**
 * An in-progress edit. Each call applies to the doc right away (so collaborators see strokes live);
 * ops are de-duplicated per pixel so a stroke records each pixel's original and final value once.
 */
export class Change {
  private pxOps = new Map<string, Extract<Op, { k: 'px' }>>();
  private otherOps: Op[] = [];
  readonly origin: TxOrigin;

  constructor(readonly drawing: Drawing, readonly info: EditInfo) {
    this.origin = { local: true, clientTime: Date.now(), id: uid(), ...info };
  }

  run(fn: () => void) {
    this.drawing.doc.transact(fn, this.origin);
  }

  /** Set a canvas-relative pixel. Out-of-canvas pixels are ignored. c = 0 erases. */
  setPixel(layerId: string, frameId: string, x: number, y: number, c: RGBA) {
    const d = this.drawing;
    if (x < 0 || y < 0 || x >= d.width || y >= d.height) return;
    this.setKey(pxMapName(layerId, frameId), d.key(x, y), c);
  }

  setKey(map: string, key: string, c: RGBA | undefined) {
    const m = this.drawing.doc.getMap<number>(map);
    const cur = m.get(key);
    const next = c === 0 ? undefined : c;
    if (cur === next) return;
    const id = map + '|' + key;
    const op = this.pxOps.get(id);
    if (op) op.after = next;
    else this.pxOps.set(id, { k: 'px', map, key, before: cur, after: next });
    this.run(() => (next === undefined ? m.delete(key) : m.set(key, next >>> 0)));
  }

  setMeta(field: string, value: unknown) {
    const before = this.drawing.meta.get(field);
    if (before === value) return;
    this.otherOps.push({ k: 'meta', field, before, after: value });
    this.run(() => this.drawing.meta.set(field, value));
  }

  /** Change the isometric grid (canvas coordinates). */
  setIso(g: IsoGuide) {
    this.setMeta('iso', formatGuide({ ...g, x: g.x + this.drawing.originX, y: g.y + this.drawing.originY }));
  }

  setField(coll: Collection, id: string, field: string, value: unknown) {
    const m = this.drawing.coll(coll).get(id);
    if (!m) return;
    const before = m.get(field);
    if (before === value) return;
    this.otherOps.push({ k: 'field', coll, id, field, before, after: value });
    this.run(() => m.set(field, value));
  }

  create(coll: Collection, id: string, data: Record<string, unknown>) {
    this.otherOps.push({ k: 'create', coll, id, data });
    this.run(() => this.drawing.writeObj(coll, id, data));
  }

  /** Delete a layer or frame, clearing (and recording) the pixels that belonged to it. */
  remove(coll: Collection, id: string) {
    const m = this.drawing.coll(coll).get(id);
    if (!m) return;
    const d = this.drawing;
    this.run(() => {
      const pairs = coll === 'layers' ? d.frames().map((f) => [id, f.id]) : d.layers().map((l) => [l.id, id]);
      for (const [l, f] of pairs) {
        const name = pxMapName(l, f);
        for (const k of [...d.doc.getMap<number>(name).keys()]) this.setKey(name, k, undefined);
      }
      this.otherOps.push({ k: 'delete', coll, id, data: m.toJSON() });
      d.coll(coll).delete(id);
    });
  }

  get empty() {
    return this.pxOps.size === 0 && this.otherOps.length === 0;
  }

  /** Ops in application order: structural ops first, then pixels; undo replays them backwards. */
  ops(): Op[] {
    const px = [...this.pxOps.values()].filter((o) => o.before !== o.after);
    return [...this.otherOps.filter((o) => o.k !== 'delete'), ...px, ...this.otherOps.filter((o) => o.k === 'delete')];
  }
}
