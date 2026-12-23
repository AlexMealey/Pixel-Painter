import { Change, Raster, writeRaster } from '@pp/core';
import { templateById } from './templates';
import { Box, FaceRect, MC_MODELS, McModel, boxFaces, guideRaster, modelById, modelOutline, scaleModel, textureScale } from './models';

/** Player skins have the same layout except for the arms: 4 pixels wide (classic) or 3 (slim). */
export type SkinId = 'skin-classic' | 'skin-slim';
export const isSkin = (id: string | undefined): id is SkinId => id === 'skin-classic' || id === 'skin-slim';
export const otherSkin = (id: SkinId): SkinId => (id === 'skin-slim' ? 'skin-classic' : 'skin-slim');

const isArm = (b: Box) => (b.part ?? b.name).endsWith(' arm');
const skinAt = (id: SkinId, scale: number): McModel => scaleModel(modelById(id)!, scale);

/**
 * Which kind of player skin an image is, or null when it doesn't look like one. A skin has every part of
 * the body filled in and nothing in the areas the game ignores. It is slim when the strips that only
 * 4-pixel arms use are empty too.
 */
export function detectSkin(r: Raster): SkinId | null {
  const k = textureScale(modelById('skin-classic')!, r.width, r.height);
  if (!k) return null;
  const slim = skinAt('skin-slim', k), classic = skinAt('skin-classic', k);
  const pixels = (faces: FaceRect[]) => {
    const out: number[] = [];
    for (const f of faces) for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++) out.push(y * r.width + x);
    return out;
  };
  const colour = (i: number) => (r.data[i] & 255 ? r.data[i] : 0);
  /** The most common colour of some pixels, and which part of them has it. */
  const main = (at: number[]) => {
    const n = new Map<number, number>();
    for (const i of at) n.set(colour(i), (n.get(colour(i)) ?? 0) + 1);
    const [c, count] = [...n].reduce((a, b) => (b[1] > a[1] ? b : a));
    return { c, share: count / at.length };
  };
  const body = pixels(slim.boxes.filter((b) => !b.overlay).flatMap((b) => boxFaces(b, k)));
  if (body.filter((i) => colour(i)).length < body.length * 0.9 || main(body).share === 1) return null;
  const unused: number[] = [];
  modelOutline(classic).mask.forEach((used, i) => { if (!used) unused.push(i); });
  const back = main(unused);
  if (back.share < 0.9) return null;

  const arms = (m: McModel) => pixels(m.boxes.filter((b) => !b.overlay && isArm(b)).flatMap((b) => boxFaces(b, k)));
  const slimArms = arms(slim), inSlim = new Set(slimArms);
  const strip = arms(classic).filter((i) => !inSlim.has(i));
  if (strip.filter((i) => !colour(i)).length > strip.length / 2) return 'skin-slim';
  // some programs save the empty areas black, white or in one background colour
  const s = main(strip);
  const filler = s.c === back.c || s.c === 0x000000ff || s.c === 0xffffffff;
  const arm = main(slimArms);
  // (the game's own slim skins are black there, one of them with a few stray pixels)
  return s.share >= 0.9 && filler && !(arm.share >= 0.9 && arm.c === s.c) ? 'skin-slim' : 'skin-classic';
}

/**
 * Redraw the arms and sleeves of a skin at the other width. Going slim leaves out the column second from the body,
 * so the edges still meet their neighbours; going classic repeats the middle one. Everything else stays.
 */
export function convertArms(r: Raster, to: SkinId): Raster {
  const k = textureScale(modelById(to)!, r.width, r.height);
  if (!k) return r;
  const from = skinAt(otherSkin(to), k).boxes.filter(isArm), target = skinAt(to, k).boxes.filter(isArm);
  const out = r.clone();
  for (const b of [...from, ...target]) for (const f of boxFaces(b, k))
    for (let y = f.y; y < f.y + f.h; y++) out.data.fill(0, y * r.width + f.x, y * r.width + f.x + f.w);
  from.forEach((b, n) => {
    const source = boxFaces(b, k), dest = boxFaces(target[n], k);
    dest.forEach((f, i) => {
      const s = source[i];
      // the extra column of a 4-pixel arm, counted from the left of this face
      const front = b.pos[0] < 0 ? 2 : 1, extra = f.face === 'back' ? 3 - front : front;
      const column = (c: number) => {
        if (s.w === f.w) return c;
        if (to === 'skin-slim') return c < extra ? c : c + 1;
        return c === extra ? 1 : c < extra ? c : c - 1;
      };
      for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++)
        out.set(f.x + x, f.y + y, r.get(s.x + column(Math.floor(x / k)) * k + (x % k), s.y + y));
    });
  });
  return out;
}

/** Give a drawing another model (a template id, or undefined for none). Its colour guide changes along, unless it was edited. */
export function setDrawingModel(c: Change, templateId: string | undefined) {
  const d = c.drawing, model = modelById(templateById(templateId)?.model);
  const k = model && textureScale(model, d.width, d.height);
  if (model && k) {
    const guides = MC_MODELS.filter((m) => m.width === model.width && m.height === model.height)
      .flatMap((m) => [false, true].map((edges) => guideRaster(scaleModel(m, k), edges)));
    const next = guideRaster(scaleModel(model, k), k > 4);
    for (const l of d.layers()) if (l.isReference) for (const f of d.frames()) {
      const r = d.readRaster(l.id, f.id);
      if (guides.some((g) => g.data.every((v, i) => v === r.data[i]))) writeRaster(c, l.id, f.id, next);
    }
  }
  c.setMeta('guide', templateId);
}

/** Convert a drawing of a player skin to the other arm width: every layer and frame, the guide and the 3D model. */
export function convertSkin(c: Change, to: SkinId) {
  const d = c.drawing;
  for (const l of d.layers()) if (!l.isReference) for (const f of d.frames()) writeRaster(c, l.id, f.id, convertArms(d.readRaster(l.id, f.id), to));
  setDrawingModel(c, to);
}
