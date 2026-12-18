import { useEffect, useRef, useState } from 'react';
import { RGBA, rgba, unpack, hsvToRgb, rgbToHsv, toHex, fromHex, BUILTIN_PALETTES, parsePalette, serializePalette, uid } from '@pp/core';
import { useEditor, toast } from '../editor/state';
import { useLibrary, savePalette, deletePalette, PaletteRec } from '../store/library';
import { useSettings } from '../store/settings';
import { openFile, download, PALETTE_TYPES } from '../io/files';
import { Icon } from './Icon';

const SIZE = 180;
const RING = 16;

/** Hue ring with a saturation/value square inside. Edits the primary colour. */
function ColorWheel({ color, onChange }: { color: RGBA; onChange: (c: RGBA) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [r, g, b, a] = unpack(color);
  const [hsv, setHsv] = useState(() => rgbToHsv(r, g, b));
  // keep hue when the colour becomes grey (hue undefined)
  useEffect(() => {
    const cur = hsvToRgb(...hsv);
    if (cur[0] === r && cur[1] === g && cur[2] === b) return;
    const next = rgbToHsv(r, g, b);
    setHsv(([h]) => [next[1] === 0 || next[2] === 0 ? h : next[0], next[1], next[2]]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [color]);

  const inner = SIZE / 2 - RING - 6;
  const sq = Math.floor(inner * Math.SQRT2);
  const sqX = (SIZE - sq) / 2;

  useEffect(() => {
    const c = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = SIZE * dpr; c.height = SIZE * dpr;
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, SIZE, SIZE);
    const cx = SIZE / 2;
    for (let i = 0; i < 360; i++) {
      ctx.beginPath();
      ctx.arc(cx, cx, SIZE / 2 - RING / 2, ((i - 90.6) * Math.PI) / 180, ((i - 89.4) * Math.PI) / 180);
      ctx.strokeStyle = `hsl(${i},100%,50%)`;
      ctx.lineWidth = RING;
      ctx.stroke();
    }
    const [h, s, v] = hsv;
    const gx = ctx.createLinearGradient(sqX, 0, sqX + sq, 0);
    gx.addColorStop(0, '#fff');
    gx.addColorStop(1, `hsl(${h},100%,50%)`);
    ctx.fillStyle = gx; ctx.fillRect(sqX, sqX, sq, sq);
    const gy = ctx.createLinearGradient(0, sqX, 0, sqX + sq);
    gy.addColorStop(0, 'rgba(0,0,0,0)'); gy.addColorStop(1, '#000');
    ctx.fillStyle = gy; ctx.fillRect(sqX, sqX, sq, sq);
    // markers
    const ang = ((h - 90) * Math.PI) / 180;
    const rr = SIZE / 2 - RING / 2;
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fff';
    ctx.beginPath(); ctx.arc(cx + Math.cos(ang) * rr, cx + Math.sin(ang) * rr, RING / 2 - 1, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = v > 0.5 && s < 0.5 ? '#000' : '#fff';
    ctx.beginPath(); ctx.arc(sqX + s * sq, sqX + (1 - v) * sq, 5, 0, Math.PI * 2); ctx.stroke();
  }, [hsv, sq, sqX]);

  const drag = useRef<'ring' | 'sq' | null>(null);
  const handle = (e: React.PointerEvent, start = false) => {
    const rect = ref.current!.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const cx = SIZE / 2;
    if (start) {
      const d = Math.hypot(x - cx, y - cx);
      drag.current = d > SIZE / 2 - RING - 3 ? 'ring' : 'sq';
    }
    let [h, s, v] = hsv;
    if (drag.current === 'ring') h = ((Math.atan2(y - cx, x - cx) * 180) / Math.PI + 90 + 360) % 360;
    else if (drag.current === 'sq') {
      s = Math.min(1, Math.max(0, (x - sqX) / sq));
      v = Math.min(1, Math.max(0, 1 - (y - sqX) / sq));
    } else return;
    setHsv([h, s, v]);
    const [nr, ng, nb] = hsvToRgb(h, s, v);
    onChange(rgba(nr, ng, nb, a));
  };

  return (
    <canvas
      ref={ref}
      className="wheel"
      style={{ width: SIZE, height: SIZE }}
      onPointerDown={(e) => { (e.target as Element).setPointerCapture(e.pointerId); handle(e, true); }}
      onPointerMove={(e) => drag.current && handle(e)}
      onPointerUp={() => (drag.current = null)}
    />
  );
}

function Swatch({ c, title, onClick, onContext, active, small }: {
  c: RGBA; title?: string; onClick?: (e: React.MouseEvent) => void; onContext?: () => void; active?: boolean; small?: boolean;
}) {
  const [r, g, b, a] = unpack(c);
  return (
    <button
      className={'swatch' + (active ? ' active' : '') + (small ? ' small' : '')}
      title={title ?? toHex(c)}
      onClick={onClick}
      onContextMenu={(e) => { e.preventDefault(); onContext?.(); }}
    >
      <span style={{ background: `rgba(${r},${g},${b},${a / 255})` }} />
    </button>
  );
}

export function ColorPanel() {
  const primary = useEditor((s) => s.primary);
  const secondary = useEditor((s) => s.secondary);
  const recent = useEditor((s) => s.recent);
  const set = useEditor((s) => s.set);
  const swap = useEditor((s) => s.swap);
  const [hex, setHex] = useState(toHex(primary));
  useEffect(() => setHex(toHex(primary)), [primary]);
  const recentMax = useSettings((s) => s.recentMax);
  const alpha = primary & 255;

  return (
    <div className="panel color-panel">
      <div className="panel-title">Colour</div>
      <ColorWheel color={primary} onChange={(c) => set({ primary: c })} />
      <div className="row">
        <div className="pair">
          <Swatch c={secondary} title="Secondary (right-click paints with it)" onClick={swap} />
          <Swatch c={primary} title="Primary" active />
          <button className="icon-btn" title="Swap (X)" aria-label="Swap colours" onClick={swap}><Icon name="swap" size={16} /></button>
        </div>
        <input
          className="hex"
          value={hex}
          onChange={(e) => {
            setHex(e.target.value);
            const c = fromHex(e.target.value);
            if (c) set({ primary: c });
          }}
          spellCheck={false}
          aria-label="Hex colour"
        />
      </div>
      <label className="slider">
        <span>Alpha</span>
        <input type="range" min={0} max={255} value={alpha} onChange={(e) => set({ primary: ((primary & 0xffffff00) | +e.target.value) >>> 0 })} />
        <span className="num">{alpha}</span>
      </label>
      <div className="panel-sub">Recent ({recent.length}/{recentMax})</div>
      <div className="swatches">
        {recent.slice(0, recentMax).map((c) => (
          <Swatch key={c} c={c} small onClick={() => set({ primary: c })} onContext={() => set({ secondary: c })} />
        ))}
        {!recent.length && <span className="muted">Colours you paint with show up here</span>}
      </div>
    </div>
  );
}

/** One row of colours for full screen: current, recent and the active palette. */
export function ColorStrip() {
  const { primary, secondary, recent, activePaletteId, set, swap } = useEditor();
  const palettes = useLibrary((s) => s.palettes);
  const palette = [...BUILTIN_PALETTES, ...palettes].find((p) => p.id === activePaletteId) ?? BUILTIN_PALETTES[1];
  const [r, g, b, a] = unpack(primary);
  const list = (colors: RGBA[]) => colors.map((c, i) => (
    <Swatch key={i + ':' + c} c={c} small active={c === primary} onClick={() => set({ primary: c })} onContext={() => set({ secondary: c })} />
  ));
  return (
    <div className="color-strip" data-testid="color-strip">
      <Swatch c={secondary} title="Secondary (right-click paints with it)" onClick={swap} />
      <Swatch c={primary} title="Primary" active />
      <input type="color" aria-label="Pick a colour" value={'#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}
        onChange={(e) => { const c = fromHex(e.target.value); if (c) set({ primary: ((c & 0xffffff00) | a) >>> 0 }); }} />
      {recent.length > 0 && <div className="swatches" aria-label="Recent colours">{list(recent.slice(0, 8))}</div>}
      <div className="swatches" aria-label="Palette">{list(palette.colors)}</div>
    </div>
  );
}

export function PalettePanel() {
  const palettes = useLibrary((s) => s.palettes);
  const activeId = useEditor((s) => s.activePaletteId);
  const primary = useEditor((s) => s.primary);
  const set = useEditor((s) => s.set);
  const all = [...BUILTIN_PALETTES, ...palettes];
  const active = all.find((p) => p.id === activeId) ?? BUILTIN_PALETTES[1];
  const editable = !active.builtin;

  const update = (colors: RGBA[]) => savePalette({ ...(active as PaletteRec), colors });

  const newPalette = async (fromActive: boolean) => {
    const name = prompt('Palette name', fromActive ? active.name + ' copy' : 'My palette');
    if (!name) return;
    const p: PaletteRec = { id: uid(), name, colors: fromActive ? [...active.colors] : [], projectId: null };
    await savePalette(p);
    set({ activePaletteId: p.id });
  };

  const importPal = async () => {
    const f = await openFile(PALETTE_TYPES);
    if (!f) return;
    const p = parsePalette(await f.file.text(), f.name.replace(/\.[^.]+$/, ''));
    if (!p.colors.length) return toast('No colours found in that file', 'error');
    await savePalette({ ...p, projectId: null });
    set({ activePaletteId: p.id });
    toast(`Imported ${p.colors.length} colours`);
  };

  const exportPal = (fmt: 'gpl' | 'pal' | 'hex') =>
    download(new Blob([serializePalette(active, fmt)], { type: 'text/plain' }), `${active.name}.${fmt}`);

  return (
    <div className="panel palette-panel">
      <div className="panel-title">
        Palette
        <select value={active.id} onChange={(e) => set({ activePaletteId: e.target.value })}>
          <optgroup label="Built-in">{BUILTIN_PALETTES.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
          {palettes.length > 0 && <optgroup label="Yours">{palettes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
        </select>
      </div>
      <div className="swatches">
        {active.colors.map((c, i) => (
          <Swatch
            key={i + ':' + c}
            c={c}
            small
            active={c === primary}
            title={toHex(c) + (editable ? ' — right-click: secondary, Alt+click: remove' : ' — right-click: secondary')}
            onClick={(e) => (editable && e.altKey ? update(active.colors.filter((_, j) => j !== i)) : set({ primary: c }))}
            onContext={() => set({ secondary: c })}
          />
        ))}
        {editable && <button className="swatch add" title="Add the primary colour" onClick={() => !active.colors.includes(primary) && update([...active.colors, primary])}>+</button>}
      </div>
      <div className="row wrap">
        <button onClick={() => newPalette(false)}>New</button>
        <button onClick={() => newPalette(true)}>Duplicate</button>
        <button onClick={importPal}>Import…</button>
        <select value="" onChange={(e) => e.target.value && exportPal(e.target.value as 'gpl')}>
          <option value="">Export…</option>
          <option value="gpl">GIMP .gpl</option>
          <option value="pal">JASC .pal</option>
          <option value="hex">.hex list</option>
        </select>
        {editable && <button className="danger" onClick={() => confirm(`Delete palette "${active.name}"?`) && deletePalette(active.id).then(() => set({ activePaletteId: 'db32' }))}>Delete</button>}
      </div>
    </div>
  );
}
