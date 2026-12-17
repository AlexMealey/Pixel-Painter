import { useState } from 'react';
import { Drawing, MAX_CANVAS, Anchor, quickSizes, resizeCanvas, scaleArt, cropCanvas, contentBounds, maskBounds, Change } from '@pp/core';
import { Modal } from './Modal';
import { useEditor, toast } from '../editor/state';
import { Icon } from '../components/Icon';

const ANCHORS: Anchor[] = [[0, 0], [0.5, 0], [1, 0], [0, 0.5], [0.5, 0.5], [1, 0.5], [0, 1], [0.5, 1], [1, 1]];
const ARROWS = ['↖', '↑', '↗', '←', '•', '→', '↙', '↓', '↘'];

export function ResizeDialog({ drawing, onApply, onClose }: { drawing: Drawing; onApply: (label: string, fn: (c: Change) => void) => void; onClose: () => void }) {
  const [w, setW] = useState(drawing.width);
  const [h, setH] = useState(drawing.height);
  const [lock, setLock] = useState(false);
  const [mode, setMode] = useState<'canvas' | 'scale'>('canvas');
  const [anchor, setAnchor] = useState(4);
  const selection = useEditor((s) => s.selection);
  const ratio = drawing.width / drawing.height;
  const clamp = (n: number) => Math.max(1, Math.min(MAX_CANVAS, Math.round(n) || 1));
  const setWidth = (n: number) => { setW(clamp(n)); if (lock) setH(clamp(n / ratio)); };
  const setHeight = (n: number) => { setH(clamp(n)); if (lock) setW(clamp(n * ratio)); };

  const apply = () => {
    if (mode === 'canvas') onApply('resize canvas', (c) => resizeCanvas(c, w, h, ANCHORS[anchor]));
    else onApply('scale', (c) => scaleArt(c, w, h));
    onClose();
  };

  const cropTo = (kind: 'selection' | 'content') => {
    const b = kind === 'selection' ? (selection && maskBounds(selection, drawing.width, drawing.height)) : contentBounds(drawing);
    if (!b) return toast(kind === 'selection' ? 'Nothing selected' : 'The drawing is empty');
    onApply('crop', (c) => cropCanvas(c, b.x, b.y, b.w, b.h));
    useEditor.getState().set({ selection: null });
    onClose();
  };

  return (
    <Modal
      title="Canvas size"
      onClose={onClose}
      footer={<><button onClick={onClose}>Cancel</button><button className="primary" onClick={apply}>Apply</button></>}
    >
      <p className="muted">Currently {drawing.width} × {drawing.height}. Maximum {MAX_CANVAS} × {MAX_CANVAS}.</p>
      <div className="seg">
        <button className={mode === 'canvas' ? 'active' : ''} onClick={() => setMode('canvas')}>Resize canvas (keep pixels)</button>
        <button className={mode === 'scale' ? 'active' : ''} onClick={() => setMode('scale')}>Scale artwork</button>
      </div>
      <div className="row">
        <label className="field">Width<input type="number" min={1} max={MAX_CANVAS} value={w} onChange={(e) => setWidth(+e.target.value)} /></label>
        <button className={'icon-btn' + (lock ? ' active' : '')} title="Keep aspect ratio" aria-label="Keep aspect ratio" aria-pressed={lock} onClick={() => setLock(!lock)}><Icon name={lock ? 'link' : 'unlink'} /></button>
        <label className="field">Height<input type="number" min={1} max={MAX_CANVAS} value={h} onChange={(e) => setHeight(+e.target.value)} /></label>
      </div>
      <div className="quick">
        {quickSizes(drawing.width, drawing.height).map((q) => (
          <button key={q.label} onClick={() => { setW(q.width); setH(q.height); }}>{q.label}</button>
        ))}
      </div>
      {mode === 'canvas' ? (
        <div className="row">
          <div className="anchor-grid" role="radiogroup" aria-label="Anchor">
            {ANCHORS.map((_, i) => (
              <button key={i} className={anchor === i ? 'active' : ''} onClick={() => setAnchor(i)} aria-checked={anchor === i} role="radio">
                {anchor === i ? '■' : ARROWS[i]}
              </button>
            ))}
          </div>
          <p className="muted small">The art stays pinned to the anchor; the canvas grows or shrinks in the other directions.
            Pixels that end up outside are removed (undo brings them back).</p>
        </div>
      ) : (
        <p className="muted small">Every layer is resampled with nearest-neighbour, so pixels stay crisp. Integer multiples (×2, ×3) look best.</p>
      )}
      <div className="row wrap">
        <button onClick={() => cropTo('content')}>Crop to content</button>
        <button onClick={() => cropTo('selection')} disabled={!selection}>Crop to selection</button>
      </div>
    </Modal>
  );
}
