/**
 * Colours are packed as unsigned 32-bit RGBA: 0xRRGGBBAA.
 * 0 (fully transparent black) is the "empty" pixel.
 */
export type RGBA = number;

export const TRANSPARENT: RGBA = 0;

export function rgba(r: number, g: number, b: number, a = 255): RGBA {
  return (((r & 255) << 24) | ((g & 255) << 16) | ((b & 255) << 8) | (a & 255)) >>> 0;
}

export function unpack(c: RGBA): [number, number, number, number] {
  return [(c >>> 24) & 255, (c >>> 16) & 255, (c >>> 8) & 255, c & 255];
}

export const alpha = (c: RGBA) => c & 255;

export function toHex(c: RGBA, withAlpha = false): string {
  const [r, g, b, a] = unpack(c);
  const h = (n: number) => n.toString(16).padStart(2, '0');
  return '#' + h(r) + h(g) + h(b) + (withAlpha || a !== 255 ? h(a) : '');
}

export function fromHex(hex: string): RGBA | null {
  let s = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3,4}$/i.test(s)) s = [...s].map((ch) => ch + ch).join('');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(s)) return null;
  const n = parseInt(s.slice(0, 6), 16);
  const a = s.length === 8 ? parseInt(s.slice(6), 16) : 255;
  return rgba((n >> 16) & 255, (n >> 8) & 255, n & 255, a);
}

/** h in [0,360), s,v in [0,1] */
export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  return [h, max === 0 ? 0 : d / max, max];
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const [h, s, v] = rgbToHsv(r, g, b);
  const l = v * (1 - s / 2);
  const sl = l === 0 || l === 1 ? 0 : (v - l) / Math.min(l, 1 - l);
  return [h, sl, l];
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const v = l + s * Math.min(l, 1 - l);
  const sv = v === 0 ? 0 : 2 * (1 - l / v);
  return hsvToRgb(h, sv, v);
}

/** Source-over compositing of `top` onto `bottom`, with an extra opacity factor for top. */
export function blendOver(bottom: RGBA, top: RGBA, opacity = 1): RGBA {
  const ta = ((top & 255) / 255) * opacity;
  if (ta <= 0) return bottom;
  const ba = (bottom & 255) / 255;
  if (ta >= 1 || ba === 0) return ta >= 1 ? top : (top & 0xffffff00) | Math.round(ta * 255);
  const oa = ta + ba * (1 - ta);
  const [tr, tg, tb] = unpack(top);
  const [br, bg, bb] = unpack(bottom);
  const mix = (t: number, b: number) => Math.round((t * ta + b * ba * (1 - ta)) / oa);
  return rgba(mix(tr, br), mix(tg, bg), mix(tb, bb), Math.round(oa * 255));
}

/** Weighted (redmean) colour distance squared; cheap and perceptually decent. */
export function colorDistance(a: RGBA, b: RGBA): number {
  const [ar, ag, ab, aa] = unpack(a);
  const [br, bg, bb, ba] = unpack(b);
  const rm = (ar + br) / 2;
  const dr = ar - br, dg = ag - bg, db = ab - bb, da = aa - ba;
  return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db + 3 * da * da;
}

export function nearestColor(c: RGBA, palette: readonly RGBA[]): RGBA {
  let best = palette[0] ?? c, bd = Infinity;
  for (const p of palette) {
    const d = colorDistance(c, p);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}

/** Tolerance in 0..255: max channel difference allowed. */
export function colorsMatch(a: RGBA, b: RGBA, tolerance: number): boolean {
  if (tolerance <= 0) return a === b;
  const pa = unpack(a), pb = unpack(b);
  for (let i = 0; i < 4; i++) if (Math.abs(pa[i] - pb[i]) > tolerance) return false;
  return true;
}

/** Lighten (amount > 0) or darken (amount < 0) in HSL lightness, with a slight hue shift like hand shading. */
export function shade(c: RGBA, amount: number, hueShift = 0): RGBA {
  const [r, g, b, a] = unpack(c);
  if (a === 0) return c;
  const [h, s, l] = rgbToHsl(r, g, b);
  const nl = Math.min(1, Math.max(0, l + amount));
  const nh = h + (amount > 0 ? -hueShift : hueShift);
  const [nr, ng, nb] = hslToRgb(nh, s, nl);
  return rgba(nr, ng, nb, a);
}

/** Linear interpolation between two colours (t in 0..1). */
export function lerpColor(a: RGBA, b: RGBA, t: number): RGBA {
  const pa = unpack(a), pb = unpack(b);
  const m = (i: number) => Math.round(pa[i] + (pb[i] - pa[i]) * t);
  return rgba(m(0), m(1), m(2), m(3));
}
