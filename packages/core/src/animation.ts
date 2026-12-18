import { Change, Drawing, FrameInfo, pxMapName, uid } from './doc';
import { Raster } from './raster';
import { flatten } from './fileFormat';

export const DEFAULT_FRAME_MS = 100;
export const MIN_FRAME_MS = 10;
export const MAX_FRAME_MS = 60_000;

const clampMs = (ms: number) => Math.max(MIN_FRAME_MS, Math.min(MAX_FRAME_MS, Math.round(ms) || DEFAULT_FRAME_MS));

/** Order value that sorts between `a` and `b` (either may be missing). */
function between(a: number | undefined, b: number | undefined) {
  if (a === undefined && b === undefined) return 0;
  if (a === undefined) return b! - 1;
  if (b === undefined) return a + 1;
  return (a + b) / 2;
}

/**
 * Insert a frame after `afterId` (or at the end). With `copyFrom`, every layer's pixels of that frame
 * are copied, so "duplicate frame" is the usual way to animate. Returns the new frame id.
 */
export function addFrame(c: Change, opts: { afterId?: string; copyFrom?: string; duration?: number } = {}): string {
  const d = c.drawing;
  const frames = d.frames();
  const idx = opts.afterId ? frames.findIndex((f) => f.id === opts.afterId) : frames.length - 1;
  const prev = frames[idx], next = frames[idx + 1];
  const src = opts.copyFrom ? frames.find((f) => f.id === opts.copyFrom) : undefined;
  const id = uid();
  c.run(() => {
    c.create('frames', id, { duration: clampMs(opts.duration ?? src?.duration ?? prev?.duration ?? DEFAULT_FRAME_MS), order: between(prev?.order, next?.order) });
    if (src) for (const l of d.layers()) {
      const to = pxMapName(l.id, id);
      d.pixels(l.id, src.id).forEach((col, key) => c.setKey(to, key, col));
    }
  });
  return id;
}

/** Delete a frame (never the last one). Returns the id of the frame to show next. */
export function deleteFrame(c: Change, id: string): string | null {
  const frames = c.drawing.frames();
  if (frames.length <= 1) return null;
  const i = frames.findIndex((f) => f.id === id);
  if (i < 0) return null;
  c.remove('frames', id);
  return (frames[i + 1] ?? frames[i - 1]).id;
}

/** Move a frame one step earlier (-1) or later (+1). */
export function moveFrame(c: Change, id: string, dir: -1 | 1) {
  const frames = c.drawing.frames();
  const i = frames.findIndex((f) => f.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= frames.length) return;
  // the frame goes between frames[j] and its neighbour on the far side
  const far = frames[j + dir];
  const order = dir > 0 ? between(frames[j].order, far?.order) : between(far?.order, frames[j].order);
  c.setField('frames', id, 'order', order);
}

export function setFrameDuration(c: Change, id: string, ms: number) {
  c.setField('frames', id, 'duration', clampMs(ms));
}

/** Set the same duration on every frame. */
export function setAllDurations(c: Change, ms: number) {
  c.run(() => { for (const f of c.drawing.frames()) c.setField('frames', f.id, 'duration', clampMs(ms)); });
}

export interface RenderedFrame { id: string; duration: number; raster: Raster }

/** Every frame flattened (visible, non-reference layers), in order. */
export function renderFrames(d: Drawing): RenderedFrame[] {
  return d.frames().map((f: FrameInfo) => ({ id: f.id, duration: f.duration, raster: flatten(d, f.id) }));
}

export const totalDuration = (d: Drawing) => d.frames().reduce((s, f) => s + f.duration, 0);
