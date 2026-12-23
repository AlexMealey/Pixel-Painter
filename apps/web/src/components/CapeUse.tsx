import { CAPE_PATH, ELYTRA_PATH, isElytraPath, splitPaths } from '@pp/mc';

/** Whether a drawing has the shape of a cape file (64 × 32, or a multiple). */
export const capeSized = (d: { width: number; height: number }) => d.width === d.height * 2 && d.width % 64 === 0;

/** Choose what a cape becomes in the resource pack without typing paths. */
export function CapeUse({ value, disabled, label, onChange }: { value: string; disabled?: boolean; label: string; onChange: (paths: string) => void }) {
  const paths = splitPaths(value);
  const cape = paths.includes(CAPE_PATH), elytra = paths.some(isElytraPath);
  const known = paths.every((p) => p === CAPE_PATH || isElytraPath(p));
  const now = !known ? 'other' : cape && elytra ? 'both' : cape ? 'cape' : elytra ? 'elytra' : '';
  return (
    <select value={now} disabled={disabled} aria-label={label} onChange={(e) => onChange({ cape: CAPE_PATH, elytra: ELYTRA_PATH, both: `${CAPE_PATH} ${ELYTRA_PATH}` }[e.target.value] ?? '')}>
      <option value="">Not a cape in the pack</option>
      {now === 'other' && <option value="other" disabled>Other path</option>}
      <option value="elytra">Elytra</option>
      <option value="cape">Cape (CapeChanger mod)</option>
      <option value="both">Cape and elytra</option>
    </select>
  );
}

/** What the player needs to know, for the paths in use. */
export function CapeNote({ paths }: { paths: string[] }) {
  const cape = paths.includes(CAPE_PATH), elytra = paths.some(isElytraPath);
  if (!cape && !elytra) return null;
  return (
    <p className="muted small">
      {cape && <>The normal game takes capes from the player’s account, not from resource packs. A cape in a pack shows only with the CapeChanger mod for Fabric, so check that it supports your Minecraft version. </>}
      {elytra && <>The elytra needs no mod. Players whose own cape has elytra wings keep those.</>}
    </p>
  );
}
