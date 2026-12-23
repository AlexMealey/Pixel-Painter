import * as Y from 'yjs';
import { Drawing, pxMapName, uid } from '@pp/core';
import { McModel, guideRaster, modelById, scaleModel, textureScale } from './models';

export interface McTemplate {
  id: string; name: string; group: string;
  /** Normal size. */
  width: number; height: number;
  /** Resolutions offered, as multiples of the normal size. */
  scales?: number[];
  /** What to know about the higher resolutions. */
  hdNote?: string;
  /** Box model for the UV guide, labels and 3D preview. */
  model?: string;
  /** Shown as a cube in the 3D preview. */
  block?: boolean;
  hint: string;
}

const PACK = 'Higher resolutions work through a resource pack.';
const CAPE = 'Higher resolutions need a cape mod; the normal game uses 64 × 32.';
const SKIN = 'Bedrock accepts 128 × 128 skins. Java needs a mod for them.';

export const MC_TEMPLATES: McTemplate[] = [
  { id: 'block', name: 'Block', group: 'Blocks & items', width: 16, height: 16, scales: [1, 2, 4, 8], hdNote: PACK, block: true, hint: 'One face texture (e.g. block/stone). Use one drawing per face for blocks like grass.' },
  { id: 'item', name: 'Item', group: 'Blocks & items', width: 16, height: 16, scales: [1, 2, 4, 8], hdNote: PACK, hint: 'An inventory item (e.g. item/diamond_sword).' },
  { id: 'particle', name: 'Particle', group: 'Blocks & items', width: 8, height: 8, hint: 'Particle texture.' },
  { id: 'skin-classic', name: 'Player skin (classic)', group: 'Skins & mobs', width: 64, height: 64, scales: [1, 2], hdNote: SKIN, model: 'skin-classic', hint: 'Steve-style 4-pixel arms, with the outer layer.' },
  { id: 'skin-slim', name: 'Player skin (slim)', group: 'Skins & mobs', width: 64, height: 64, scales: [1, 2], hdNote: SKIN, model: 'skin-slim', hint: 'Alex-style 3-pixel arms, with the outer layer.' },
  { id: 'cape', name: 'Cape', group: 'Skins & mobs', width: 64, height: 32, scales: [1, 2, 4, 8], hdNote: CAPE, model: 'cape', hint: 'The cape alone.' },
  { id: 'cape-elytra', name: 'Cape + elytra', group: 'Skins & mobs', width: 64, height: 32, scales: [1, 2, 4, 8], hdNote: 'For the cape, higher resolutions need a cape mod. The elytra can also come from a resource pack.', model: 'cape-elytra', hint: 'A cape and the elytra wings, which use the same file. Both wings share one picture.' },
  { id: 'creeper', name: 'Creeper', group: 'Skins & mobs', width: 64, height: 32, scales: [1, 2, 4], hdNote: PACK, model: 'creeper', hint: 'entity/creeper/creeper' },
  ...([[1, 1], [2, 1], [1, 2], [2, 2], [4, 2], [4, 3], [4, 4]] as const).map(([w, h]) => ({
    id: `painting-${w}x${h}`, name: `Painting ${w}×${h}`, group: 'Paintings', width: w * 16, height: h * 16, scales: [1, 2, 4], hdNote: PACK, hint: `${w} × ${h} blocks (painting/…)` })),
];

/** Templates that are no longer offered, but that existing drawings were made from. */
const OLD_TEMPLATES: McTemplate[] = [2, 4, 8].map((k) => ({ ...MC_TEMPLATES[0], id: `block-${16 * k}`, name: `Block HD ${16 * k}×`, width: 16 * k, height: 16 * k, scales: undefined }));

export const templateById = (id: string | undefined) => MC_TEMPLATES.find((t) => t.id === id) ?? OLD_TEMPLATES.find((t) => t.id === id);

/**
 * Create a drawing from a Minecraft template at `scale` times its normal size: a "Texture" layer,
 * plus a colour-coded UV guide below it for models.
 */
export function createFromTemplate(t: McTemplate, doc: Y.Doc, name: string, scale = 1): Drawing {
  const d = Drawing.create({ width: t.width * scale, height: t.height * scale, name, layerName: 'Texture' }, doc);
  const model = modelById(t.model);
  doc.transact(() => {
    d.meta.set('guide', t.id);
    if (!model) return;
    const id = uid();
    d.writeObj('layers', id, { name: 'UV guide', visible: true, locked: true, opacity: 0.6, isReference: true, order: -1 });
    const m = doc.getMap<number>(pxMapName(id, d.frames()[0].id));
    // filled in at 8×, the guide alone would take megabytes and could make the drawing too large to sync
    const g = guideRaster(scaleModel(model, scale), scale > 4);
    for (let y = 0; y < g.height; y++) for (let x = 0; x < g.width; x++) {
      const c = g.data[y * g.width + x];
      if (c & 255) m.set(`${x},${y}`, c);
    }
  });
  return d;
}

/** The template a drawing was made from (meta "guide"), if any. */
export const drawingTemplate = (d: Drawing) => templateById(d.meta.get('guide') as string | undefined);

/** The box model a drawing wears, at the drawing's resolution. `fits` is false when the canvas isn't a whole multiple of its size. */
export function drawingModel(d: Drawing): { model: McModel; fits: boolean } | null {
  const m = modelById(drawingTemplate(d)?.model);
  if (!m) return null;
  const k = textureScale(m, d.width, d.height);
  return { model: scaleModel(m, k ?? 1), fits: k !== null };
}

/** A drawing from texture frames (e.g. an imported animated texture): one layer, one frame each. */
export function drawingFromFrames(frames: import('@pp/core').Raster[], durations: number[], doc: Y.Doc, name: string): Drawing {
  const { width, height } = frames[0];
  const d = Drawing.create({ width, height, name, layerName: 'Texture' }, doc);
  const layer = d.layers()[0].id;
  doc.transact(() => {
    const ids = [d.frames()[0].id];
    d.framesMap.get(ids[0])!.set('duration', Math.max(10, Math.round(durations[0] ?? 100)));
    for (let i = 1; i < frames.length; i++) {
      const id = uid();
      d.writeObj('frames', id, { duration: Math.max(10, Math.round(durations[i] ?? 100)), order: i });
      ids.push(id);
    }
    frames.forEach((r, i) => {
      const m = doc.getMap<number>(pxMapName(layer, ids[i]));
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const c = r.data[y * width + x];
        if (c & 255) m.set(`${x},${y}`, c);
      }
    });
  });
  return d;
}
