import * as Y from 'yjs';
import { Drawing, pxMapName, uid } from '@pp/core';
import { guideRaster, modelById } from './models';

export interface McTemplate {
  id: string; name: string; group: string; width: number; height: number;
  /** Box model for the UV guide, labels and 3D preview. */
  model?: string;
  /** Shown as a cube in the 3D preview. */
  block?: boolean;
  hint: string;
}

export const MC_TEMPLATES: McTemplate[] = [
  { id: 'block', name: 'Block', group: 'Blocks & items', width: 16, height: 16, block: true, hint: 'One face texture (e.g. block/stone). Use one drawing per face for blocks like grass.' },
  ...[2, 4, 8].map((k) => ({ id: `block-${16 * k}`, name: `Block HD ${16 * k}×`, group: 'Blocks & items', width: 16 * k, height: 16 * k, block: true, hint: 'High-resolution block face.' })),
  { id: 'item', name: 'Item', group: 'Blocks & items', width: 16, height: 16, hint: 'An inventory item (e.g. item/diamond_sword).' },
  { id: 'particle', name: 'Particle', group: 'Blocks & items', width: 8, height: 8, hint: 'Particle texture.' },
  { id: 'skin-classic', name: 'Player skin (classic)', group: 'Skins & mobs', width: 64, height: 64, model: 'skin-classic', hint: 'Steve-style 4-pixel arms, with the outer layer.' },
  { id: 'skin-slim', name: 'Player skin (slim)', group: 'Skins & mobs', width: 64, height: 64, model: 'skin-slim', hint: 'Alex-style 3-pixel arms, with the outer layer.' },
  { id: 'cape', name: 'Cape', group: 'Skins & mobs', width: 64, height: 32, model: 'cape', hint: 'Cape texture (entity/…).' },
  { id: 'creeper', name: 'Creeper', group: 'Skins & mobs', width: 64, height: 32, model: 'creeper', hint: 'entity/creeper/creeper' },
  ...([[1, 1], [2, 1], [1, 2], [2, 2], [4, 2], [4, 3], [4, 4]] as const).map(([w, h]) => ({
    id: `painting-${w}x${h}`, name: `Painting ${w}×${h}`, group: 'Paintings', width: w * 16, height: h * 16, hint: `${w} × ${h} blocks (painting/…)` })),
];

export const templateById = (id: string | undefined) => MC_TEMPLATES.find((t) => t.id === id);

/** Create a drawing from a Minecraft template: a "Texture" layer, plus a colour-coded UV guide below it for models. */
export function createFromTemplate(t: McTemplate, doc: Y.Doc, name: string): Drawing {
  const d = Drawing.create({ width: t.width, height: t.height, name, layerName: 'Texture' }, doc);
  const model = modelById(t.model);
  doc.transact(() => {
    d.meta.set('guide', t.id);
    if (!model) return;
    const id = uid();
    d.writeObj('layers', id, { name: 'UV guide', visible: true, locked: true, opacity: 0.6, isReference: true, order: -1 });
    const m = doc.getMap<number>(pxMapName(id, d.frames()[0].id));
    const g = guideRaster(model);
    for (let y = 0; y < g.height; y++) for (let x = 0; x < g.width; x++) {
      const c = g.data[y * g.width + x];
      if (c & 255) m.set(`${x},${y}`, c);
    }
  });
  return d;
}

/** The template a drawing was made from (meta "guide"), if any. */
export const drawingTemplate = (d: Drawing) => templateById(d.meta.get('guide') as string | undefined);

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
