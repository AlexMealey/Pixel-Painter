import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { Drawing, Pt, Raster, flatten } from '@pp/core';
import {
  Camera, FaceArea, FaceName, Hit, McModel, Solid, blockSolid, cameraPerspective, cameraTransform, drawingModel, drawingTemplate, faceSize,
  modelParts, modelSolids, pickTexel,
} from '@pp/mc';
import { useEditor, useHover } from '../editor/state';
import { MODEL_TOOLS, PointerIn, ToolEngine } from '../editor/engine';
import { FrameTexture, TextureSource, stillTexture } from '../editor/frameTexture';
import { useSettings } from '../store/settings';
import { loadDrawingDoc } from '../store/library';

export type EditorView = '2d' | 'split' | '3d';

export interface McViewState {
  labels: boolean; outer: boolean; spin: boolean;
  view: EditorView;
  /** Only the tools and the view, no header, sidebar or timeline. */
  full: boolean;
  paintOn: 'body' | 'outer';
  /** Body parts that are switched off. */
  hidden: string[];
  /** Mirror painting across the model. */
  mirror: boolean;
  /** Other drawings shown on a block's top and bottom. */
  blockTop: string; blockBottom: string;
}
/** Parts of the state that belong to one drawing. */
export const FRESH_VIEW = { view: '2d', full: false, paintOn: 'body', hidden: [], mirror: false, blockTop: '', blockBottom: '' } satisfies Partial<McViewState>;
export const useMcView = create<McViewState>(() => ({ labels: true, outer: true, spin: true, ...FRESH_VIEW }));

// ---------------------------------------------------------------- what to show

/** A Minecraft model wearing the drawing, or a block with it on every face. */
export type Subject = McModel | 'block';

export function subjectOf(drawing: Drawing, texturePath: string): Subject | null {
  const t = drawingTemplate(drawing);
  return drawingModel(drawing)?.model ?? (t?.block || texturePath.startsWith('block/') ? 'block' : null);
}

/** The current frame, kept up to date while painting. */
function useFrameTexture(drawing: Drawing): TextureSource | null {
  const frameId = useEditor((s) => s.frameId);
  const [tex, setTex] = useState<FrameTexture | null>(null);
  useEffect(() => {
    if (!frameId || !drawing.framesMap.has(frameId)) return;
    const t = new FrameTexture(drawing, frameId);
    setTex(t);
    return () => t.dispose();
  }, [drawing, frameId]);
  return tex;
}

/** Textures of the other drawings chosen for a block's top and bottom. */
function useBlockSides(): Partial<Record<FaceName, TextureSource>> {
  const top = useMcView((s) => s.blockTop), bottom = useMcView((s) => s.blockBottom);
  const [loaded, setLoaded] = useState<Record<string, TextureSource>>({});
  useEffect(() => {
    for (const id of new Set([top, bottom])) {
      if (!id || loaded[id]) continue;
      void loadDrawingDoc(id).then((d) => {
        const f = d?.frames()[0];
        if (d && f) setLoaded((l) => ({ ...l, [id]: stillTexture(flatten(d, f.id)) }));
      });
    }
  }, [top, bottom, loaded]);
  return useMemo(() => ({ ...(loaded[top] && { top: loaded[top] }), ...(loaded[bottom] && { bottom: loaded[bottom] }) }), [loaded, top, bottom]);
}

function useScene(drawing: Drawing, subject: Subject) {
  const texture = useFrameTexture(drawing);
  const sides = useBlockSides();
  const outer = useMcView((s) => s.outer), hidden = useMcView((s) => s.hidden);
  const { width, height } = drawing;
  const solids = useMemo(
    () => (subject === 'block' ? [blockSolid(width, height, Object.keys(sides) as FaceName[])] : modelSolids(subject, { outer, hidden })),
    [subject, width, height, sides, outer, hidden],
  );
  return { texture, sides, solids };
}

// ---------------------------------------------------------------- drawing it (CSS 3D, no WebGL needed)

const ROT: Record<FaceName, string> = {
  front: '', back: 'rotateY(180deg)', right: 'rotateY(-90deg)', left: 'rotateY(90deg)', top: 'rotateX(90deg)', bottom: 'rotateX(-90deg)',
};

/** Outline of a set of pixels inside an area, as an SVG path in pixels of that area. */
function outlinePath(pts: Pt[], a: FaceArea): string {
  const own = pts.filter(([x, y]) => x >= a.x && y >= a.y && x < a.x + a.w && y < a.y + a.h);
  const has = new Set(own.map((p) => p.join()));
  let d = '';
  for (const [x, y] of own) {
    const l = x - a.x, t = y - a.y;
    if (!has.has(`${x},${y - 1}`)) d += `M${l} ${t}h1`;
    if (!has.has(`${x},${y + 1}`)) d += `M${l} ${t + 1}h1`;
    if (!has.has(`${x - 1},${y}`)) d += `M${l} ${t}v1`;
    if (!has.has(`${x + 1},${y}`)) d += `M${l + 1} ${t}v1`;
  }
  return d;
}

const Face = memo(function Face({ solid, face, k, source, faded, grid, outline }: {
  solid: Solid; face: FaceName; k: number; source: TextureSource; faded: boolean; grid: boolean; outline: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { locked, flipX, flipY, ...own } = solid.faces[face]!;
  const flip = flipX || flipY ? { transform: `scale(${flipX ? -1 : 1}, ${flipY ? -1 : 1})` } : undefined;
  const { x: ax, y: ay, w: aw, h: ah } = locked ? { x: 0, y: 0, w: source.raster.width, h: source.raster.height } : own;
  useLayoutEffect(() => {
    const ctx = ref.current!.getContext('2d')!;
    const paint = (changed: FaceArea | null) => {
      const x0 = Math.max(ax, changed?.x ?? ax), y0 = Math.max(ay, changed?.y ?? ay);
      const x1 = Math.min(ax + aw, changed ? changed.x + changed.w : Infinity), y1 = Math.min(ay + ah, changed ? changed.y + changed.h : Infinity);
      if (x0 >= x1 || y0 >= y1) return;
      const part = new Raster(x1 - x0, y1 - y0);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) part.data[(y - y0) * part.width + x - x0] = source.raster.get(x, y);
      ctx.putImageData(new ImageData(part.toRGBABytes() as Uint8ClampedArray<ArrayBuffer>, part.width, part.height), x0 - ax, y0 - ay);
    };
    paint(null);
    return source.subscribe(paint);
  }, [source, ax, ay, aw, ah]);

  const { box, inflate } = solid;
  const size = box.size.map((v) => (v + inflate * 2) * k);
  const [w, h] = faceSize(face, size);
  const [cx, cy, cz] = box.size.map((v, i) => (box.pos[i] + v / 2) * k);
  const out = (face === 'front' || face === 'back' ? size[2] : face === 'left' || face === 'right' ? size[0] : size[1]) / 2;
  return (
    <div className={'face3d' + (box.overlay ? '' : ' base') + (faded ? ' faded' : '') + (grid ? ' gridded' : '')} data-face={`${box.name}/${face}`}
      style={{
        width: w, height: h, ['--cell-x' as string]: `${w / aw}px`, ['--cell-y' as string]: `${h / ah}px`,
        transform: `translate3d(${cx - w / 2}px, ${cy - h / 2}px, ${cz}px) ${ROT[face]} translateZ(${out}px)`,
      }}>
      <canvas ref={ref} width={aw} height={ah} style={flip} />
      {outline && (
        <svg viewBox={`0 0 ${aw} ${ah}`} preserveAspectRatio="none" style={flip}>
          <path d={outline} className="halo" /><path d={outline} />
        </svg>
      )}
    </div>
  );
});

function Stage({ solids, camera, texture, sides, fadeOuter = false, grid = null, hover }: {
  solids: Solid[]; camera: Camera; texture: TextureSource; sides: Partial<Record<FaceName, TextureSource>>;
  fadeOuter?: boolean; /** Which layer gets grid lines; on both they would run through each other. */ grid?: 'body' | 'outer' | null; hover?: Pt[] | null;
}) {
  return (
    <div className="stage3d" style={{ transform: cameraTransform(camera) }}>
      {solids.flatMap((solid) => (Object.keys(solid.faces) as FaceName[]).map((face) => {
        const f = solid.faces[face]!;
        return (
          <Face key={`${solid.box.name}/${face}`} solid={solid} face={face} k={camera.scale} source={(f.locked && sides[face]) || texture}
            faded={fadeOuter && !!solid.box.overlay} grid={grid === (solid.box.overlay ? 'outer' : 'body')} outline={hover && !f.locked ? outlinePath(hover, f) : ''} />
        );
      }))}
    </div>
  );
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The small look-only preview in the sidebar. */
export function ModelPreview({ drawing, subject }: { drawing: Drawing; subject: Subject }) {
  const { texture, sides, solids } = useScene(drawing, subject);
  const spin = useMcView((s) => s.spin);
  const [angles, setAngles] = useState({ yaw: -30, pitch: -15 });
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  useEffect(() => {
    if (!spin || reducedMotion()) return;
    let raf = 0, last = performance.now();
    const tick = (t: number) => {
      const turn = (t - last) * 0.03;
      if (!drag.current) setAngles((a) => ({ ...a, yaw: (a.yaw + turn) % 360 }));
      last = t;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [spin]);
  const tall = subject === 'block' ? 16 : spanOf(subject);
  const scale = subject === 'block' ? 6 : Math.max(2, Math.floor(150 / tall));
  if (!texture) return null;
  return (
    <div className="scene3d" style={{ height: tall * scale + (subject === 'block' ? 74 : 60), perspective: cameraPerspective(scale) }} data-testid="preview-3d"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, ...angles }; }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) setAngles({ yaw: d.yaw + (e.clientX - d.x) * 0.6, pitch: clampPitch(d.pitch - (e.clientY - d.y) * 0.6) });
      }}
      onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)}>
      <Stage solids={solids} camera={{ ...angles, scale, panX: 0, panY: 0 }} texture={texture} sides={sides} />
    </div>
  );
}

const clampPitch = (p: number) => Math.max(-90, Math.min(90, p));
const spanOf = (m: McModel) => Math.max(...m.boxes.map((b) => b.pos[1] + b.size[1])) - Math.min(...m.boxes.map((b) => b.pos[1]));

// ---------------------------------------------------------------- the large, paintable view

const MIN_SCALE = 2, MAX_SCALE = 96;
const START = { yaw: -30, pitch: -15 };
const SIDES: [string, number, number][] = [['Front', 0, 0], ['Back', 180, 0], ['Left', -90, 0], ['Right', 90, 0], ['Top', 0, -90], ['Bottom', 0, 90]];

export function ModelView({ drawing, engine, subject, onReady, onHover }: {
  drawing: Drawing; engine: ToolEngine; subject: Subject;
  onReady: (api: { fit: () => void; zoomBy: (dir: 1 | -1) => void }) => void;
  /** Texture pixel under the pointer, for other people's view of where you are. */
  onHover: (p: [number, number] | null) => void;
}) {
  const { texture, sides, solids } = useScene(drawing, subject);
  const { outer, paintOn, hidden, mirror } = useMcView();
  const grid = useSettings((s) => s.grid);
  const tool = useEditor((s) => s.tool);
  const hover = useHover((s) => s.pts);
  const sceneRef = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useState<Camera>({ ...START, scale: 10, panX: 0, panY: 0 });
  const layered = subject !== 'block' && subject.boxes.some((b) => b.overlay);

  // the input handlers are attached once and read the latest values from here
  const now = useRef({ camera, targets: solids, texel: 1 });
  now.current = {
    camera,
    targets: layered ? solids.filter((s) => !!s.box.overlay === (paintOn === 'outer')) : solids,
    texel: subject === 'block' ? 16 / Math.max(drawing.width, drawing.height) : 1 / (subject.scale ?? 1),
  };
  const hoverCb = useRef(onHover);
  hoverCb.current = onHover;

  const move = useCallback((change: (c: Camera) => Partial<Camera>) => setCamera((c) => {
    const n = { ...c, ...change(c) };
    return { ...n, pitch: clampPitch(n.pitch), scale: Math.max(MIN_SCALE, Math.min(MAX_SCALE, n.scale)) };
  }), []);
  /** Zoom keeping the point (x, y), measured from the middle of the view, in place. */
  const zoomAt = useCallback((factor: number, x = 0, y = 0) => move((c) => {
    const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, c.scale * factor)), r = scale / c.scale;
    return { scale, panX: x - (x - c.panX) * r, panY: y - (y - c.panY) * r };
  }), [move]);
  const fit = useCallback(() => {
    const el = sceneRef.current;
    if (!el) return;
    const tall = subject === 'block' ? 24 : spanOf(subject) + 4;
    const wide = subject === 'block' ? 26 : 2 * Math.max(...subject.boxes.map((b) => Math.hypot(Math.max(-b.pos[0], b.pos[0] + b.size[0]), b.size[2] / 2))) + 2;
    move(() => ({ scale: Math.floor(Math.min(el.clientHeight / tall, el.clientWidth / wide) * 0.92), panX: 0, panY: 0 }));
  }, [subject, move]);
  useLayoutEffect(() => { fit(); onReady({ fit, zoomBy: (dir) => zoomAt(dir > 0 ? 1.25 : 0.8) }); }, [fit, zoomAt, onReady]);

  useEffect(() => {
    const el = sceneRef.current!;
    const centred = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2] as const;
    };
    const pickAt = (x: number, y: number) => pickTexel(now.current.targets, now.current.camera, x, y);
    const input = (e: PointerEvent, hit: Hit, button: number): PointerIn => ({
      x: hit.x, y: hit.y, face: hit.area, button, pressure: e.pressure || 0.5, pen: e.pointerType === 'pen',
      shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey,
    });
    const canPaint = (alt: boolean) => {
      const t = alt ? 'picker' : useEditor.getState().tool;
      return MODEL_TOOLS.includes(t) && (!engine.readOnly || t === 'picker');
    };

    let hoverKey = '';
    const setHover = (hit: Hit | null, alt = false) => {
      const s = useEditor.getState();
      const key = hit && !hit.locked ? [hit.x, hit.y, hit.area.x, hit.area.y, s.tool, s.brushSize, alt].join() : '';
      if (key === hoverKey) return;
      hoverKey = key;
      const shown = !!hit && !!key && canPaint(alt);
      useHover.setState({ from: 'model', pts: shown ? (alt ? [[hit.x, hit.y]] : engine.footprint(hit.x, hit.y, hit.area)) : null });
      hoverCb.current(hit && key ? [hit.x, hit.y] : null);
    };

    let space = false;
    let turn: { id: number; x: number; y: number; pan: boolean } | null = null;
    let stroke: { id: number; x: number; y: number } | null = null;
    let lastPen = -Infinity;
    const touches = new Map<number, { x: number; y: number }>();
    let gesture: { dist: number; x: number; y: number; start: number; moved: boolean } | null = null;
    let waiting: { e: PointerEvent; timer: number } | null = null;

    /** Paint if the pointer is on the model, otherwise turn it. */
    const begin = (e: PointerEvent, button: number) => {
      const [x, y] = centred(e);
      const hit = pickAt(x, y);
      if (hit && !hit.locked && canPaint(e.altKey)) {
        stroke = { id: e.pointerId, x, y };
        engine.down(input(e, hit, button));
      } else turn = { id: e.pointerId, x: e.clientX, y: e.clientY, pan: e.shiftKey };
    };
    const orbit = (dx: number, dy: number, pan: boolean) =>
      move((c) => (pan ? { panX: c.panX + dx, panY: c.panY + dy } : { yaw: (c.yaw + dx * 0.5) % 360, pitch: c.pitch - dy * 0.5 }));

    const onDown = (e: PointerEvent) => {
      const st = useSettings.getState();
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic or already-released pointer */ }
      if (e.pointerType === 'pen') lastPen = performance.now();
      if (e.pointerType === 'touch') {
        if (st.tablet && st.palmRejection && performance.now() - lastPen < 1500) return; // palm while the pen is nearby
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 2 && st.touchGestures) {
          if (waiting) { clearTimeout(waiting.timer); waiting = null; }
          if (stroke) { engine.cancel(); stroke = null; }
          turn = null;
          const [a, b] = [...touches.values()];
          gesture = { dist: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, start: performance.now(), moved: false };
        } else if (touches.size === 1) {
          // wait briefly so a second finger can turn this into a gesture instead of a dot
          waiting = { e, timer: window.setTimeout(() => { if (waiting) { begin(waiting.e, 0); waiting = null; } }, 70) };
        }
        return;
      }
      if (stroke || turn) return;
      const barrelPan = e.pointerType === 'pen' && st.tablet && e.button === 2 && st.barrel === 'pan';
      if (e.button === 1 || space || barrelPan) {
        e.preventDefault();
        turn = { id: e.pointerId, x: e.clientX, y: e.clientY, pan: e.shiftKey };
        return;
      }
      if (e.button !== 0 && e.button !== 2 && e.button !== 5) return;
      begin(e, e.pointerType === 'pen' && st.tablet && (e.button === 5 || e.buttons & 32) ? 5 : e.button === 2 ? 2 : 0);
    };

    /** Follow the pointer across the model in steps smaller than a pixel of the texture. */
    const follow = (e: PointerEvent) => {
      if (!stroke) return;
      const [x, y] = centred(e);
      const step = Math.max(1, now.current.camera.scale * now.current.texel * 0.4);
      const n = Math.min(500, Math.max(1, Math.ceil(Math.hypot(x - stroke.x, y - stroke.y) / step)));
      for (let i = 1; i <= n; i++) {
        const hit = pickAt(stroke.x + ((x - stroke.x) * i) / n, stroke.y + ((y - stroke.y) * i) / n);
        if (hit && !hit.locked) engine.move(input(e, hit, 0));
        else engine.gap();
      }
      stroke.x = x; stroke.y = y;
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'pen') lastPen = performance.now();
      const touch = touches.get(e.pointerId);
      if (touch) {
        touch.x = e.clientX; touch.y = e.clientY;
        if (gesture) {
          if (touches.size < 2) return;
          const [a, b] = [...touches.values()];
          const dist = Math.hypot(a.x - b.x, a.y - b.y), x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
          if (!gesture.moved && Math.abs(dist - gesture.dist) < 10 && Math.hypot(x - gesture.x, y - gesture.y) < 10) return;
          gesture.moved = true;
          zoomAt(dist / gesture.dist, ...centred({ clientX: x, clientY: y }));
          orbit(x - gesture.x, y - gesture.y, false);
          gesture.dist = dist; gesture.x = x; gesture.y = y;
          return;
        }
        if (waiting?.e.pointerId === e.pointerId && Math.hypot(e.clientX - waiting.e.clientX, e.clientY - waiting.e.clientY) > 4) {
          clearTimeout(waiting.timer);
          const first = waiting.e;
          waiting = null;
          begin(first, 0);
        }
      }
      if (turn?.id === e.pointerId) {
        orbit(e.clientX - turn.x, e.clientY - turn.y, turn.pan);
        turn.x = e.clientX; turn.y = e.clientY;
        setHover(null);
        return;
      }
      if (stroke?.id === e.pointerId) {
        const events = e.getCoalescedEvents?.() ?? [];
        for (const c of events.length ? events : [e]) follow(c);
      }
      // with the Hand nothing is outlined, so there is nothing to look up
      if (e.pointerType !== 'touch') setHover(useEditor.getState().tool === 'hand' && !e.altKey ? null : pickAt(...centred(e)), e.altKey);
    };

    const onUp = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      if (waiting?.e.pointerId === e.pointerId) {
        clearTimeout(waiting.timer);
        begin(waiting.e, 0);
        waiting = null;
      }
      if (gesture) {
        if (touches.size) return;
        if (!gesture.moved && performance.now() - gesture.start < 300) engine.undo();
        gesture = null;
        return;
      }
      if (turn?.id === e.pointerId) turn = null;
      if (stroke?.id === e.pointerId) { stroke = null; engine.up(); }
    };
    const onLeave = () => setHover(null);
    const onWheel = (e: WheelEvent) => { e.preventDefault(); zoomAt(Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.002), ...centred(e)); };
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      space = e.type === 'keydown';
      if (space) e.preventDefault();
    };
    const noMenu = (e: Event) => e.preventDefault();

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('contextmenu', noMenu);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      if (waiting) clearTimeout(waiting.timer);
      if (stroke) engine.up(); // the view was closed mid-stroke: keep what was painted
      setHover(null);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('contextmenu', noMenu);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [engine, move, zoomAt]);

  const set = useMcView.setState;
  return (
    <div className="model-view" data-testid="model-view">
      <div className="model-bar">
        {layered && <>
          <div className="seg" role="group" aria-label="Paint on">
            <button className={paintOn === 'body' ? 'active' : ''} aria-pressed={paintOn === 'body'} title="Paint the body; the outer layer is see-through" onClick={() => set({ paintOn: 'body' })}>Body</button>
            <button className={paintOn === 'outer' ? 'active' : ''} aria-pressed={paintOn === 'outer'} title="Paint the hat, jacket, sleeves and trousers" onClick={() => set({ paintOn: 'outer', outer: true })}>Outer</button>
          </div>
          <label className="check"><input type="checkbox" checked={outer} onChange={(e) => set({ outer: e.target.checked, ...(!e.target.checked && { paintOn: 'body' }) })} /> Show outer layer</label>
        </>}
        <label className="check" title="Also paint the matching spot on the other side of the model">
          <input type="checkbox" checked={mirror} onChange={(e) => set({ mirror: e.target.checked })} /> Mirror on model
        </label>
        {subject !== 'block' && modelParts(subject).length > 1 && (
          <div className="parts" role="group" aria-label="Parts">
            {modelParts(subject).map((p) => (
              <button key={p} className={hidden.includes(p) ? '' : 'active'} aria-pressed={!hidden.includes(p)} title={`${hidden.includes(p) ? 'Show' : 'Hide'} ${p.toLowerCase()}`}
                onClick={() => set({ hidden: hidden.includes(p) ? hidden.filter((h) => h !== p) : [...hidden, p] })}>{p}</button>
            ))}
          </div>
        )}
        <span className="spacer" />
        <div className="parts" role="group" aria-label="Look from">
          {SIDES.map(([name, yaw, pitch]) => <button key={name} onClick={() => move(() => ({ yaw, pitch }))}>{name}</button>)}
          <button onClick={() => { move(() => START); fit(); }}>Reset</button>
        </div>
      </div>
      <div ref={sceneRef} className={'scene3d large' + (MODEL_TOOLS.includes(tool) ? '' : ' turn-only')} data-testid="model-scene" style={{ perspective: cameraPerspective(camera.scale) }}>
        {texture && <Stage solids={solids} camera={camera} texture={texture} sides={sides} fadeOuter={layered && paintOn === 'body'} grid={grid && camera.scale * now.current.texel >= 6 ? (layered ? paintOn : 'body') : null} hover={hover} />}
      </div>
    </div>
  );
}
