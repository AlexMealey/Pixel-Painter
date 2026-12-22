import {
  Drawing, Change, History, RGBA, Pt, Raster, line, constrainLine, constrainIso, isoCell, isoBox, shapeBox, rectPoints, ellipsePoints, isLCorner,
  brushOffsets, symmetryPoints, wrap, floodMask, ditherOn, gradientT, lerpColor, shade, polygonMask, rectMask,
  combineMasks, extract, flipH, flipV, rotate90, floatingMask, Floating, composite, encodePng, decodePng, maskBounds,
} from '@pp/core';
import type { FaceArea, Outline } from '@pp/mc';
import { useEditor, Tool, toast } from './state';
import { useSettings } from '../store/settings';

export interface PointerIn {
  /** Art-space coordinates (floating point). */
  x: number;
  y: number;
  /** 0 = primary, 2 = secondary/right, 5 = pen eraser end */
  button: number;
  pressure: number;
  pen: boolean;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
  /** Painting on the 3D model: the texture area of the face under the pointer. Nothing is painted outside it. */
  face?: FaceArea;
}

const inArea = (x: number, y: number, f: FaceArea) => x >= f.x && y >= f.y && x < f.x + f.w && y < f.y + f.h;
const sameArea = (a?: FaceArea, b?: FaceArea) => a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);

type Mode = 'replace' | 'add' | 'subtract';

const PAINT_TOOLS: Tool[] = ['pencil', 'eraser', 'shade', 'dither'];
/** Tools that work on the 3D model; the others need the flat map. */
export const MODEL_TOOLS: Tool[] = [...PAINT_TOOLS, 'bucket', 'replace', 'picker'];

/** Internal clipboard (also mirrored to the system clipboard as PNG when allowed). */
let clipboard: Floating | null = null;

/**
 * Turns pointer input into document edits for the active layer/frame. One stroke = one Change =
 * one undo step. Shapes, gradients and selections show a preview until the pointer is released.
 */
export class ToolEngine {
  /** Pixel preview for shape-like tools: canvas index -> colour (0 = erase). */
  preview: Map<number, RGBA> | null = null;
  /** Outline preview for selection tools, in art coordinates. */
  selectPreview: { kind: 'rect'; x0: number; y0: number; x1: number; y1: number } | { kind: 'lasso'; pts: Pt[] } | null = null;

  private active: null | {
    tool: Tool; change: Change | null; color: RGBA; start: Pt; last: Pt; path: Pt[];
    original: Map<number, RGBA>; touched: Set<number>; shift: boolean; ctrl: boolean; alt: boolean;
    pressure: number; pen: boolean; mode: Mode; moveFrom?: Pt; secondaryBtn: boolean;
    face?: FaceArea; /** The pointer left the model during the stroke. */ gap: boolean;
  } = null;
  private floatingChange: Change | null = null;
  private lastPoint: Pt | null = null;

  constructor(readonly drawing: Drawing, readonly history: History, private onCommit: () => void) {}

  private get s() { return useEditor.getState(); }
  private get layer() { return this.drawing.layers().find((l) => l.id === this.s.layerId); }

  get busy() { return this.active !== null; }

  /** Viewers can look, pick colours and select, but not change anything. */
  readOnly = false;
  /** Set when the drawing supports comments: called with the dragged area (canvas pixels, inclusive). */
  onCommentArea: ((x0: number, y0: number, x1: number, y1: number) => void) | null = null;
  /** Mirror painting on the 3D model: the matching texture pixel on the other side, if any. */
  modelMirror: ((x: number, y: number) => Pt | null) | null = null;

  /** Only this part of the canvas is shown and can be edited (the outline of a Minecraft model). */
  limit: Outline | null = null;

  /** Show and edit only part of the canvas, or all of it. */
  setLimit(limit: Outline | null) {
    if (limit === this.limit) return;
    this.cancel();
    this.commitFloating();
    this.limit = limit;
    if (this.s.selection) this.setSelection(this.s.selection);
    this.s.redraw();
  }

  /** The limit as a mask; null while the canvas has another size (it is about to be replaced). */
  private get limitMask(): Uint8Array | null {
    const m = this.limit?.mask;
    return m && m.length === this.drawing.width * this.drawing.height ? m : null;
  }

  private allowed: { selection: Uint8Array | null; limit: Uint8Array | null; mask: Uint8Array | null } = { selection: null, limit: null, mask: null };
  /** Pixels that may change: the selection, inside the limit. Null when that is all of them. */
  private get editable(): Uint8Array | null {
    const selection = this.s.selection, limit = this.limitMask, a = this.allowed;
    if (a.selection !== selection || a.limit !== limit) {
      this.allowed = { selection, limit, mask: selection && limit ? selection.map((v, i) => v & limit[i]) : selection ?? limit };
    }
    return this.allowed.mask;
  }

  private blocked(): boolean {
    if (this.readOnly) toast('You can view this drawing but not edit it');
    return this.readOnly;
  }

  // ---------------------------------------------------------------- pointer

  down(p: PointerIn) {
    if (this.active) return;
    const settings = useSettings.getState();
    let tool = this.s.tool;
    const button = p.button;
    if (p.pen && settings.tablet) {
      if (button === 5) tool = 'eraser';
      else if (button === 2) {
        if (settings.barrel === 'picker') tool = 'picker';
        else if (settings.barrel === 'eraser') tool = 'eraser';
      }
    }
    if (p.alt && tool !== 'move') tool = 'picker';
    const x = Math.floor(p.x), y = Math.floor(p.y);
    if (tool === 'hand') return; // the views move themselves
    const mode: Mode = p.shift ? 'add' : p.ctrl ? 'subtract' : 'replace';

    if (tool === 'picker') return this.pick(x, y, button === 2 ? 'secondary' : 'primary');
    if (tool === 'comment' && !this.onCommentArea) return;
    if (!['select', 'lasso', 'wand', 'comment'].includes(tool) && this.blocked()) return;
    if (!['select', 'lasso', 'wand', 'move', 'comment'].includes(tool)) {
      if (this.s.floating) this.commitFloating();
      const l = this.layer;
      if (!l) return;
      if (l.locked) return toast('This layer is locked');
      if (!l.visible) return toast('This layer is hidden');
    }
    const color = tool === 'eraser' ? 0 : button === 2 ? this.s.secondary : this.s.primary;
    const pressure = p.pen && settings.tablet ? p.pressure : 1;
    this.active = {
      tool, change: null, color, start: [x, y], last: [x, y], path: [[x, y]], original: new Map(), touched: new Set(),
      shift: p.shift, ctrl: p.ctrl, alt: p.alt, pressure, pen: p.pen, mode, secondaryBtn: button === 2,
      face: p.face, gap: false,
    };
    const a = this.active;

    switch (tool) {
      case 'pencil': case 'eraser': case 'shade': case 'dither': {
        a.change = this.drawing.change({ tool, layerId: this.s.layerId, frameId: this.s.frameId });
        // on the model a straight line only makes sense within one face
        if (p.shift && this.lastPoint && (tool === 'pencil' || tool === 'eraser') && (!p.face || inArea(...this.lastPoint, p.face))) {
          for (const [lx, ly] of line(this.lastPoint[0], this.lastPoint[1], x, y)) this.plot(lx, ly);
        } else this.plot(x, y);
        break;
      }
      case 'bucket': case 'replace': {
        this.fill(x, y, color, tool === 'replace' ? false : !p.shift && this.s.contiguous, tool, p.face);
        this.active = null;
        break;
      }
      case 'line': case 'rect': case 'ellipse': case 'gradient': case 'isobox':
        this.updateShapePreview(x, y, p);
        break;
      case 'select': case 'comment':
        this.selectPreview = { kind: 'rect', x0: x, y0: y, x1: x, y1: y };
        break;
      case 'lasso':
        this.selectPreview = { kind: 'lasso', pts: [[x, y]] };
        break;
      case 'wand': {
        const r = this.drawing.readRaster(this.s.layerId, this.s.frameId);
        const m = floodMask(r, x, y, this.s.tolerance, this.s.contiguous, this.limitMask);
        this.setSelection(combineMasks(this.s.selection, m, mode));
        this.active = null;
        break;
      }
      case 'move': {
        if (!this.s.floating && !this.lift()) { this.active = null; return; }
        a.moveFrom = [x, y];
        break;
      }
    }
    this.s.redraw();
  }

  move(p: PointerIn) {
    const a = this.active;
    if (!a) return;
    const x = Math.floor(p.x), y = Math.floor(p.y);
    if (p.pen && useSettings.getState().tablet) a.pressure = p.pressure;
    switch (a.tool) {
      case 'pencil': case 'eraser': case 'shade': case 'dither': {
        if (p.face && (a.gap || !sameArea(p.face, a.face))) {
          // another face: far away on the texture, so start again there instead of joining up
          a.face = p.face; a.gap = false; a.path = [[x, y]];
          this.plot(x, y);
          break;
        }
        if (x === a.last[0] && y === a.last[1]) return;
        const seg = line(a.last[0], a.last[1], x, y).slice(1);
        for (const [lx, ly] of seg) this.plot(lx, ly);
        break;
      }
      case 'line': case 'rect': case 'ellipse': case 'gradient': case 'isobox':
        this.updateShapePreview(x, y, p);
        break;
      case 'select': case 'comment':
        if (this.selectPreview?.kind === 'rect') { this.selectPreview.x1 = x; this.selectPreview.y1 = y; }
        break;
      case 'lasso':
        if (this.selectPreview?.kind === 'lasso') {
          const pts = this.selectPreview.pts, lp = pts[pts.length - 1];
          if (lp[0] !== x || lp[1] !== y) pts.push([x, y]);
        }
        break;
      case 'move': {
        const f = this.s.floating;
        if (!f || !a.moveFrom) break;
        const dx = x - a.moveFrom[0], dy = y - a.moveFrom[1];
        if (dx || dy) {
          a.moveFrom = [x, y];
          this.s.set({ floating: { ...f, x: f.x + dx, y: f.y + dy } });
        }
        break;
      }
    }
    a.last = [x, y];
    this.s.redraw();
  }

  /** The pointer moved off the 3D model: don't join the stroke across the gap. */
  gap() { if (this.active) this.active.gap = true; }

  up() {
    const a = this.active;
    if (!a) return;
    this.active = null;
    switch (a.tool) {
      case 'pencil': case 'eraser': case 'shade': case 'dither':
        this.lastPoint = a.last;
        this.finish(a.change!, a.tool, a.tool === 'pencil' || a.tool === 'dither' ? a.color : null);
        break;
      case 'line': case 'rect': case 'ellipse': case 'gradient': case 'isobox': {
        const prev = this.preview;
        this.preview = null;
        if (prev && prev.size) {
          const c = this.drawing.change({ tool: a.tool, layerId: this.s.layerId, frameId: this.s.frameId });
          const w = this.drawing.width;
          c.run(() => { for (const [i, col] of prev) c.setPixel(this.s.layerId, this.s.frameId, i % w, (i / w) | 0, col); });
          this.lastPoint = a.last;
          this.finish(c, a.tool, a.tool === 'gradient' ? null : a.color);
        }
        break;
      }
      case 'select': {
        const sp = this.selectPreview;
        this.selectPreview = null;
        if (sp?.kind !== 'rect') break;
        if (sp.x0 === sp.x1 && sp.y0 === sp.y1 && a.mode === 'replace') { this.deselect(); break; }
        const m = rectMask(this.drawing.width, this.drawing.height, sp.x0, sp.y0, sp.x1, sp.y1);
        this.setSelection(combineMasks(this.s.selection, m, a.mode));
        break;
      }
      case 'comment': {
        const sp = this.selectPreview;
        this.selectPreview = null;
        if (sp?.kind !== 'rect') break;
        const clamp = (v: number, max: number) => Math.max(0, Math.min(max - 1, v));
        const w = this.drawing.width, h = this.drawing.height;
        this.onCommentArea?.(clamp(Math.min(sp.x0, sp.x1), w), clamp(Math.min(sp.y0, sp.y1), h), clamp(Math.max(sp.x0, sp.x1), w), clamp(Math.max(sp.y0, sp.y1), h));
        break;
      }
      case 'lasso': {
        const sp = this.selectPreview;
        this.selectPreview = null;
        if (sp?.kind !== 'lasso') break;
        if (sp.pts.length < 3) { if (a.mode === 'replace') this.deselect(); break; }
        this.setSelection(combineMasks(this.s.selection, polygonMask(this.drawing.width, this.drawing.height, sp.pts), a.mode));
        break;
      }
    }
    this.s.redraw();
  }

  cancel() {
    if (!this.active) return;
    const a = this.active;
    this.active = null;
    this.preview = null;
    this.selectPreview = null;
    if (a.change && !a.change.empty) this.finish(a.change, a.tool, null);
    this.s.redraw();
  }

  // ---------------------------------------------------------------- painting

  /** Pixels a brush of `size` covers at (x, y), with symmetry and tiling, or kept to one face of the model. */
  private covered(x: number, y: number, size: number, face?: FaceArea): Pt[] {
    const s = this.s, w = this.drawing.width, h = this.drawing.height;
    const pts: Pt[] = [];
    const centres: Pt[] = face ? [[x, y]] : symmetryPoints(x, y, { horizontal: s.symH, vertical: s.symV, width: w, height: h });
    for (const [cx, cy] of centres) for (const [ox, oy] of brushOffsets(size, s.brushShape)) {
      let px = cx + ox, py = cy + oy;
      if (face && !inArea(px, py, face)) continue;
      if (!face && s.tileDraw) [px, py] = wrap(px, py, w, h);
      pts.push([px, py]);
    }
    if (this.modelMirror) for (const [px, py] of [...pts]) {
      const t = this.modelMirror(px, py);
      if (t) pts.push(t);
    }
    return pts;
  }

  /** What the current tool would touch at (x, y), for the hover outline. */
  footprint(x: number, y: number, face?: FaceArea): Pt[] {
    const size = PAINT_TOOLS.includes(this.s.tool) ? this.s.brushSize : 1;
    const pts = this.s.tool === 'picker' ? [[x, y] as Pt] : this.covered(x, y, size, face);
    const { width: w, height: h } = this.drawing, limit = this.limitMask;
    return pts.filter(([px, py]) => px >= 0 && py >= 0 && px < w && py < h && (!limit || limit[py * w + px]));
  }

  /** Paint the brush at (x, y), applying size, pressure, symmetry, tiling and the selection mask. */
  private plot(x: number, y: number) {
    const a = this.active!;
    const s = this.s;
    const d = this.drawing;
    const settings = useSettings.getState();
    const w = d.width, h = d.height;
    let size = s.brushSize;
    let ditherLevel = s.ditherLevel;
    if (a.pen && settings.tablet) {
      if (settings.pressure === 'size') size = Math.max(1, Math.round(s.brushSize * a.pressure));
      if (settings.pressure === 'dither') ditherLevel = Math.max(1, Math.round(16 * a.pressure));
    }
    const targets = this.covered(x, y, size, a.face);
    const c = a.change!;
    const mask = this.editable;
    const { layerId, frameId } = s;
    c.run(() => {
      for (const [px, py] of targets) {
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        const i = py * w + px;
        if (mask && !mask[i]) continue;
        if (!a.original.has(i)) a.original.set(i, d.getPixel(layerId, frameId, px, py));
        let col = a.color;
        if (a.tool === 'shade') {
          if (a.touched.has(i)) continue;
          a.touched.add(i);
          const cur = d.getPixel(layerId, frameId, px, py);
          if ((cur & 255) === 0) continue;
          col = shade(cur, a.secondaryBtn ? -s.shadeAmount : s.shadeAmount, s.shadeHueShift);
        } else if (a.tool === 'dither') {
          if (!ditherOn(px, py, ditherLevel)) continue;
        }
        c.setPixel(layerId, frameId, px, py, col);
      }
    });
    // pixel-perfect: drop the middle of an L-shaped turn (1px brushes only)
    if (s.pixelPerfect && size === 1 && (a.tool === 'pencil' || a.tool === 'eraser')) {
      const path = a.path;
      const lp = path[path.length - 1];
      if (lp[0] !== x || lp[1] !== y) path.push([x, y]);
      if (path.length >= 3 && isLCorner(path[path.length - 3], path[path.length - 2], path[path.length - 1])) {
        const [mx, my] = path[path.length - 2];
        c.run(() => {
          for (const [px, py] of this.covered(mx, my, 1, a.face)) {
            const i = py * w + px;
            if (a.original.has(i)) c.setPixel(layerId, frameId, px, py, a.original.get(i)!);
          }
        });
        path.splice(path.length - 2, 1);
      }
    }
  }

  private fill(x: number, y: number, color: RGBA, contiguous: boolean, tool: Tool, face?: FaceArea) {
    const d = this.drawing, s = this.s;
    if (x < 0 || y < 0 || x >= d.width || y >= d.height) return;
    const r = d.readRaster(s.layerId, s.frameId);
    // replace changes a colour everywhere; a bucket on the model stays on the face it was used on
    const allowed = this.editable;
    if (this.limitMask && !this.limitMask[y * d.width + x]) return;
    let limit = allowed;
    if (face && tool === 'bucket') {
      limit = new Uint8Array(d.width * d.height);
      for (let py = face.y; py < face.y + face.h; py++) for (let px = face.x; px < face.x + face.w; px++) {
        const i = py * d.width + px;
        if (r.inBounds(px, py) && (!allowed || allowed[i])) limit[i] = 1;
      }
    }
    const m = floodMask(r, x, y, s.tolerance, contiguous, limit);
    if (this.modelMirror && tool === 'bucket') {
      const own = m.slice();
      for (let i = 0; i < own.length; i++) {
        const t = own[i] ? this.modelMirror(i % d.width, (i / d.width) | 0) : null;
        if (t && r.inBounds(...t) && (!allowed || allowed[t[1] * d.width + t[0]])) m[t[1] * d.width + t[0]] = 1;
      }
    }
    const c = d.change({ tool, layerId: s.layerId, frameId: s.frameId });
    c.run(() => { for (let i = 0; i < m.length; i++) if (m[i]) c.setPixel(s.layerId, s.frameId, i % d.width, (i / d.width) | 0, color); });
    this.finish(c, tool, color);
  }

  private updateShapePreview(x: number, y: number, p: PointerIn) {
    const a = this.active!;
    const s = this.s;
    const d = this.drawing;
    const w = d.width, h = d.height;
    const [sx, sy] = a.start;
    const iso = d.iso;
    let pts: (Pt | [number, number, RGBA])[] = [];
    const prev = new Map<number, RGBA>();
    const mask = this.editable;
    if (a.tool === 'line') {
      let from: Pt = a.start, to: Pt = [x, y];
      if (p.shift && iso) ({ start: from, end: to } = constrainIso(sx, sy, x, y, iso));
      else if (p.shift) to = constrainLine(sx, sy, x, y);
      a.last = to;
      for (const [lx, ly] of line(from[0], from[1], to[0], to[1]))
        for (const [ox, oy] of brushOffsets(s.brushSize, s.brushShape)) pts.push([lx + ox, ly + oy]);
    } else if (a.tool === 'rect' || a.tool === 'ellipse') {
      const box = shapeBox(sx, sy, x, y, p.shift, p.ctrl && p.shift);
      pts = a.tool === 'rect' ? rectPoints(box, s.filled) : ellipsePoints(box, s.filled);
    } else if (a.tool === 'isobox') {
      if (!iso) return;
      // far outside the canvas the box would only get slower to build, not different
      const bx = Math.max(-w, Math.min(2 * w, x)), by = Math.max(-h, Math.min(2 * h, y));
      const faces = {
        top: a.color, line: a.color,
        left: shade(a.color, -0.12, s.shadeHueShift), right: shade(a.color, -0.24, s.shadeHueShift * 2),
      };
      pts = isoBox(isoCell(sx, sy, iso), isoCell(bx, by, iso), s.isoHeight ?? iso.tile / 2, s.filled, iso)
        .map((q) => [q.x, q.y, faces[q.part]]);
    } else if (a.tool === 'gradient') {
      const p1: Pt = p.shift ? constrainLine(sx, sy, x, y) : [x, y];
      for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
        const i = py * w + px;
        if (mask && !mask[i]) continue;
        prev.set(i, lerpColor(s.primary, s.secondary, gradientT(px, py, a.start, p1, s.gradientSteps, s.gradientDither)));
      }
      this.preview = prev;
      return;
    }
    for (const [bx, by, col] of pts)
      for (const [px, py] of this.covered(bx, by, 1)) {
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        const i = py * w + px;
        if (mask && !mask[i]) continue;
        prev.set(i, col ?? a.color);
      }
    this.preview = prev;
  }

  private pick(x: number, y: number, which: 'primary' | 'secondary') {
    const d = this.drawing;
    if (x < 0 || y < 0 || x >= d.width || y >= d.height) return;
    const limit = this.limitMask;
    if (limit && !limit[y * d.width + x]) return;
    const layers = d.layers();
    const flat = composite(1, 1, layers.map((l) => ({
      raster: new Raster(1, 1, Uint32Array.of(d.getPixel(l.id, this.s.frameId, x, y))), opacity: l.opacity, visible: l.visible,
    })));
    const c = flat.data[0];
    if ((c & 255) === 0) return;
    this.s.setColor(which, (c | 255) >>> 0);
  }

  private finish(c: Change, tool: Tool | 'delete', usedColor: RGBA | null) {
    if (c.empty) return;
    this.history.push({ label: tool, time: Date.now(), info: c.info, ops: c.ops() });
    if (usedColor !== null && PAINT_TOOLS.concat(['bucket', 'line', 'rect', 'ellipse', 'isobox', 'replace']).includes(tool as Tool))
      this.s.useColor(usedColor, useSettings.getState().recentMax);
    this.onCommit();
  }

  // ---------------------------------------------------------------- selection & clipboard

  private setSelection(m: Uint8Array | null) {
    const limit = this.limitMask;
    if (m && limit) m = m.map((v, i) => v & limit[i]);
    this.s.set({ selection: m && maskBounds(m, this.drawing.width, this.drawing.height) ? m : null });
  }

  selectAll() {
    this.commitFloating();
    this.setSelection(new Uint8Array(this.drawing.width * this.drawing.height).fill(1));
    this.s.redraw();
  }

  /** Commit any floating piece and clear the selection. */
  deselect() {
    this.commitFloating();
    this.s.set({ selection: null });
    this.s.redraw();
  }

  /** Lift the selected pixels (or the whole layer) into a floating piece that can be moved/transformed. */
  lift(): boolean {
    if (this.blocked()) return false;
    const s = this.s, d = this.drawing;
    if (s.floating) return true;
    const l = this.layer;
    if (!l || l.locked) { toast('This layer is locked'); return false; }
    const r = d.readRaster(s.layerId, s.frameId);
    const mask = this.editable ?? new Uint8Array(d.width * d.height).fill(1);
    const f = extract(r, mask);
    if (!f) return false;
    const c = d.change({ tool: 'move', layerId: s.layerId, frameId: s.frameId });
    c.run(() => { for (let i = 0; i < mask.length; i++) if (mask[i]) c.setPixel(s.layerId, s.frameId, i % d.width, (i / d.width) | 0, 0); });
    this.floatingChange = c;
    s.set({ floating: f });
    return true;
  }

  /** Stamp the floating piece back onto the layer as one undo step (together with its lift). */
  commitFloating() {
    const s = this.s, d = this.drawing;
    const f = s.floating;
    if (!f) return;
    const c = this.floatingChange ?? d.change({ tool: 'paste', layerId: s.layerId, frameId: s.frameId });
    const limit = this.limitMask;
    const outside = (x: number, y: number) => !!limit && !(x >= 0 && y >= 0 && x < d.width && y < d.height && limit[y * d.width + x]);
    c.run(() => {
      for (let y = 0; y < f.raster.height; y++) for (let x = 0; x < f.raster.width; x++) {
        const col = f.raster.data[y * f.raster.width + x];
        if (col & 255 && !outside(x + f.x, y + f.y)) c.setPixel(s.layerId, s.frameId, x + f.x, y + f.y, col);
      }
    });
    this.floatingChange = null;
    s.set({ floating: null });
    this.setSelection(floatingMask(f, d.width, d.height));
    this.finish(c, 'move', null);
    s.redraw();
  }

  transform(kind: 'flipH' | 'flipV' | 'rotate') {
    if (this.blocked()) return;
    if (!this.s.floating && !this.lift()) return;
    const f = this.s.floating!;
    const r = kind === 'flipH' ? flipH(f.raster) : kind === 'flipV' ? flipV(f.raster) : rotate90(f.raster);
    const nx = f.x + Math.floor((f.raster.width - r.width) / 2), ny = f.y + Math.floor((f.raster.height - r.height) / 2);
    this.s.set({ floating: { raster: r, x: nx, y: ny } });
    this.s.redraw();
  }

  nudge(dx: number, dy: number) {
    if (this.blocked()) return;
    if (!this.s.floating && !this.lift()) return;
    const f = this.s.floating!;
    this.s.set({ floating: { ...f, x: f.x + dx, y: f.y + dy } });
    this.s.redraw();
  }

  private currentPiece(): Floating | null {
    const s = this.s, d = this.drawing;
    if (s.floating) return { raster: s.floating.raster.clone(), x: s.floating.x, y: s.floating.y };
    const r = d.readRaster(s.layerId, s.frameId);
    return extract(r, this.editable ?? new Uint8Array(d.width * d.height).fill(1));
  }

  async copy() {
    const piece = this.currentPiece();
    if (!piece) return;
    clipboard = piece;
    try {
      const png = encodePng(piece.raster);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }) })]);
    } catch { /* system clipboard is optional */ }
    toast('Copied');
  }

  async cut() {
    if (this.blocked()) return;
    await this.copy();
    this.deleteSelection();
  }

  deleteSelection() {
    if (this.blocked()) return;
    const s = this.s, d = this.drawing;
    if (s.floating) {
      const c = this.floatingChange;
      this.floatingChange = null;
      s.set({ floating: null });
      if (c) this.finish(c, 'move', null);
      s.redraw();
      return;
    }
    if (!s.selection) return;
    const l = this.layer;
    if (!l || l.locked) return toast('This layer is locked');
    const c = d.change({ tool: 'delete', layerId: s.layerId, frameId: s.frameId });
    const m = this.editable!;
    c.run(() => { for (let i = 0; i < m.length; i++) if (m[i]) c.setPixel(s.layerId, s.frameId, i % d.width, (i / d.width) | 0, 0); });
    this.finish(c, 'delete', null);
  }

  /** Paste from the internal clipboard, or a PNG from the system clipboard. */
  async paste(): Promise<'pasted' | 'image' | 'empty'> {
    if (this.blocked()) return 'empty';
    let piece = clipboard;
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) if (it.types.includes('image/png')) {
        const r = decodePng(new Uint8Array(await (await it.getType('image/png')).arrayBuffer()));
        const same = piece && piece.raster.width === r.width && piece.raster.height === r.height && piece.raster.data.every((v, i) => v === r.data[i]);
        if (!same) {
          if (r.width > this.drawing.width || r.height > this.drawing.height) return 'image';
          piece = { raster: r, x: 0, y: 0 };
        }
      }
    } catch { /* fall back to the internal clipboard */ }
    if (!piece) return 'empty';
    this.pasteFloating({ raster: piece.raster.clone(), x: piece.x, y: piece.y });
    return 'pasted';
  }

  pasteFloating(piece: Floating) {
    this.commitFloating();
    const d = this.drawing;
    const x = Math.max(0, Math.min(piece.x, d.width - piece.raster.width));
    const y = Math.max(0, Math.min(piece.y, d.height - piece.raster.height));
    this.floatingChange = d.change({ tool: 'paste', layerId: this.s.layerId, frameId: this.s.frameId });
    this.s.set({ floating: { ...piece, x, y }, selection: null, tool: 'move' });
    this.s.redraw();
  }

  undo() {
    if (this.blocked()) return;
    if (this.active) return;
    this.commitFloating();
    if (this.history.undo(this.drawing)) this.onCommit();
  }

  redo() {
    if (this.blocked()) return;
    if (this.active) return;
    this.commitFloating();
    if (this.history.redo(this.drawing)) this.onCommit();
  }
}
