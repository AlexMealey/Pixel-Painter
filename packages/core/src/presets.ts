export interface SizePreset {
  id: string;
  name: string;
  width: number;
  height: number;
  group: string;
  /** Isometric tile width to switch on with this size. */
  iso?: number;
}

/** Canvas size presets shown in the New drawing dialog. Minecraft templates (UV guides) come in a later phase. */
export const SIZE_PRESETS: SizePreset[] = [
  ...[8, 16, 24, 32, 48, 64, 128, 256].map((n) => ({ id: `sq${n}`, name: `${n} × ${n}`, width: n, height: n, group: 'Square' })),
  { id: 'strip8x32', name: '8 × 32 strip', width: 8, height: 32, group: 'Strips' },
  { id: 'strip16x64', name: '16 × 64 strip', width: 16, height: 64, group: 'Strips' },
  { id: 'wide32x16', name: '32 × 16', width: 32, height: 16, group: 'Strips' },
  { id: 'iso32', name: 'Block 32 × 32', width: 32, height: 32, group: 'Isometric', iso: 32 },
  { id: 'iso64', name: 'Object 64 × 64', width: 64, height: 64, group: 'Isometric', iso: 32 },
  { id: 'iso128', name: 'Room 128 × 128', width: 128, height: 128, group: 'Isometric', iso: 32 },
  { id: 'iso256', name: 'Scene 256 × 256', width: 256, height: 256, group: 'Isometric', iso: 32 },
  { id: 'mc-block', name: 'Block face (16×)', width: 16, height: 16, group: 'Minecraft' },
  { id: 'mc-item', name: 'Item (16×)', width: 16, height: 16, group: 'Minecraft' },
  { id: 'mc-block-32', name: 'Block face HD 32×', width: 32, height: 32, group: 'Minecraft' },
  { id: 'mc-block-64', name: 'Block face HD 64×', width: 64, height: 64, group: 'Minecraft' },
  { id: 'mc-skin', name: 'Player skin', width: 64, height: 64, group: 'Minecraft' },
  { id: 'mc-painting-1x1', name: 'Painting 1×1', width: 16, height: 16, group: 'Minecraft' },
  { id: 'mc-painting-2x1', name: 'Painting 2×1', width: 32, height: 16, group: 'Minecraft' },
  { id: 'mc-painting-4x4', name: 'Painting 4×4', width: 64, height: 64, group: 'Minecraft' },
];

/** Quick sizes offered by the resize dialog: doubling plus common sizes. */
export function quickSizes(w: number, h: number): { label: string; width: number; height: number }[] {
  const out = [
    { label: '×2', width: w * 2, height: h * 2 },
    { label: '½', width: Math.max(1, Math.floor(w / 2)), height: Math.max(1, Math.floor(h / 2)) },
    { label: 'Width ×2', width: w * 2, height: h },
    { label: 'Height ×2', width: w, height: h * 2 },
  ];
  for (const n of [8, 16, 32, 64, 128]) out.push({ label: `${n}×${n}`, width: n, height: n });
  return out.filter((s) => s.width <= 512 && s.height <= 512);
}
