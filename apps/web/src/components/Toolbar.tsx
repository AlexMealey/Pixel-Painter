import { useEditor, TOOL_INFO, Tool } from '../editor/state';
import { MODEL_TOOLS } from '../editor/engine';
import { useSettings } from '../store/settings';
import { Action } from '../editor/keymap';
import { Icon } from './Icon';

const GROUPS: Tool[][] = [
  ['hand', 'pencil', 'eraser', 'bucket', 'picker'],
  ['line', 'rect', 'ellipse', 'gradient', 'isobox'],
  ['shade', 'dither', 'replace'],
  ['select', 'lasso', 'wand', 'move'],
];

export function Toolbar({ onBeforeToolChange, collab = false, iso = false, modelOnly = false }: {
  onBeforeToolChange: () => void; collab?: boolean; iso?: boolean; /** Only the 3D view is open. */ modelOnly?: boolean;
}) {
  const tool = useEditor((s) => s.tool);
  const set = useEditor((s) => s.set);
  const bindings = useSettings((s) => s.bindings);
  return (
    <nav className="toolbar" aria-label="Tools">
      {(collab ? [...GROUPS, ['comment'] as Tool[]] : GROUPS).map((g, i) => (
        <div key={i} className="tool-group">
          {g.filter((t) => t !== 'isobox' || iso).map((t) => {
            const info = TOOL_INFO[t];
            const mapOnly = modelOnly && t !== 'hand' && !MODEL_TOOLS.includes(t);
            const keys = bindings[info.action as Action]?.join(', ');
            return (
              <button
                key={t}
                className={'tool' + (tool === t ? ' active' : '') + (mapOnly ? ' map-only' : '')}
                title={`${info.label}${keys ? ` (${keys})` : ''}${mapOnly ? ': works on the 2D map' : ''}`}
                aria-pressed={tool === t}
                onClick={() => { if (t !== 'move' && t !== 'hand') onBeforeToolChange(); set({ tool: t }); }}
              >
                <Icon name={info.icon} size={20} />
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/** Per-tool options shown in the bar above the canvas. */
export function ToolOptions({ onTransform, onDeselect, isoTile, modelOnly = false }: { isoTile?: number; modelOnly?: boolean; onTransform: (k: 'flipH' | 'flipV' | 'rotate') => void; onDeselect: () => void }) {
  const s = useEditor();
  const t = s.tool;
  const brush = ['pencil', 'eraser', 'shade', 'dither', 'line'].includes(t);
  const tol = ['bucket', 'wand', 'replace'].includes(t);
  return (
    <div className="tool-options">
      <strong>{TOOL_INFO[t].label}</strong>
      {brush && (
        <>
          <label className="slider compact">
            <span>Size</span>
            <input type="range" min={1} max={16} value={s.brushSize} onChange={(e) => s.set({ brushSize: +e.target.value })} />
            <span className="num">{s.brushSize}</span>
          </label>
          <select value={s.brushShape} onChange={(e) => s.set({ brushShape: e.target.value as 'square' })} aria-label="Brush shape">
            <option value="square">■ Square</option>
            <option value="circle">● Round</option>
          </select>
        </>
      )}
      {(t === 'pencil' || t === 'eraser') && (
        <label className="check" title="Removes L-shaped corners so diagonals stay 1px wide (1px brush)">
          <input type="checkbox" checked={s.pixelPerfect} onChange={(e) => s.set({ pixelPerfect: e.target.checked })} /> Pixel-perfect
        </label>
      )}
      {t === 'isobox' && (
        <label className="slider compact" title="0 draws a flat tile">
          <span>Height</span>
          <input type="range" min={0} max={128} value={s.isoHeight ?? (isoTile ?? 32) / 2} onChange={(e) => s.set({ isoHeight: +e.target.value })} />
          <span className="num">{s.isoHeight ?? (isoTile ?? 32) / 2}</span>
        </label>
      )}
      {t === 'isobox' && s.isoHeight !== null && <button onClick={() => s.set({ isoHeight: null })} title="Half the tile size">Auto height</button>}
      {(t === 'rect' || t === 'ellipse' || t === 'isobox') && (
        <label className="check"><input type="checkbox" checked={s.filled} onChange={(e) => s.set({ filled: e.target.checked })} /> Filled (F)</label>
      )}
      {tol && (
        <label className="slider compact">
          <span>Tolerance</span>
          <input type="range" min={0} max={128} value={s.tolerance} onChange={(e) => s.set({ tolerance: +e.target.value })} />
          <span className="num">{s.tolerance}</span>
        </label>
      )}
      {(t === 'bucket' || t === 'wand') && (
        <label className="check" title="Shift-click does the opposite">
          <input type="checkbox" checked={s.contiguous} onChange={(e) => s.set({ contiguous: e.target.checked })} /> Contiguous
        </label>
      )}
      {t === 'shade' && (
        <>
          <label className="slider compact">
            <span>Amount</span>
            <input type="range" min={1} max={30} value={Math.round(s.shadeAmount * 100)} onChange={(e) => s.set({ shadeAmount: +e.target.value / 100 })} />
          </label>
          <label className="slider compact" title="Hue shift: warmer highlights, cooler shadows">
            <span>Hue shift</span>
            <input type="range" min={0} max={20} value={s.shadeHueShift} onChange={(e) => s.set({ shadeHueShift: +e.target.value })} />
          </label>
          <span className="muted">Left: lighten · Right: darken</span>
        </>
      )}
      {t === 'dither' && (
        <label className="slider compact">
          <span>Density</span>
          <input type="range" min={1} max={16} value={s.ditherLevel} onChange={(e) => s.set({ ditherLevel: +e.target.value })} />
          <span className="num">{s.ditherLevel}/16</span>
        </label>
      )}
      {t === 'gradient' && (
        <>
          <label className="slider compact">
            <span>Steps</span>
            <input type="range" min={2} max={16} value={s.gradientSteps} onChange={(e) => s.set({ gradientSteps: +e.target.value })} />
            <span className="num">{s.gradientSteps}</span>
          </label>
          <label className="check"><input type="checkbox" checked={s.gradientDither} onChange={(e) => s.set({ gradientDither: e.target.checked })} /> Dither</label>
          <span className="muted">Primary → secondary</span>
        </>
      )}
      {['select', 'lasso', 'wand', 'move'].includes(t) && (
        <>
          <span className="muted">Shift: add · Ctrl: subtract</span>
          <button onClick={() => onTransform('flipH')} title="Flip horizontal (Shift+H)" aria-label="Flip horizontal"><Icon name="flipH" /></button>
          <button onClick={() => onTransform('flipV')} title="Flip vertical (Shift+V)" aria-label="Flip vertical"><Icon name="flipV" /></button>
          <button onClick={() => onTransform('rotate')} title="Rotate 90° (Shift+R)" aria-label="Rotate 90°"><Icon name="rotate" /></button>
          {(s.selection || s.floating) && <button onClick={onDeselect}>{s.floating ? 'Commit' : 'Deselect'}</button>}
        </>
      )}
      <span className="spacer" />
      {!modelOnly && <>
      <label className="check" title="Mirror across the vertical centre line (Alt+H)">
        <input type="checkbox" checked={s.symH} onChange={(e) => s.set({ symH: e.target.checked })} /> Mirror ↔
      </label>
      <label className="check" title="Mirror across the horizontal centre line (Alt+V)">
        <input type="checkbox" checked={s.symV} onChange={(e) => s.set({ symV: e.target.checked })} /> Mirror ↕
      </label>
      <label className="check" title="Strokes wrap around the edges, for seamless tiles">
        <input type="checkbox" checked={s.tileDraw} onChange={(e) => s.set({ tileDraw: e.target.checked })} /> Wrap
      </label>
      </>}
    </div>
  );
}
