import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { Raster, encodePng, decodePng, scaleNearest, splitFrames } from '@pp/core';
import { packMcmeta } from './versions';
import { CAPE_PATH, isElytraPath, pathForFormat, pathFromFile, textureFile, validPath } from './textures';

export interface PackTexture { path: string; frames: Raster[]; durations: number[] }
export interface PackOptions { description: string; format: [number, number]; icon?: Raster | null; textures: PackTexture[] }

const TICK_MS = 50;
const ticks = (ms: number) => Math.max(1, Math.round(ms / TICK_MS));
const pow2 = (n: number) => n > 0 && (n & (n - 1)) === 0;

/** Animation metadata (.png.mcmeta) for frames stacked top to bottom. */
export function animationMcmeta(durations: number[], w: number, h: number) {
  const t = durations.map(ticks);
  const anim: Record<string, unknown> = {};
  if (t.every((x) => x === t[0])) anim.frametime = t[0];
  else anim.frames = t.map((time, index) => ({ index, time }));
  if (w !== h) { anim.width = w; anim.height = h; }
  return { animation: anim };
}

/** Build a resource pack zip. Returns the zip and any problems worth showing. */
export function buildResourcePack(o: PackOptions) {
  const files: Record<string, Uint8Array> = {};
  const warnings: string[] = [];
  files['pack.mcmeta'] = strToU8(JSON.stringify(packMcmeta(o.format, o.description), null, 2));
  if (o.icon) {
    const k = Math.max(1, Math.ceil(64 / Math.max(o.icon.width, o.icon.height)));
    files['pack.png'] = encodePng(k === 1 ? o.icon : scaleNearest(o.icon, o.icon.width * k, o.icon.height * k));
  }
  const used = new Map<string, number>();
  o.textures.forEach((t, i) => {
    if (!validPath(t.path)) { warnings.push(`“${t.path}” isn’t a valid texture path (lowercase letters, digits, _ - . and /).`); return; }
    const path = pathForFormat(t.path, o.format[0]);
    const file = textureFile(path);
    if (used.has(file)) { warnings.push(`Two drawings use ${path}; only the first is included.`); return; }
    used.set(file, i);
    const { width: w, height: h } = t.frames[0];
    const worn = path === CAPE_PATH || isElytraPath(path);
    if (worn && w !== h * 2) warnings.push(`${path} is ${w} × ${h}; capes and elytra are twice as wide as they are high, like 64 × 32.`);
    if (worn && t.frames.length > 1) warnings.push(`${path} can’t be animated; only its first frame is included.`);
    if (t.frames.length === 1 || worn) files[file] = encodePng(t.frames[0]);
    else {
      const strip = new Raster(w, h * t.frames.length);
      t.frames.forEach((f, k) => strip.drawOver(f, 0, k * h));
      files[file] = encodePng(strip);
      files[file + '.mcmeta'] = strToU8(JSON.stringify(animationMcmeta(t.durations, w, h), null, 2));
    }
    if (t.path.startsWith('block/') || t.path.startsWith('item/')) {
      if (w !== h && t.frames.length === 1) warnings.push(`${t.path} is ${w} × ${h}; block and item textures are normally square.`);
      else if (!pow2(w)) warnings.push(`${t.path} is ${w} pixels wide; sizes like 16, 32 or 64 avoid blurry mipmaps.`);
    }
  });
  return { zip: zipSync(files, { level: 9 }), files: Object.keys(files).sort(), warnings };
}

export interface FoundTexture { path: string; png: Uint8Array; mcmeta: unknown }

/** Textures inside a resource pack zip or the game's client .jar. */
export function listPackTextures(bytes: Uint8Array): FoundTexture[] {
  const want = (name: string) => name === textureFile(CAPE_PATH) || /^assets\/[a-z0-9_.-]+\/textures\/.+\.png(\.mcmeta)?$/.test(name);
  const files = unzipSync(bytes, { filter: (f) => want(f.name) });
  const out: FoundTexture[] = [];
  for (const [name, data] of Object.entries(files)) {
    const path = pathFromFile(name);
    if (!path || !data.length) continue;
    let mcmeta: unknown = null;
    const meta = files[name + '.mcmeta'];
    if (meta) try { mcmeta = JSON.parse(strFromU8(meta)); } catch { /* ignore broken metadata */ }
    out.push({ path, png: data, mcmeta });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Decode a texture; animated ones (with .mcmeta) are split into frames with their timing. */
export function textureFrames(t: FoundTexture): PackTexture {
  const img = decodePng(t.png);
  const anim = (t.mcmeta as { animation?: { frametime?: number; frames?: (number | { index: number; time?: number })[]; width?: number; height?: number } } | null)?.animation;
  if (!anim) return { path: t.path, frames: [img], durations: [100] };
  const fw = anim.width ?? (anim.height ? img.width : Math.min(img.width, img.height));
  const fh = anim.height ?? (anim.width ? img.height : Math.min(img.width, img.height));
  const cells = splitFrames(img, fw, fh);
  if (!cells.length) return { path: t.path, frames: [img], durations: [100] };
  const base = (anim.frametime ?? 1) * TICK_MS;
  const seq = anim.frames?.length ? anim.frames : cells.map((_, i) => i);
  const frames: Raster[] = [], durations: number[] = [];
  for (const s of seq) {
    const index = typeof s === 'number' ? s : s.index;
    if (!cells[index]) continue;
    frames.push(cells[index]);
    durations.push(typeof s === 'number' || s.time === undefined ? base : s.time * TICK_MS);
  }
  return frames.length ? { path: t.path, frames, durations } : { path: t.path, frames: [img], durations: [100] };
}
