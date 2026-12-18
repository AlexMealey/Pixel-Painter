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
  faceNames?: Partial<Record<FaceName, string>>;
}

export interface McModel { id: string; name: string; width: number; height: number; boxes: Box[] }

export interface FaceRect { box: Box; face: FaceName; label: string; x: number; y: number; w: number; h: number }

/** Where each face of a box sits on the texture. */
export function boxFaces(b: Box): FaceRect[] {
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
    const [x, y, fw, fh] = rects[face];
    return { box: b, face, label: `${b.name} · ${b.faceNames?.[face] ?? face}`, x, y, w: fw, h: fh };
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

export const MC_MODELS: McModel[] = [
  { id: 'skin-classic', name: 'Player skin (classic arms)', width: 64, height: 64, boxes: player(false) },
  { id: 'skin-slim', name: 'Player skin (slim arms)', width: 64, height: 64, boxes: player(true) },
  {
    id: 'cape', name: 'Cape', width: 64, height: 32,
    boxes: [{ name: 'Cape', size: [10, 16, 1], uv: [0, 0], pos: [-5, -16, 0], faceNames: { front: 'outside', back: 'inside' } }],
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

/** Every distinct face on the texture (boxes sharing UVs, like the creeper's legs, appear once). */
export function modelFaces(m: McModel): FaceRect[] {
  const seen = new Set<string>();
  const out: FaceRect[] = [];
  for (const b of m.boxes) for (const f of boxFaces(b)) {
    const k = `${f.x},${f.y},${f.w},${f.h}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(b.name.startsWith('Leg ') ? { ...f, label: `Legs · ${f.face}` } : f);
  }
  return out;
}

const FACE_LIGHT: Record<FaceName, number> = { top: 0.72, bottom: 0.38, right: 0.5, front: 0.62, left: 0.5, back: 0.44 };

/** Colour-coded guide: one hue per body part, lighter faces toward the front, outer layers checkered. */
export function guideRaster(m: McModel): Raster {
  const r = new Raster(m.width, m.height);
  const parts = [...new Set(m.boxes.map((b) => b.uv.join()))];
  for (const f of modelFaces(m)) {
    const hue = (parts.indexOf(f.box.uv.join()) * 47 + 200) % 360;
    const [cr, cg, cb] = hslToRgb(hue, f.box.overlay ? 0.45 : 0.7, FACE_LIGHT[f.face]);
    const c = rgba(Math.round(cr), Math.round(cg), Math.round(cb));
    for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++)
      if (!f.box.overlay || (x + y) % 2 === 0) r.set(x, y, c);
  }
  return r;
}
