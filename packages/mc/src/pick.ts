import { Box, FACES, FaceName, McModel, boxFaces, oppositeSide } from './models';

/**
 * The 3D view's camera and the maths to find which texture pixel is under the pointer. The view is
 * drawn with CSS 3D; `cameraTransform` and `cameraPerspective` give it exactly what `pickTexel` undoes.
 */
export interface Camera {
  /** Degrees, as in CSS rotateY / rotateX. */
  yaw: number;
  pitch: number;
  /** Screen pixels per model unit. */
  scale: number;
  /** Screen pixels from the middle of the view. */
  panX: number;
  panY: number;
}

/** Eye distance in model units. It grows with the scale on screen, so zooming in doesn't distort the model. */
const EYE = 160;
export const cameraPerspective = (scale: number) => EYE * scale;
export const cameraTransform = (c: Camera) => `translate(${c.panX}px, ${c.panY}px) rotateX(${c.pitch}deg) rotateY(${c.yaw}deg)`;

export interface FaceArea { x: number; y: number; w: number; h: number }

/** A box as drawn: position around the view's centre, and the texture area on each face. */
export interface Solid {
  box: Box;
  /** How much bigger than the box each side is drawn (outer layer). */
  inflate: number;
  /** `locked` faces show another texture and can't be painted; flipped ones show their area mirrored. */
  faces: Partial<Record<FaceName, FaceArea & { locked?: boolean; flipX?: boolean; flipY?: boolean }>>;
}

export interface Hit { solid: Solid; face: FaceName; area: FaceArea; locked: boolean; /** Texture pixel. */ x: number; y: number }

/** Size of a face in model units, before inflating. */
export function faceSize(face: FaceName, [w, h, d]: readonly number[]): [number, number] {
  return face === 'front' || face === 'back' ? [w, h] : face === 'left' || face === 'right' ? [d, h] : [w, d];
}

/** The texture pixel seen at a screen point, measured from the middle of the view. Null beside the model. */
export function pickTexel(solids: Solid[], cam: Camera, sx: number, sy: number): Hit | null {
  const rad = Math.PI / 180;
  const cp = Math.cos(cam.pitch * rad), sp = Math.sin(cam.pitch * rad), cy = Math.cos(cam.yaw * rad), sn = Math.sin(cam.yaw * rad);
  const toModel = (x: number, y: number, z: number) => {
    const y1 = y * cp + z * sp, z1 = z * cp - y * sp;
    return [x * cy - z1 * sn, y1, x * sn + z1 * cy];
  };
  const eye = toModel(-cam.panX / cam.scale, -cam.panY / cam.scale, EYE);
  const dir = toModel(sx / cam.scale, sy / cam.scale, -EYE);

  let nearest = Infinity;
  let hit: Hit | null = null;
  for (const solid of solids) {
    const { box, inflate } = solid;
    const size = box.size.map((v) => v + inflate * 2);
    const lo = box.pos.map((v) => v - inflate);
    let enter = -Infinity, leave = Infinity, axis = 0;
    for (let i = 0; i < 3; i++) {
      const a = (lo[i] - eye[i]) / dir[i], b = (lo[i] + size[i] - eye[i]) / dir[i];
      if (Math.min(a, b) > enter) { enter = Math.min(a, b); axis = i; }
      leave = Math.min(leave, Math.max(a, b));
    }
    if (enter > leave || enter <= 0 || enter >= nearest) continue;
    const face: FaceName = axis === 0 ? (dir[0] > 0 ? 'right' : 'left') : axis === 1 ? (dir[1] > 0 ? 'top' : 'bottom') : dir[2] < 0 ? 'front' : 'back';
    const area = solid.faces[face];
    if (!area) continue;
    nearest = enter;
    const [px, py, pz] = [0, 1, 2].map((i) => (eye[i] + dir[i] * enter - lo[i]) / size[i]);
    const u = face === 'back' ? 1 - px : face === 'right' ? pz : face === 'left' ? 1 - pz : px;
    const v = face === 'top' ? pz : face === 'bottom' ? 1 - pz : py;
    const cell = (t: number, n: number, flip?: boolean) => Math.max(0, Math.min(n - 1, Math.floor((flip ? 1 - t : t) * n)));
    hit = {
      solid, face, area: { x: area.x, y: area.y, w: area.w, h: area.h }, locked: !!area.locked,
      x: area.x + cell(u, area.w, area.flipX), y: area.y + cell(v, area.h, area.flipY),
    };
  }
  return hit;
}

export interface SolidOptions {
  /** Draw the outer layer (hat, jacket, ...). */
  outer: boolean;
  /** Body parts to leave out, with their outer layer. */
  hidden?: readonly string[];
}

/** Centre height of a model, so it can be drawn around the middle of the view. */
export function modelSpan(m: McModel): { top: number; bottom: number } {
  return { top: Math.min(...m.boxes.map((b) => b.pos[1])), bottom: Math.max(...m.boxes.map((b) => b.pos[1] + b.size[1])) };
}

export function modelSolids(m: McModel, { outer, hidden = [] }: SolidOptions): Solid[] {
  const { top, bottom } = modelSpan(m);
  return m.boxes.filter((b) => (outer || !b.overlay) && !hidden.includes(partOf(b))).map((b) => ({
    box: { ...b, pos: [b.pos[0], b.pos[1] - (top + bottom) / 2, b.pos[2]] },
    inflate: b.inflate ?? 0,
    faces: Object.fromEntries(boxFaces(b, m.scale).map((f) => [f.face, { x: f.x, y: f.y, w: f.w, h: f.h, flipX: f.flipX, flipY: f.flipY }])),
  }));
}

/** A 16-unit cube that shows a whole texture on every face; `locked` faces show something else. */
export function blockSolid(width: number, height: number, locked: readonly FaceName[] = []): Solid {
  return {
    box: { name: 'Block', size: [16, 16, 16], pos: [-8, -8, -8], uv: [0, 0] }, inflate: 0,
    faces: Object.fromEntries(FACES.map((f) => [f, { x: 0, y: 0, w: width, h: height, locked: locked.includes(f) }])),
  };
}

export const partOf = (b: Box) => b.part ?? b.name;
/** Body parts of a model, each with its outer layer. */
export const modelParts = (m: McModel) => [...new Set(m.boxes.map(partOf))];

/**
 * The texture pixel at the mirrored spot on the model: right arm to left arm, one half of the face
 * to the other. Null where the texture isn't used or the model has no matching part.
 */
export function mirrorTexel(m: McModel, x: number, y: number): [number, number] | null {
  for (const b of m.boxes) for (const f of boxFaces(b, m.scale)) {
    if (x < f.x || y < f.y || x >= f.x + f.w || y >= f.y + f.h) continue;
    const twin = m.boxes.find((o) => !o.overlay === !b.overlay && o.pos[0] === -(b.pos[0] + b.size[0]) &&
      o.pos[1] === b.pos[1] && o.pos[2] === b.pos[2] && o.size.every((v, i) => v === b.size[i]));
    if (!twin) return null;
    const t = boxFaces(twin, m.scale).find((o) => o.face === oppositeSide(f.face))!;
    // two parts may share one picture, one of them flipped: then the mirrored spot is the same pixel
    const dx = !f.flipX === !t.flipX ? f.w - 1 - (x - f.x) : x - f.x;
    return [t.x + dx, t.y + (y - f.y)];
  }
  return null;
}
