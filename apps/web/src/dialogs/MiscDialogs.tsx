import { useState } from 'react';
import { Modal } from './Modal';
import { useSettings, PressureMode, BarrelAction } from '../store/settings';
import { Drawing, IsoGuide, defaultGuide } from '@pp/core';
import { IsoTileField } from '../components/IsoTileField';
import { useStructure } from '../components/LayersPanel';
import { ACTIONS, Action, GESTURES, comboFromEvent } from '../editor/keymap';

interface DrawingSettingsProps { drawing: Drawing; readOnly: boolean; setGuide: (g: IsoGuide) => void }

/** Settings kept with the open drawing, so everyone working on it sees the same grid. */
function DrawingSettings({ drawing, readOnly, setGuide }: DrawingSettingsProps) {
  useStructure(drawing);
  const g = drawing.isoGuide ?? { ...defaultGuide(drawing.width, drawing.height), on: false };
  const setTile = (tile: number) => {
    const was = defaultGuide(drawing.width, drawing.height, g.tile);
    const moved = g.x !== was.x || g.y !== was.y;
    setGuide(moved ? { ...g, tile } : defaultGuide(drawing.width, drawing.height, tile));
  };
  return (
    <fieldset disabled={readOnly}>
      <legend>This drawing</legend>
      <label className="check"><input type="checkbox" checked={g.on} onChange={(e) => setGuide({ ...g, on: e.target.checked })} /> Isometric grid</label>
      {g.on && <>
        <IsoTileField value={g.tile} onChange={setTile} />
        <div className="row">
          <label className="field">Grid offset X<input type="number" value={g.x} onChange={(e) => setGuide({ ...g, x: +e.target.value })} /></label>
          <label className="field">Grid offset Y<input type="number" value={g.y} onChange={(e) => setGuide({ ...g, y: +e.target.value })} /></label>
        </div>
      </>}
      <p className="muted small">Saved with the drawing{readOnly ? '. You can view this drawing but not edit it' : ', for everyone who works on it'}. Replaces the major grid; hold Shift with the Line tool to draw along it.</p>
    </fieldset>
  );
}

export function SettingsDialog({ onClose, current }: { onClose: () => void; current?: DrawingSettingsProps }) {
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
        {current && <DrawingSettings {...current} />}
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
