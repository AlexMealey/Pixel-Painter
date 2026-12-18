/**
 * Resource pack formats by Java Edition version (newest first). From the Minecraft Wiki's pack format
 * list. The 26.x entries come from the wiki's newest table and are less certain: the pack dialog lets
 * people type a different number if the game says the pack is for another version.
 */
export interface McVersion { id: string; label: string; format: [number, number] }

export const MC_VERSIONS: McVersion[] = [
  { id: '26.3', label: '26.3', format: [97, 1] },
  { id: '26.2', label: '26.2', format: [88, 0] },
  { id: '26.1', label: '26.1 – 26.1.2', format: [84, 0] },
  { id: '1.21.11', label: '1.21.11', format: [75, 0] },
  { id: '1.21.9', label: '1.21.9 – 1.21.10', format: [69, 0] },
  { id: '1.21.7', label: '1.21.7 – 1.21.8', format: [64, 0] },
  { id: '1.21.6', label: '1.21.6', format: [63, 0] },
  { id: '1.21.5', label: '1.21.5', format: [55, 0] },
  { id: '1.21.4', label: '1.21.4', format: [46, 0] },
  { id: '1.21.2', label: '1.21.2 – 1.21.3', format: [42, 0] },
  { id: '1.21', label: '1.21 – 1.21.1', format: [34, 0] },
  { id: '1.20.5', label: '1.20.5 – 1.20.6', format: [32, 0] },
  { id: '1.20.3', label: '1.20.3 – 1.20.4', format: [22, 0] },
  { id: '1.20.2', label: '1.20.2', format: [18, 0] },
  { id: '1.20', label: '1.20 – 1.20.1', format: [15, 0] },
  { id: '1.19.4', label: '1.19.4', format: [13, 0] },
  { id: '1.19.3', label: '1.19.3', format: [12, 0] },
  { id: '1.19', label: '1.19 – 1.19.2', format: [9, 0] },
  { id: '1.18', label: '1.18 – 1.18.2', format: [8, 0] },
  { id: '1.17', label: '1.17 – 1.17.1', format: [7, 0] },
  { id: '1.16.2', label: '1.16.2 – 1.16.5', format: [6, 0] },
  { id: '1.15', label: '1.15 – 1.16.1', format: [5, 0] },
  { id: '1.13', label: '1.13 – 1.14.4', format: [4, 0] },
];

export const DEFAULT_VERSION = MC_VERSIONS.find((v) => v.id === '1.21.11')!;

/** Formats from 65 on use min_format/max_format; older ones need pack_format. */
const NEW_STYLE_FROM = 65;

export function packMcmeta(format: [number, number], description: string) {
  const [major, minor] = format;
  const pack: Record<string, unknown> = { description };
  if (major >= NEW_STYLE_FROM) {
    pack.min_format = minor ? [major, minor] : major;
    pack.max_format = major;
  } else {
    pack.pack_format = major;
  }
  return { pack };
}

export const formatLabel = ([major, minor]: [number, number]) => (major >= NEW_STYLE_FROM ? `${major}.${minor}` : String(major));

export function parseFormat(s: string): [number, number] | null {
  const m = s.trim().match(/^(\d{1,4})(?:\.(\d{1,4}))?$/);
  return m ? [+m[1], +(m[2] ?? 0)] : null;
}
