import { Raster, rgba, hslToRgb } from '@pp/core';

/**
 * Minecraft "box UV" models: each box unwraps onto the texture in the standard layout, so the same
 * data drives the UV guide layer, the face labels and the 3D preview.
 * Coordinates: x to the viewer's right (the model's left), y down, z toward the viewer; `pos` is the
 * box's minimum corner in texture pixels, with the feet at y = 0.
 */
export type FaceName = 'top' | 'bottom' | 'right' | 'front' | 'left' | 'back';
export const FACES: FaceName[] = ['top', 'bottom', 'right', 'front', 'left', 'back'];

export interface Box {
  name: string;
  size: [number, number, number];
  uv: [number, number];
  pos: [number, number, number];
  /** Outer layer (hat, jacket, ...), drawn slightly larger. */
  overlay?: boolean;
  /** How much bigger each side is drawn (outer layer). */
  inflate?: number;
  /** Body part an outer layer belongs to (defaults to the box's own name). */
  part?: string;
  /** Uses its texture flipped left to right, like the second of two wings sharing one picture. */
  mirror?: boolean;
  /** Shown from behind: the texture's "back" is the side facing the viewer. */
  turned?: boolean;
  faceNames?: Partial<Record<FaceName, string>>;
}

export interface McModel {
  id: string; name: string;
  /** Normal texture size. */
  width: number; height: number;
  boxes: Box[];
  /** Texture pixels per model unit: 2 for a texture twice the normal size. The shape stays the same. */
  scale?: number;
}

/** Where a face sits on the texture. A flipped face shows its area mirrored. */
export interface FaceRect { box: Box; face: FaceName; label: string; x: number; y: number; w: number; h: number; flipX?: boolean; flipY?: boolean }

const BEHIND: Record<FaceName, FaceName> = { front: 'back', back: 'front', left: 'right', right: 'left', top: 'top', bottom: 'bottom' };
const ACROSS: Record<FaceName, FaceName> = { ...BEHIND, front: 'front', back: 'back' };
/** The same face on the other side of the model. */
export const oppositeSide = (f: FaceName) => ACROSS[f];

/** Where each face of a box sits on the texture, for a texture `scale` times the normal size. */
export function boxFaces(b: Box, scale = 1): FaceRect[] {
  const [w, h, d] = b.size, [u, v] = b.uv;
  const rects: Record<FaceName, [number, number, number, number]> = {
    top: [u + d, v, w, d],
    bottom: [u + d + w, v, w, d],
    right: [u, v + d, d, h],
    front: [u + d, v + d, w, h],
    left: [u + d + w, v + d, d, h],
    back: [u + 2 * d + w, v + d, w, h],
  };
  return FACES.map((face) => {
    const flat = face === 'top' || face === 'bottom';
    let from = face, flipX = false, flipY = false;
    if (b.turned) { from = BEHIND[from]; flipX = flipY = flat; }
    if (b.mirror) { from = ACROSS[from]; flipX = !flipX; }
    const [x, y, fw, fh] = rects[from].map((n) => n * scale);
    return { box: b, face, label: `${b.name} · ${b.faceNames?.[face] ?? face}`, x, y, w: fw, h: fh, ...(flipX && { flipX }), ...(flipY && { flipY }) };
  }).filter((f) => f.w > 0 && f.h > 0);
}

function player(slim: boolean): Box[] {
  const aw = slim ? 3 : 4;
  // each outer part is a hair smaller than the last, so overlapping ones never share a plane and flicker
  let inflate = 0.51;
  const part = (name: string, size: [number, number, number], pos: [number, number, number], uv: [number, number], outer: [number, number], outerName: string): Box[] => [
    { name, size, pos, uv },
    { name: outerName, size, pos, uv: outer, overlay: true, part: name, inflate: (inflate -= 0.01) },
  ];
  return [
    ...part('Head', [8, 8, 8], [-4, -32, -4], [0, 0], [32, 0], 'Hat'),
    ...part('Body', [8, 12, 4], [-4, -24, -2], [16, 16], [16, 32], 'Jacket'),
    ...part('Right arm', [aw, 12, 4], [-4 - aw, -24, -2], [40, 16], [40, 32], 'Right sleeve'),
    ...part('Left arm', [aw, 12, 4], [4, -24, -2], [32, 48], [48, 48], 'Left sleeve'),
    ...part('Right leg', [4, 12, 4], [-4, -12, -2], [0, 16], [0, 32], 'Right trouser'),
    ...part('Left leg', [4, 12, 4], [0, -12, -2], [16, 48], [0, 48], 'Left trouser'),
  ];
}

const cape = (y: number): Box => ({ name: 'Cape', size: [10, 16, 1], uv: [0, 0], pos: [-5, y, 0], faceNames: { front: 'outside', back: 'inside' } });
// The elytra uses the cape's file, beside the cape. Seen from behind the player, with the left wing on the left.
const wing = (name: string, x: number, mirror: boolean): Box => ({
  name, size: [10, 20, 2], uv: [22, 0], pos: [x, -20, 0], part: 'Wings', turned: true, mirror,
  faceNames: { front: 'outside', back: 'inside', left: 'edge', right: 'edge' },
});

export const MC_MODELS: McModel[] = [
  { id: 'skin-classic', name: 'Player skin (classic arms)', width: 64, height: 64, boxes: player(false) },
  { id: 'skin-slim', name: 'Player skin (slim arms)', width: 64, height: 64, boxes: player(true) },
  {
    id: 'cape', name: 'Cape', width: 64, height: 32,
    boxes: [cape(-16)],
  },
  {
    id: 'cape-elytra', name: 'Cape and elytra', width: 64, height: 32,
    boxes: [cape(-38), wing('Left wing', -10.5, false), wing('Right wing', 0.5, true)],
  },
  {
    id: 'creeper', name: 'Creeper', width: 64, height: 32,
    boxes: [
      { name: 'Head', size: [8, 8, 8], uv: [0, 0], pos: [-4, -26, -4] },
      { name: 'Body', size: [8, 12, 4], uv: [16, 16], pos: [-4, -18, -2] },
      ...[[-4, 2], [0, 2], [-4, -6], [0, -6]].map(([x, z], i): Box => ({ name: `Leg ${i + 1}`, size: [4, 6, 4], uv: [0, 16], pos: [x, -6, z] })),
    ],
  },
];

export const modelById = (id: string | undefined) => MC_MODELS.find((m) => m.id === id);

/** How many times bigger than normal a texture is, or null when it isn't a whole multiple both ways. */
export function textureScale(m: { width: number; height: number }, width: number, height: number): number | null {
  const k = width / m.width;
  return Number.isInteger(k) && k >= 1 && height === m.height * k ? k : null;
}

const scaled = new Map<string, McModel>();
/** The model for a texture `scale` times the normal size. The same object is returned each time. */
export function scaleModel(m: McModel, scale: number): McModel {
  if (scale === (m.scale ?? 1)) return m;
  const key = `${m.id}:${scale}`;
  if (!scaled.has(key)) scaled.set(key, { ...m, scale });
  return scaled.get(key)!;
}

/** Every distinct face on the texture (boxes sharing UVs, like the creeper's legs, appear once). */
export function modelFaces(m: McModel): FaceRect[] {
  const seen = new Set<string>();
  const out: FaceRect[] = [];
  for (const b of m.boxes) for (const f of boxFaces(b, m.scale)) {
    const k = `${f.x},${f.y},${f.w},${f.h}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(b.name.startsWith('Leg ') ? { ...f, label: `Legs · ${f.face}` } : b.name.endsWith(' wing') ? { ...f, label: f.label.replace(b.name, 'Wings') } : f);
  }
  return out;
}

const FACE_LIGHT: Record<FaceName, number> = { top: 0.72, bottom: 0.38, right: 0.5, front: 0.62, left: 0.5, back: 0.44 };

/** 1 for every texture pixel the model uses. */
export function usedMask(m: McModel): Uint8Array {
  const k = m.scale ?? 1, w = m.width * k;
  const mask = new Uint8Array(w * m.height * k);
  for (const f of modelFaces(m)) for (let y = f.y; y < f.y + f.h; y++) mask.fill(1, y * w + f.x, y * w + f.x + f.w);
  return mask;
}

/** The part of the texture a model uses. */
export interface Outline {
  mask: Uint8Array;
  /** The same area as few rectangles that don't overlap: [x, y, w, h]. */
  rects: [number, number, number, number][];
  bounds: { x: number; y: number; w: number; h: number };
}

/** Runs of used pixels, joined with the same run on the rows below. */
function maskRects(mask: Uint8Array, w: number): Outline['rects'] {
  const rects: Outline['rects'] = [];
  let open = new Map<string, Outline['rects'][number]>();
  for (let y = 0; y * w < mask.length; y++) {
    const next: typeof open = new Map();
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      const x0 = x;
      while (x < w && mask[y * w + x]) x++;
      const key = `${x0},${x}`, r = open.get(key) ?? [x0, y, x - x0, 0];
      if (!r[3]) rects.push(r);
      r[3]++;
      next.set(key, r);
    }
    open = next;
  }
  return rects;
}

const outlines = new WeakMap<McModel, Outline>();
export function modelOutline(m: McModel): Outline {
  let o = outlines.get(m);
  if (!o) {
    const f = modelFaces(m);
    const x = Math.min(...f.map((r) => r.x)), y = Math.min(...f.map((r) => r.y));
    const bounds = { x, y, w: Math.max(...f.map((r) => r.x + r.w)) - x, h: Math.max(...f.map((r) => r.y + r.h)) - y };
    const mask = usedMask(m);
    outlines.set(m, o = { mask, rects: maskRects(mask, m.width * (m.scale ?? 1)), bounds });
  }
  return o;
}

/**
 * Colour-coded guide: one hue per body part, lighter faces toward the front, outer layers checkered.
 * `edges` colours only the rim of each face, to keep very large drawings small.
 */
export function guideRaster(m: McModel, edges = false): Raster {
  const k = m.scale ?? 1, rim = edges ? Math.max(1, k >> 2) : Infinity;
  const r = new Raster(m.width * k, m.height * k);
  const parts = [...new Set(m.boxes.map((b) => b.uv.join()))];
  for (const f of modelFaces(m)) {
    const hue = (parts.indexOf(f.box.uv.join()) * 47 + 200) % 360;
    const [cr, cg, cb] = hslToRgb(hue, f.box.overlay ? 0.45 : 0.7, FACE_LIGHT[f.face]);
    const c = rgba(Math.round(cr), Math.round(cg), Math.round(cb));
    for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++)
      if (Math.min(x - f.x, y - f.y, f.x + f.w - 1 - x, f.y + f.h - 1 - y) < rim && (!f.box.overlay || (Math.floor(x / k) + Math.floor(y / k)) % 2 === 0)) r.set(x, y, c);
  }
  return r;
}
