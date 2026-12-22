import { ReactNode, useEffect, useRef } from 'react';
import * as Y from 'yjs';
import { Drawing, IsoGuide, Raster, RGBA, blendOver, brushOffsets, flatten, isoCell } from '@pp/core';
import { ToolEngine, PointerIn } from './engine';
import { useEditor, useHover } from './state';
import { useSettings } from '../store/settings';

export const ZOOM_STEPS = [1, 2, 3, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128];

/** RGBA (0xRRGGBBAA) -> little-endian ImageData word (0xAABBGGRR). */
const toABGR = (c: RGBA) => (((c & 255) << 24) | (((c >>> 8) & 255) << 16) | (((c >>> 16) & 255) << 8) | (c >>> 24)) >>> 0;

interface Props {
  drawing: Drawing;
  engine: ToolEngine;
  /** Registered so the editor can call fit() (e.g. on open and on "0"). */
  onReady?: (api: { fit: () => void; zoomBy: (dir: 1 | -1) => void }) => void;
  /** Hovered pixel (canvas coordinates), or null when the pointer leaves. */
  onHover?: (p: [number, number] | null) => void;
  /** Overlays positioned over the canvas (cursors, comment pins, heatmap). */
  children?: ReactNode;
}

export function CanvasView({ drawing, engine, onReady, onHover, children }: Props) {
  const hoverCb = useRef(onHover);
  hoverCb.current = onHover;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const brushRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrapEl = wrapRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    // the outline of the brush has its own layer, so moving the pointer doesn't redraw the drawing
    const brushCanvas = brushRef.current!;
    const bctx = brushCanvas.getContext('2d')!;
    const art = document.createElement('canvas');
    const actx = art.getContext('2d')!;
    const ed = () => useEditor.getState();

    // ---------------------------------------------------------------- layer caches
    let caches = new Map<string, Raster>();
    let cacheFrame = '';
    let artDirty = true;
    let viewDirty = true;
    let onionDirty = true;
    const rebuild = () => {
      onionDirty = true;
      caches = new Map();
      cacheFrame = ed().frameId;
      for (const l of drawing.layers()) caches.set(l.id, drawing.readRaster(l.id, cacheFrame));
      artDirty = true;
    };
    rebuild();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    type AnyType = Y.AbstractType<any>;
    const typeNames = new Map<AnyType, string>();
    const nameOf = (t: AnyType) => {
      if (!typeNames.has(t)) drawing.doc.share.forEach((v, k) => typeNames.set(v, k));
      return typeNames.get(t);
    };
    const offTx = drawing.onChange((tx) => {
      let full = false;
      const ox = drawing.originX, oy = drawing.originY;
      tx.changed.forEach((keys, type) => {
        if (full) return;
        if (type._item) { full = true; return; } // nested (layer/frame properties)
        const name = nameOf(type);
        if (!name) return;
        if (!name.startsWith('px:')) { full = true; return; }
        const [, layerId, frameId] = name.split(':');
        if (frameId !== cacheFrame) { onionDirty = true; return; }
        const r = caches.get(layerId);
        if (!r) { full = true; return; }
        const m = type as unknown as Y.Map<number>;
        for (const k of keys) {
          if (k === null) continue;
          const i = k.indexOf(',');
          r.set(+k.slice(0, i) - ox, +k.slice(i + 1) - oy, m.get(k) ?? 0);
        }
        artDirty = true;
      });
      if (full) rebuild();
      schedule();
    });

    // ---------------------------------------------------------------- composite
    let imageData: ImageData | null = null;
    const compositeArt = () => {
      const w = drawing.width, h = drawing.height;
      if (art.width !== w || art.height !== h || !imageData) {
        art.width = w; art.height = h;
        imageData = new ImageData(w, h);
      }
      const out = new Uint32Array(w * h);
      const s = ed();
      const preview = engine.preview;
      const floating = s.floating;
      for (const l of drawing.layers()) {
        if (!l.visible) continue;
        const r = caches.get(l.id);
        if (!r || r.width !== w || r.height !== h) { rebuild(); return compositeArt(); }
        const active = l.id === s.layerId;
        const op = l.opacity * (l.isReference ? 0.6 : 1);
        for (let i = 0; i < out.length; i++) {
          let c = r.data[i];
          if (active && preview) { const p = preview.get(i); if (p !== undefined) c = p; }
          if (c & 255) out[i] = blendOver(out[i], c, op);
        }
        if (active && floating) {
          const fr = floating.raster;
          for (let y = 0; y < fr.height; y++) for (let x = 0; x < fr.width; x++) {
            const tx = x + floating.x, ty = y + floating.y;
            const c = fr.data[y * fr.width + x];
            if (tx < 0 || ty < 0 || tx >= w || ty >= h || !(c & 255)) continue;
            out[ty * w + tx] = blendOver(out[ty * w + tx], c, op);
          }
        }
      }
      const px = new Uint32Array(imageData!.data.buffer);
      for (let i = 0; i < out.length; i++) px[i] = toABGR(out[i]);
      actx.putImageData(imageData!, 0, 0);
      artDirty = false;
    };

    // ---------------------------------------------------------------- onion skin
    // the previous frame tinted red and the next one tinted blue, drawn faintly over the current frame
    const onion = document.createElement('canvas');
    const octx = onion.getContext('2d')!;
    const buildOnion = () => {
      onionDirty = false;
      const w = drawing.width, h = drawing.height;
      onion.width = w; onion.height = h;
      const frames = drawing.frames();
      const i = frames.findIndex((f) => f.id === ed().frameId);
      const img = new ImageData(w, h);
      const out = new Uint32Array(img.data.buffer);
      const tints: [string | undefined, number, number, number][] = [[frames[i - 1]?.id, 255, 40, 60], [frames[i + 1]?.id, 40, 120, 255]];
      for (const [id, tr, tg, tb] of tints) {
        if (!id) continue;
        const r = flatten(drawing, id).data;
        for (let k = 0; k < r.length; k++) {
          const c = r[k];
          if (!(c & 255)) continue;
          const mix = (v: number, t: number) => (v + t) >> 1;
          out[k] = toABGR(((mix(c >>> 24, tr) << 24) | (mix((c >>> 16) & 255, tg) << 16) | (mix((c >>> 8) & 255, tb) << 8) | Math.round((c & 255) * 0.4)) >>> 0);
        }
      }
      octx.putImageData(img, 0, 0);
    };

    // ---------------------------------------------------------------- selection outline
    /** The edges of a mask; keeps the last few, as the selection and the outline are drawn every time. */
    const edgePaths = new Map<Uint8Array, Path2D>();
    const edgePath = (m: Uint8Array) => {
      const known = edgePaths.get(m);
      if (known) return known;
      const w = drawing.width, h = drawing.height;
      const p = new Path2D();
      const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] === 1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!at(x, y)) continue;
        if (!at(x, y - 1)) { p.moveTo(x, y); p.lineTo(x + 1, y); }
        if (!at(x, y + 1)) { p.moveTo(x, y + 1); p.lineTo(x + 1, y + 1); }
        if (!at(x - 1, y)) { p.moveTo(x, y); p.lineTo(x, y + 1); }
        if (!at(x + 1, y)) { p.moveTo(x + 1, y); p.lineTo(x + 1, y + 1); }
      }
      if (edgePaths.size > 3) edgePaths.delete(edgePaths.keys().next().value!);
      edgePaths.set(m, p);
      return p;
    };

    // ---------------------------------------------------------------- isometric grid
    let isoKey = '';
    let isoPath = new Path2D();
    /** Edges between pixels of different tiles, so the grid steps along the pixels. */
    const isoGridPath = (g: IsoGuide) => {
      const w = drawing.width, h = drawing.height;
      const key = [w, h, g.tile, g.x, g.y].join();
      if (key === isoKey) return isoPath;
      const p = new Path2D();
      let above: string[] = [];
      for (let y = 0; y < h; y++) {
        const row: string[] = [];
        for (let x = 0; x < w; x++) {
          row.push(isoCell(x, y, g).join());
          if (x && row[x] !== row[x - 1]) { p.moveTo(x, y); p.lineTo(x, y + 1); }
          if (y && row[x] !== above[x]) { p.moveTo(x, y); p.lineTo(x + 1, y); }
        }
        above = row;
      }
      isoKey = key; isoPath = p;
      return p;
    };

    // ---------------------------------------------------------------- background
    let checkerKey = '';
    let checker: CanvasPattern | null = null;
    const checkerboard = (a: string, b: string, size: number) => {
      const key = [a, b, size].join();
      if (key !== checkerKey) {
        const tile = document.createElement('canvas');
        tile.width = tile.height = size * 2;
        const t = tile.getContext('2d')!;
        t.fillStyle = a; t.fillRect(0, 0, size * 2, size * 2);
        t.fillStyle = b; t.fillRect(0, 0, size, size); t.fillRect(size, size, size, size);
        checker = ctx.createPattern(tile, 'repeat');
        checkerKey = key;
      }
      return checker!;
    };

    // ---------------------------------------------------------------- brush outline
    let brushDrawn: [number, number, number, number] | null = null;
    /** Outline the pixels under the brush, here or (from the 3D view) wherever they are on the texture. */
    const drawBrush = () => {
      const dpr = window.devicePixelRatio || 1;
      if (brushCanvas.width !== canvas.width || brushCanvas.height !== canvas.height) {
        brushCanvas.width = canvas.width; brushCanvas.height = canvas.height;
        brushDrawn = null;
      }
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (brushDrawn) bctx.clearRect(...brushDrawn);
      brushDrawn = null;
      const s = ed(), z = s.zoom, w = drawing.width, limit = engine.limit?.mask;
      const pts: (readonly [number, number])[] = [];
      if (hover && ['pencil', 'eraser', 'shade', 'dither'].includes(s.tool)) {
        for (const [ox, oy] of brushOffsets(s.brushSize, s.brushShape)) {
          const x = hover[0] + ox, y = hover[1] + oy;
          if (!limit || (x >= 0 && x < w && limit[y * w + x])) pts.push([x, y]);
        }
      }
      const onModel = useHover.getState();
      if (onModel.from === 'model' && onModel.pts) pts.push(...onModel.pts);
      // an empty layer over the drawing still costs time in every frame
      brushCanvas.hidden = !pts.length;
      if (!pts.length) return;
      bctx.strokeStyle = '#ffffffc0';
      bctx.lineWidth = 1;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of pts) {
        bctx.strokeRect(s.panX + x * z + 0.5, s.panY + y * z + 0.5, z - 1, z - 1);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
      brushDrawn = [s.panX + x0 * z - 1, s.panY + y0 * z - 1, (x1 - x0 + 1) * z + 3, (y1 - y0 + 1) * z + 3];
    };
    let brushRaf = 0;
    const scheduleBrush = () => { if (!raf && !brushRaf) brushRaf = requestAnimationFrame(() => { brushRaf = 0; drawBrush(); }); };

    // ---------------------------------------------------------------- draw
    let hover: [number, number] | null = null;
    let raf = 0;
    let antsOffset = 0;
    const schedule = () => { viewDirty = true; if (!raf) raf = requestAnimationFrame(draw); };

    const css = getComputedStyle(document.documentElement);
    function draw() {
      raf = 0;
      if (!viewDirty) return;
      viewDirty = false;
      const s = ed();
      const st = useSettings.getState();
      if (cacheFrame !== s.frameId) rebuild();
      if (artDirty || engine.preview || s.floating) compositeArt();
      const dpr = window.devicePixelRatio || 1;
      const cw = wrapEl.clientWidth, ch = wrapEl.clientHeight;
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = css.getPropertyValue('--canvas-bg') || '#15161c';
      ctx.fillRect(0, 0, cw, ch);
      const w = drawing.width, h = drawing.height, z = s.zoom;
      const X = s.panX, Y_ = s.panY;

      const limit = engine.limit?.mask.length === w * h ? engine.limit : null;
      const pattern = checkerboard(st.checkerA, st.checkerB, st.checkerSize);
      const background = (ax: number, ay: number, x: number, y: number, bw: number, bh: number) => {
        ctx.save();
        ctx.translate(ax, ay);
        ctx.fillStyle = pattern;
        ctx.fillRect(x, y, bw, bh);
        ctx.restore();
      };
      const showOnion = s.onion && drawing.frames().length > 1;
      if (showOnion && (onionDirty || onion.width !== w || onion.height !== h)) buildOnion();

      // The used areas, or the whole canvas, as far as they are in view: [x0, y0, x1, y1] in pixels of the drawing.
      // Drawing a few rectangles is much faster than clipping to their shape.
      const vx0 = Math.floor(-X / z), vy0 = Math.floor(-Y_ / z), vx1 = Math.ceil((cw - X) / z), vy1 = Math.ceil((ch - Y_) / z);
      const areas = (limit ? limit.rects : [[0, 0, w, h]])
        .map(([x, y, rw, rh]) => [Math.max(x, vx0), Math.max(y, vy0), Math.min(x + rw, vx1), Math.min(y + rh, vy1)])
        .filter(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0);
      if (limit) {
        // whole screen pixels, so no seams show between the rectangles
        const snap = (v: number) => Math.round(v * dpr) / dpr;
        for (const [x0, y0, x1, y1] of areas) {
          const l = snap(X + x0 * z), t = snap(Y_ + y0 * z), aw = snap(X + x1 * z) - l, ah = snap(Y_ + y1 * z) - t;
          background(X, Y_, l - X, t - Y_, aw, ah);
          ctx.drawImage(art, x0, y0, x1 - x0, y1 - y0, l, t, aw, ah);
          if (showOnion) ctx.drawImage(onion, x0, y0, x1 - x0, y1 - y0, l, t, aw, ah);
        }
      } else {
        const tiles = s.tilePreview ? [-1, 0, 1] : [0];
        for (const ty of tiles) for (const tx of tiles) {
          const ax = X + tx * w * z, ay = Y_ + ty * h * z;
          background(ax, ay, 0, 0, w * z, h * z);
          ctx.globalAlpha = tx || ty ? 0.75 : 1;
          ctx.drawImage(art, ax, ay, w * z, h * z);
          ctx.globalAlpha = 1;
        }
        if (showOnion) ctx.drawImage(onion, X, Y_, w * z, h * z);
      }

      // grid
      const lines = (step: number, color: string) => {
        ctx.beginPath();
        for (const [x0, y0, x1, y1] of areas) {
          const l = X + x0 * z, r = X + x1 * z, t = Y_ + y0 * z, b = Y_ + y1 * z;
          for (let x = Math.max(1, Math.ceil(x0 / step)) * step; x < x1; x += step) { ctx.moveTo(X + x * z + 0.5, t); ctx.lineTo(X + x * z + 0.5, b); }
          for (let y = Math.max(1, Math.ceil(y0 / step)) * step; y < y1; y += step) { ctx.moveTo(l, Y_ + y * z + 0.5); ctx.lineTo(r, Y_ + y * z + 0.5); }
        }
        ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.stroke();
      };
      if (st.grid && z >= st.gridMinZoom) lines(1, st.gridColor);
      const iso = drawing.iso;
      if (iso) {
        // too dense to be useful when tiles are only a few screen pixels wide
        if (z >= 2 && iso.tile * z >= 24) {
          ctx.save();
          if (limit) {
            const area = new Path2D();
            for (const [x0, y0, x1, y1] of areas) area.rect(X + x0 * z, Y_ + y0 * z, (x1 - x0) * z, (y1 - y0) * z);
            ctx.clip(area);
          }
          ctx.translate(X + 0.5, Y_ + 0.5); ctx.scale(z, z);
          ctx.lineWidth = 1 / z; ctx.strokeStyle = '#4dd2ff80';
          ctx.stroke(isoGridPath(iso));
          ctx.restore();
        }
      } else if (st.majorGrid > 0 && z >= 3) lines(st.majorGrid, '#ffffff40');
      if (limit) {
        ctx.save();
        ctx.translate(X, Y_); ctx.scale(z, z);
        ctx.lineWidth = 1 / z; ctx.strokeStyle = '#ffffff50';
        ctx.stroke(edgePath(limit.mask));
        ctx.restore();
      } else { ctx.strokeStyle = '#00000080'; ctx.strokeRect(X - 0.5, Y_ - 0.5, w * z + 1, h * z + 1); }

      // symmetry axes
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#4dd2ff';
      if (s.symH) { ctx.beginPath(); ctx.moveTo(X + (w * z) / 2, Y_ - 8); ctx.lineTo(X + (w * z) / 2, Y_ + h * z + 8); ctx.stroke(); }
      if (s.symV) { ctx.beginPath(); ctx.moveTo(X - 8, Y_ + (h * z) / 2); ctx.lineTo(X + w * z + 8, Y_ + (h * z) / 2); ctx.stroke(); }

      // selection (marching ants)
      const outline = (p: Path2D) => {
        ctx.save();
        ctx.translate(X, Y_); ctx.scale(z, z);
        ctx.lineWidth = 1 / z;
        ctx.setLineDash([4 / z, 4 / z]);
        ctx.strokeStyle = '#000'; ctx.lineDashOffset = antsOffset / z; ctx.stroke(p);
        ctx.strokeStyle = '#fff'; ctx.lineDashOffset = (antsOffset + 4) / z; ctx.stroke(p);
        ctx.restore();
      };
      if (s.selection && !s.floating) outline(edgePath(s.selection));
      if (s.floating) {
        const f = s.floating;
        const p = new Path2D(); p.rect(f.x, f.y, f.raster.width, f.raster.height);
        outline(p);
      }
      const sp = engine.selectPreview;
      if (sp) {
        const p = new Path2D();
        if (sp.kind === 'rect') {
          p.rect(Math.min(sp.x0, sp.x1), Math.min(sp.y0, sp.y1), Math.abs(sp.x1 - sp.x0) + 1, Math.abs(sp.y1 - sp.y0) + 1);
        } else {
          sp.pts.forEach(([x, y], i) => (i ? p.lineTo(x + 0.5, y + 0.5) : p.moveTo(x + 0.5, y + 0.5)));
        }
        outline(p);
      }
      ctx.setLineDash([]);

      wrapEl.classList.toggle('hand', s.tool === 'hand');
      drawBrush();
      if (s.selection || s.floating || sp) {
        antsOffset = (antsOffset + 0.25) % 8;
        viewDirty = true;
        raf = requestAnimationFrame(draw);
      }
    }

    // ---------------------------------------------------------------- view helpers
    const zoomAt = (newZoom: number, sx: number, sy: number) => {
      const s = ed();
      newZoom = Math.max(ZOOM_STEPS[0], Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], newZoom));
      const ax = (sx - s.panX) / s.zoom, ay = (sy - s.panY) / s.zoom;
      s.set({ zoom: newZoom, panX: sx - ax * newZoom, panY: sy - ay * newZoom });
    };
    const stepZoom = (dir: 1 | -1, sx = wrapEl.clientWidth / 2, sy = wrapEl.clientHeight / 2) => {
      const z = ed().zoom;
      const next = dir > 0 ? ZOOM_STEPS.find((v) => v > z) : [...ZOOM_STEPS].reverse().find((v) => v < z);
      if (next) zoomAt(next, sx, sy);
    };
    const fit = () => {
      const cw = wrapEl.clientWidth, ch = wrapEl.clientHeight;
      const b = engine.limit?.bounds ?? { x: 0, y: 0, w: drawing.width, h: drawing.height };
      const raw = Math.min(cw / b.w, ch / b.h) * 0.85;
      const zoom = [...ZOOM_STEPS].reverse().find((v) => v <= raw) ?? 1;
      ed().set({ zoom, panX: Math.round((cw - b.w * zoom) / 2 - b.x * zoom), panY: Math.round((ch - b.h * zoom) / 2 - b.y * zoom) });
    };
    onReady?.({ fit, zoomBy: (d) => stepZoom(d) });

    // ---------------------------------------------------------------- input
    const toArt = (e: { clientX: number; clientY: number }) => {
      const r = canvas.getBoundingClientRect();
      const s = ed();
      return [(e.clientX - r.left - s.panX) / s.zoom, (e.clientY - r.top - s.panY) / s.zoom] as const;
    };
    const local = (e: { clientX: number; clientY: number }) => {
      const r = canvas.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top] as const;
    };
    const mkIn = (e: PointerEvent, button: number): PointerIn => {
      const [x, y] = toArt(e);
      return {
        x, y, button, pressure: e.pressure || 0.5, pen: e.pointerType === 'pen',
        shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey,
      };
    };

    let spaceDown = false;
    let pan: { id: number; sx: number; sy: number; px: number; py: number } | null = null;
    let drawingPointer: number | null = null;
    let lastPenTime = 0;
    const touches = new Map<number, { x: number; y: number; t: number; sx: number; sy: number }>();
    let gesture: { dist: number; cx: number; cy: number; zoom: number; panX: number; panY: number; start: number; moved: boolean } | null = null;
    let pendingTouch: { e: PointerEvent; timer: number } | null = null;

    const startPan = (e: PointerEvent) => {
      const s = ed();
      pan = { id: e.pointerId, sx: e.clientX, sy: e.clientY, px: s.panX, py: s.panY };
      wrapEl.classList.add('panning');
    };
    const stopPan = () => { pan = null; wrapEl.classList.remove('panning'); };
    const startStroke = (e: PointerEvent, button: number) => {
      // Alt still picks a colour, and the ends and buttons of a pen keep their own jobs
      const penButton = e.pointerType === 'pen' && useSettings.getState().tablet && button !== 0;
      if (ed().tool === 'hand' && !e.altKey && !penButton) return startPan(e);
      drawingPointer = e.pointerId;
      engine.down(mkIn(e, button));
    };

    const onDown = (e: PointerEvent) => {
      const st = useSettings.getState();
      try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic or already-released pointer */ }
      if (e.pointerType === 'pen') lastPenTime = performance.now();
      if (e.pointerType === 'touch') {
        if (st.tablet && st.palmRejection && performance.now() - lastPenTime < 1500) return; // palm while pen nearby
        const [lx, ly] = local(e);
        touches.set(e.pointerId, { x: lx, y: ly, t: performance.now(), sx: lx, sy: ly });
        if (touches.size === 2 && st.touchGestures) {
          if (pendingTouch) { clearTimeout(pendingTouch.timer); pendingTouch = null; }
          if (drawingPointer !== null) { engine.cancel(); drawingPointer = null; }
          stopPan();
          const [a, b] = [...touches.values()];
          const s = ed();
          gesture = { dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, zoom: s.zoom, panX: s.panX, panY: s.panY, start: performance.now(), moved: false };
          return;
        }
        if (touches.size === 1) {
          // wait briefly so a second finger can turn this into a gesture instead of a dot
          pendingTouch = { e, timer: window.setTimeout(() => { if (pendingTouch) { startStroke(pendingTouch.e, 0); pendingTouch = null; } }, 70) };
        }
        return;
      }
      const barrelPan = e.pointerType === 'pen' && st.tablet && e.button === 2 && st.barrel === 'pan';
      if (e.button === 1 || spaceDown || barrelPan) {
        startPan(e);
        return;
      }
      if (drawingPointer !== null || pan) return;
      const button = e.pointerType === 'pen' && st.tablet && (e.button === 5 || (e.buttons & 32)) ? 5 : e.button === 2 ? 2 : 0;
      if (e.button !== 0 && e.button !== 2 && e.button !== 5) return;
      startStroke(e, button);
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'pen') lastPenTime = performance.now();
      const [ax, ay] = toArt(e);
      const hx = Math.floor(ax), hy = Math.floor(ay);
      if (!hover || hover[0] !== hx || hover[1] !== hy) { hover = [hx, hy]; if (ed().tool !== 'hand') scheduleBrush(); hoverCb.current?.(hover); }
      const t = touches.get(e.pointerId);
      if (t) [t.x, t.y] = local(e);
      if (pan && e.pointerId === pan.id) {
        ed().set({ panX: pan.px + e.clientX - pan.sx, panY: pan.py + e.clientY - pan.sy });
        return;
      }
      if (t) {
        const { x: lx, y: ly } = t;
        if (gesture && touches.size >= 2) {
          const [a, b] = [...touches.values()];
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
          if (Math.abs(dist - gesture.dist) > 10 || Math.hypot(cx - gesture.cx, cy - gesture.cy) > 10) gesture.moved = true;
          const zoom = Math.max(1, Math.min(128, gesture.zoom * (dist / gesture.dist)));
          const artX = (gesture.cx - gesture.panX) / gesture.zoom, artY = (gesture.cy - gesture.panY) / gesture.zoom;
          ed().set({ zoom, panX: cx - artX * zoom, panY: cy - artY * zoom });
          return;
        }
        if (pendingTouch && pendingTouch.e.pointerId === e.pointerId && Math.hypot(lx - t.sx, ly - t.sy) > 4) {
          clearTimeout(pendingTouch.timer);
          const first = pendingTouch.e;
          pendingTouch = null;
          startStroke(first, 0);
        }
      }
      if (drawingPointer === e.pointerId) {
        const events = e.getCoalescedEvents?.() ?? [e];
        for (const ce of events.length ? events : [e]) engine.move(mkIn(ce, 0));
      }
    };

    const onUp = (e: PointerEvent) => {
      if (pan && e.pointerId === pan.id) { stopPan(); touches.delete(e.pointerId); return; }
      if (touches.has(e.pointerId)) {
        touches.delete(e.pointerId);
        if (pendingTouch && pendingTouch.e.pointerId === e.pointerId) {
          clearTimeout(pendingTouch.timer);
          startStroke(pendingTouch.e, 0);
          pendingTouch = null;
        }
        if (gesture) {
          if (touches.size === 0) {
            if (!gesture.moved && performance.now() - gesture.start < 300) engine.undo();
            gesture = null;
          }
          return;
        }
      }
      if (drawingPointer === e.pointerId) {
        drawingPointer = null;
        engine.up();
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const [sx, sy] = local(e);
      const s = ed();
      if (e.shiftKey && !e.ctrlKey) { s.set({ panX: s.panX - (e.deltaY || e.deltaX) }); return; }
      if (e.ctrlKey && Math.abs(e.deltaY) < 50 && !Number.isInteger(e.deltaY)) {
        zoomAt(s.zoom * Math.exp(-e.deltaY * 0.01), sx, sy); // trackpad pinch: smooth
        return;
      }
      stepZoom(e.deltaY < 0 ? 1 : -1, sx, sy);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        spaceDown = e.type === 'keydown';
        wrapEl.classList.toggle('pan-ready', spaceDown);
        if (spaceDown) e.preventDefault();
      }
    };
    const onLeave = () => { hover = null; scheduleBrush(); hoverCb.current?.(null); };
    const noMenu = (e: Event) => e.preventDefault();

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', noMenu);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    const ro = new ResizeObserver(schedule);
    ro.observe(wrapEl);
    const unsubEd = useEditor.subscribe(schedule);
    const unsubSt = useSettings.subscribe(schedule);
    const unsubHover = useHover.subscribe(scheduleBrush);
    schedule();

    return () => {
      offTx();
      unsubEd(); unsubSt(); unsubHover();
      ro.disconnect();
      cancelAnimationFrame(raf);
      cancelAnimationFrame(brushRaf);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', noMenu);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [drawing, engine, onReady]);

  return (
    <div ref={wrapRef} className="canvas-wrap">
      <canvas ref={canvasRef} className="canvas" />
      <canvas ref={brushRef} className="brush-outline" />
      {children && <div className="canvas-overlay">{children}</div>}
    </div>
  );
}
