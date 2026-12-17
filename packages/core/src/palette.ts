import { RGBA, fromHex, toHex, unpack, rgba } from './color';

export interface Palette {
  id: string;
  name: string;
  colors: RGBA[];
  builtin?: boolean;
}

const hexes = (s: string) => s.trim().split(/\s+/).map((h) => fromHex(h)!);

export const BUILTIN_PALETTES: Palette[] = [
  {
    id: 'pico8', name: 'PICO-8', builtin: true,
    colors: hexes('000000 1D2B53 7E2553 008751 AB5236 5F574F C2C3C7 FFF1E8 FF004D FFA300 FFEC27 00E436 29ADFF 83769C FF77A8 FFCCAA'),
  },
  {
    id: 'db32', name: 'DawnBringer 32', builtin: true,
    colors: hexes(`000000 222034 45283c 663931 8f563b df7126 d9a066 eec39a fbf236 99e550 6abe30 37946e 4b692f 524b24 323c39 3f3f74
      306082 5b6ee1 639bff 5fcde4 cbdbfc ffffff 9badb7 847e87 696a6a 595652 76428a ac3232 d95763 d77bba 8f974a 8a6f30`),
  },
  {
    id: 'mc-dye', name: 'Minecraft dye colours', builtin: true,
    colors: hexes('F9FFFE F9801D C74EBD 3AB3DA FED83D 80C71F F38BAA 474F52 9D9D97 169C9C 8932B8 3C44AA 835432 5E7C16 B02E26 1D1D21'),
  },
  {
    id: 'gameboy', name: 'Game Boy', builtin: true,
    colors: hexes('0F380F 306230 8BAC0F 9BBC0F'),
  },
];

/** Parse a palette file: GIMP .gpl, JASC .pal, or a plain .hex list. */
export function parsePalette(text: string, name = 'Imported'): Palette {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const colors: RGBA[] = [];
  if (lines[0] === 'GIMP Palette') {
    for (const l of lines.slice(1)) {
      if (l.startsWith('Name:')) { name = l.slice(5).trim() || name; continue; }
      const m = l.match(/^(\d+)\s+(\d+)\s+(\d+)/);
      if (m) colors.push(rgba(+m[1], +m[2], +m[3]));
    }
  } else if (lines[0] === 'JASC-PAL') {
    for (const l of lines.slice(3)) {
      const m = l.match(/^(\d+)\s+(\d+)\s+(\d+)(?:\s+(\d+))?/);
      if (m) colors.push(rgba(+m[1], +m[2], +m[3], m[4] ? +m[4] : 255));
    }
  } else {
    for (const l of lines) {
      const c = l && fromHex(l);
      if (c) colors.push(c);
    }
  }
  return { id: 'p' + Date.now().toString(36), name, colors };
}

export function serializePalette(p: Palette, format: 'gpl' | 'pal' | 'hex'): string {
  if (format === 'hex') return p.colors.map((c) => toHex(c).slice(1)).join('\n') + '\n';
  if (format === 'pal')
    return ['JASC-PAL', '0100', String(p.colors.length), ...p.colors.map((c) => unpack(c).slice(0, 3).join(' '))].join('\r\n') + '\r\n';
  return ['GIMP Palette', `Name: ${p.name}`, 'Columns: 8', '#', ...p.colors.map((c) => {
    const [r, g, b] = unpack(c);
    return `${String(r).padStart(3)} ${String(g).padStart(3)} ${String(b).padStart(3)}\t${toHex(c)}`;
  })].join('\n') + '\n';
}

/** Move `c` to the front of a recent-colours list, keeping at most `max` entries. */
export function pushRecent(list: RGBA[], c: RGBA, max: number): RGBA[] {
  return [c, ...list.filter((x) => x !== c)].slice(0, Math.max(1, max));
}
