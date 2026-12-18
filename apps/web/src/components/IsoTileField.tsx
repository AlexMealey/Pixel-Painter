import { useEffect, useState } from 'react';
import { ISO_TILES, ISO_TILE_MAX, ISO_TILE_MIN, clampTile } from '@pp/core';

/** Isometric tile size: common sizes as buttons, or any multiple of 4 typed in (rounded on leaving the field). */
export function IsoTileField({ value, onChange }: { value: number; onChange: (tile: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => { const t = clampTile(+text); setText(String(t)); if (t !== value) onChange(t); };
  return (
    <>
      <label className="field">Tile size (px across; half as high)
        <input type="number" min={ISO_TILE_MIN} max={ISO_TILE_MAX} step={4} value={text} onChange={(e) => setText(e.target.value)}
          onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
      </label>
      <div className="quick">
        {ISO_TILES.map((t) => (
          <button key={t} type="button" className={t === value ? 'active' : ''} onClick={() => onChange(t)}>{t} × {t / 2}</button>
        ))}
      </div>
    </>
  );
}
