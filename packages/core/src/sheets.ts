import { Raster } from './raster';
import { RGBA, alpha } from './color';
import { scaleNearest } from './canvasOps';
import { RenderedFrame } from './animation';

export type SheetLayout = 'row' | 'column' | 'grid';
export interface SheetOptions { layout: SheetLayout; columns?: number; padding?: number; scale?: number; name?: string }

/** Pack frames into one image plus Aseprite-style JSON (array format) describing each frame. */
export function buildSpritesheet(frames: RenderedFrame[], o: SheetOptions) {
  const scale = Math.max(1, Math.round(o.scale ?? 1));
  const pad = Math.max(0, Math.round(o.padding ?? 0));
  const fw = frames[0].raster.width * scale, fh = frames[0].raster.height * scale;
  const n = frames.length;
  const cols = o.layout === 'row' ? n : o.layout === 'column' ? 1 : Math.max(1, Math.min(n, Math.round(o.columns ?? Math.ceil(Math.sqrt(n)))));
  const rows = Math.ceil(n / cols);
  const sheet = new Raster(cols * fw + (cols - 1) * pad, rows * fh + (rows - 1) * pad);
  const name = o.name ?? 'sprite';
  const json = {
    frames: frames.map((f, i) => {
      const x = (i % cols) * (fw + pad), y = Math.floor(i / cols) * (fh + pad);
      const r = scale === 1 ? f.raster : scaleNearest(f.raster, fw, fh);
      sheet.drawOver(r, x, y);
      return {
        filename: `${name} ${i}.png`, frame: { x, y, w: fw, h: fh }, rotated: false, trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w: fw, h: fh }, sourceSize: { w: fw, h: fh }, duration: f.duration,
      };
    }),
    meta: { app: 'Pixel Painter', version: '1', image: `${name}.png`, format: 'RGBA8888', size: { w: sheet.width, h: sheet.height }, scale: String(scale), frameTags: [] },
  };
  return { raster: sheet, json };
}

/** Split an image into equal frames (for importing strips such as Minecraft animated textures). */
export function splitFrames(r: Raster, fw: number, fh: number): Raster[] {
  const out: Raster[] = [];
  for (let y = 0; y + fh <= r.height; y += fh) for (let x = 0; x + fw <= r.width; x += fw) {
    const f = new Raster(fw, fh);
    for (let yy = 0; yy < fh; yy++) f.data.set(r.data.subarray((y + yy) * r.width + x, (y + yy) * r.width + x + fw), yy * fw);
    out.push(f);
  }
  return out;
}

const svgColor = (c: RGBA) => '#' + (c >>> 8).toString(16).padStart(6, '0');

/**
 * Pixel-perfect SVG: one path per colour made of merged horizontal runs, with crispEdges so it stays
 * sharp at any size.
 */
export function toSvg(r: Raster, pixelSize = 1): string {
  const runs = new Map<RGBA, string[]>();
  for (let y = 0; y < r.height; y++) {
    let x = 0;
    while (x < r.width) {
      const c = r.data[y * r.width + x];
      let e = x + 1;
      while (e < r.width && r.data[y * r.width + e] === c) e++;
      if (alpha(c)) {
        let list = runs.get(c);
        if (!list) runs.set(c, (list = []));
        list.push(`M${x} ${y}h${e - x}v1h${x - e}z`);
      }
      x = e;
    }
  }
  const paths = [...runs].map(([c, d]) => {
    const a = alpha(c);
    return `<path fill="${svgColor(c)}"${a < 255 ? ` fill-opacity="${(a / 255).toFixed(3)}"` : ''} d="${d.join('')}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${r.width * pixelSize}" height="${r.height * pixelSize}" viewBox="0 0 ${r.width} ${r.height}" shape-rendering="crispEdges">\n${paths.join('\n')}\n</svg>\n`;
}
