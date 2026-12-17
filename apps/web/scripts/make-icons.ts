// Generates the PWA icons as pixel art (run: npx tsx scripts/make-icons.ts)
import { writeFileSync, mkdirSync } from 'node:fs';
import { Raster, rgba, encodePng, scaleNearest, fromHex } from '@pp/core';

const art = [
  '................',
  '..........##....',
  '.........#yy#...',
  '........#yyy#...',
  '.......#ooo#....',
  '......#ooo#.....',
  '.....#ooo#......',
  '....#ooo#.......',
  '...#www#........',
  '..#wwww#........',
  '..#www#..rr.bb..',
  '.#kk##...rr.bb..',
  '.#kk#..........',
  '..##.....gg.pp..',
  '.........gg.pp..',
  '................',
];
const pal: Record<string, number> = {
  '#': fromHex('#14151b')!, y: fromHex('#ffd34d')!, o: fromHex('#ff8a3d')!, w: fromHex('#f2e9dc')!,
  k: fromHex('#3b3f52')!, r: fromHex('#ff4d6d')!, b: fromHex('#3da5ff')!, g: fromHex('#46d98a')!, p: fromHex('#b26bff')!,
};
const BG = fromHex('#262a36')!;

function icon(size: number, padFrac: number) {
  const base = new Raster(16, 16);
  art.forEach((row, y) => [...row].forEach((ch, x) => { if (pal[ch]) base.set(x, y, pal[ch]); }));
  const out = new Raster(size, size).fill(BG);
  const inner = Math.floor((size * (1 - padFrac * 2)) / 16) * 16;
  const off = Math.floor((size - inner) / 2);
  out.drawOver(scaleNearest(base, inner, inner), off, off);
  return encodePng(out);
}

mkdirSync('public/icons', { recursive: true });
writeFileSync('public/icons/icon-192.png', icon(192, 0.06));
writeFileSync('public/icons/icon-512.png', icon(512, 0.06));
writeFileSync('public/icons/icon-maskable-512.png', icon(512, 0.16));
const svgRects: string[] = [];
art.forEach((row, y) => [...row].forEach((ch, x) => {
  if (!pal[ch]) return;
  const c = pal[ch];
  const hex = '#' + (c >>> 8).toString(16).padStart(6, '0');
  svgRects.push(`<rect x="${x}" y="${y}" width="1" height="1" fill="${hex}"/>`);
}));
writeFileSync('public/icons/icon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges"><rect width="16" height="16" rx="2" fill="#262a36"/>${svgRects.join('')}</svg>\n`);
console.log('icons written', rgba(0, 0, 0));
