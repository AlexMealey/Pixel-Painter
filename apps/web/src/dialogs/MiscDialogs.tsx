import { useState } from 'react';
import { SIZE_PRESETS, MAX_CANVAS } from '@pp/core';
import { Modal } from './Modal';
import { useSettings, PressureMode, BarrelAction } from '../store/settings';
import { ACTIONS, Action, GESTURES, comboFromEvent } from '../editor/keymap';

export function NewDrawingDialog({ onCreate, onClose }: { onCreate: (name: string, w: number, h: number) => void; onClose: () => void }) {
  const [name, setName] = useState('Untitled');
  const [w, setW] = useState(8);
  const [h, setH] = useState(8);
  const groups = [...new Set(SIZE_PRESETS.map((p) => p.group))];
  const clamp = (n: number) => Math.max(1, Math.min(MAX_CANVAS, Math.round(n) || 1));
  return (
    <Modal title="New drawing" onClose={onClose}
      footer={<><button onClick={onClose}>Cancel</button><button className="primary" onClick={() => onCreate(name.trim() || 'Untitled', w, h)}>Create</button></>}>
      <label className="field">Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onCreate(name.trim() || 'Untitled', w, h)} /></label>
      <div className="row">
        <label className="field">Width<input type="number" min={1} max={MAX_CANVAS} value={w} onChange={(e) => setW(clamp(+e.target.value))} /></label>
        <label className="field">Height<input type="number" min={1} max={MAX_CANVAS} value={h} onChange={(e) => setH(clamp(+e.target.value))} /></label>
      </div>
      <p className="muted small">Start small (8 × 8) and grow later: the canvas can be extended in any direction at any time.</p>
      {groups.map((g) => (
        <div key={g} className="preset-group">
          <div className="panel-sub">{g}</div>
          <div className="quick">
            {SIZE_PRESETS.filter((p) => p.group === g).map((p) => (
              <button key={p.id} className={w === p.width && h === p.height ? 'active' : ''}
                onClick={() => { setW(p.width); setH(p.height); if (g !== 'Square' && g !== 'Strips' && name === 'Untitled') setName(p.name); }}>
                {p.name}
              </button>
            ))}
          </div>
        </div>
      ))}
    </Modal>
  );
}

export function ExportDialog({ onExport, onClose, width, height }: { onExport: (scale: number) => void; onClose: () => void; width: number; height: number }) {
  const [scale, setScale] = useState(1);
  return (
    <Modal title="Export PNG" onClose={onClose}
      footer={<><button onClick={onClose}>Cancel</button><button className="primary" onClick={() => onExport(scale)}>Export</button></>}>
      <p>Visible layers are flattened; reference layers are left out.</p>
      <div className="quick">
        {[1, 2, 4, 8, 16, 32].map((s) => (
          <button key={s} className={scale === s ? 'active' : ''} onClick={() => setScale(s)}>{s}× <small>({width * s}×{height * s})</small></button>
        ))}
      </div>
    </Modal>
  );
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const s = useSettings();
  return (
    <Modal title="Settings" onClose={onClose} wide footer={<button className="primary" onClick={onClose}>Done</button>}>
      <div className="settings-grid">
        <fieldset>
          <legend>General</legend>
          <label className="field">Theme
            <select value={s.theme} onChange={(e) => s.set({ theme: e.target.value as 'dark' })}>
              <option value="dark">Dark</option><option value="light">Light</option><option value="system">Match system</option>
            </select>
          </label>
          <label className="field">Recent colours to keep<input type="number" min={1} max={64} value={s.recentMax} onChange={(e) => s.set({ recentMax: Math.max(1, Math.min(64, +e.target.value)) })} /></label>
          <label className="field">Undo steps per drawing<input type="number" min={10} max={2000} value={s.undoLimit} onChange={(e) => s.set({ undoLimit: Math.max(10, Math.min(2000, +e.target.value)) })} /></label>
        </fieldset>
        <fieldset>
          <legend>Canvas</legend>
          <label className="check"><input type="checkbox" checked={s.grid} onChange={(e) => s.set({ grid: e.target.checked })} /> Pixel grid</label>
          <label className="field">Show pixel grid from zoom<input type="number" min={2} max={64} value={s.gridMinZoom} onChange={(e) => s.set({ gridMinZoom: +e.target.value })} /></label>
          <label className="field">Major grid every (px, 0 = off)<input type="number" min={0} max={256} value={s.majorGrid} onChange={(e) => s.set({ majorGrid: Math.max(0, +e.target.value) })} /></label>
          <label className="field">Checkerboard size (screen px)<input type="number" min={2} max={64} value={s.checkerSize} onChange={(e) => s.set({ checkerSize: Math.max(2, +e.target.value) })} /></label>
          <div className="row">
            <label className="field">Checker A<input type="color" value={s.checkerA} onChange={(e) => s.set({ checkerA: e.target.value })} /></label>
            <label className="field">Checker B<input type="color" value={s.checkerB} onChange={(e) => s.set({ checkerB: e.target.value })} /></label>
          </div>
        </fieldset>
        <fieldset>
          <legend>Drawing tablet</legend>
          <label className="check"><input type="checkbox" checked={s.tablet} onChange={(e) => s.set({ tablet: e.target.checked })} /> Enable tablet support</label>
          <div className={s.tablet ? '' : 'disabled'}>
            <label className="field">Pen pressure controls
              <select disabled={!s.tablet} value={s.pressure} onChange={(e) => s.set({ pressure: e.target.value as PressureMode })}>
                <option value="off">Nothing</option><option value="size">Brush size</option><option value="dither">Dither density</option>
              </select>
            </label>
            <label className="field">Pen barrel button
              <select disabled={!s.tablet} value={s.barrel} onChange={(e) => s.set({ barrel: e.target.value as BarrelAction })}>
                <option value="picker">Pick colour</option><option value="eraser">Erase</option><option value="pan">Pan</option><option value="secondary">Paint secondary colour</option>
              </select>
            </label>
            <label className="check"><input type="checkbox" disabled={!s.tablet} checked={s.palmRejection} onChange={(e) => s.set({ palmRejection: e.target.checked })} /> Palm rejection (ignore touch while the pen is in use)</label>
            <p className="muted small">The pen’s eraser end erases automatically when tablet support is on.</p>
          </div>
          <label className="check"><input type="checkbox" checked={s.touchGestures} onChange={(e) => s.set({ touchGestures: e.target.checked })} /> Touch gestures (two-finger pan/zoom, two-finger tap to undo)</label>
        </fieldset>
      </div>
    </Modal>
  );
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { bindings, rebind, resetBindings } = useSettings();
  const [capturing, setCapturing] = useState<Action | null>(null);
  return (
    <Modal title="Keyboard & mouse" onClose={onClose} wide footer={<><button onClick={resetBindings}>Reset to defaults</button><button className="primary" onClick={onClose}>Done</button></>}>
      <div className="shortcuts">
        <section>
          <h3>Mouse, pen and touch</h3>
          <table><tbody>{GESTURES.map(([k, v]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{v}</td></tr>)}</tbody></table>
        </section>
        <section>
          <h3>Keys <span className="muted small">(click a binding to change it)</span></h3>
          <table>
            <tbody>
              {(Object.keys(ACTIONS) as Action[]).map((a) => (
                <tr key={a}>
                  <td>{ACTIONS[a]}</td>
                  <td>
                    {capturing === a ? (
                      <input
                        autoFocus
                        className="capture"
                        placeholder="Press keys… (Esc cancels, Backspace clears)"
                        onKeyDown={(e) => {
                          e.preventDefault(); e.stopPropagation();
                          if (e.key === 'Escape') return setCapturing(null);
                          if (e.key === 'Backspace' && !e.ctrlKey) { rebind(a, []); return setCapturing(null); }
                          const combo = comboFromEvent(e.nativeEvent);
                          if (!combo || ['Ctrl', 'Alt', 'Shift', 'Ctrl+Alt', 'Ctrl+Shift'].includes(combo)) return;
                          rebind(a, [combo]);
                          setCapturing(null);
                        }}
                        onBlur={() => setCapturing(null)}
                      />
                    ) : (
                      <button className="binding" onClick={() => setCapturing(a)}>
                        {bindings[a]?.length ? bindings[a].map((b) => <kbd key={b}>{b}</kbd>) : <span className="muted">unbound</span>}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </Modal>
  );
}
