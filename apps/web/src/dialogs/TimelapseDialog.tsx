import { useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import { Drawing, flatten, Raster } from '@pp/core';
import { Modal, RasterPreview } from './Modal';
import { Icon } from '../components/Icon';

interface Step { time: number; username: string; tool: string; from: number; to: number }
const KEYFRAME_EVERY = 25;
const SPEEDS = [2, 5, 10, 25, 60];

/** Replays every stored change of a drawing, step by step (one step per stroke or operation). */
export function TimelapseDialog({ drawingId, onClose }: { drawingId: string; onClose: () => void }) {
  const [updates, setUpdates] = useState<Uint8Array[] | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [error, setError] = useState('');
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(10);
  const keyframes = useRef<Map<number, Uint8Array>>(new Map());

  useEffect(() => {
    let off = false;
    fetch(`/api/drawings/${drawingId}/updates`, { credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 413 ? 'This drawing has too much history to replay.' : 'Could not load the history (are you online?).');
        const dec = decoding.createDecoder(new Uint8Array(await res.arrayBuffer()));
        const n = decoding.readVarUint(dec);
        const ups: Uint8Array[] = [];
        const st: Step[] = [];
        for (let k = 0; k < n; k++) {
          const time = decoding.readFloat64(dec), username = decoding.readVarString(dec), tool = decoding.readVarString(dec);
          ups.push(decoding.readVarUint8Array(dec));
          // consecutive updates of one person's stroke become one step
          const last = st[st.length - 1];
          if (last && last.username === username && last.tool === tool && time - last.time < 1500) { last.to = k; last.time = time; }
          else st.push({ time, username, tool, from: k, to: k });
        }
        // keyframes so scrubbing doesn't replay from the start every time
        const doc = new Y.Doc();
        const kf = new Map<number, Uint8Array>();
        st.forEach((s, si) => {
          for (let k = s.from; k <= s.to; k++) Y.applyUpdate(doc, ups[k]);
          if (si % KEYFRAME_EVERY === 0) kf.set(si, Y.encodeStateAsUpdate(doc));
        });
        if (off) return;
        keyframes.current = kf;
        setUpdates(ups); setSteps(st); setI(Math.max(0, st.length - 1));
      })
      .catch((e) => !off && setError((e as Error).message));
    return () => { off = true; };
  }, [drawingId]);

  const raster: Raster | null = useMemo(() => {
    if (!updates || !steps.length) return null;
    const base = Math.floor(i / KEYFRAME_EVERY) * KEYFRAME_EVERY;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, keyframes.current.get(base)!);
    for (let si = base + 1; si <= i; si++) for (let k = steps[si].from; k <= steps[si].to; k++) Y.applyUpdate(doc, updates[k]);
    const d = new Drawing(doc);
    const f = d.frames()[0];
    return f && d.width ? flatten(d, f.id) : null;
  }, [i, updates, steps]);

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => setI((v) => {
      if (v >= steps.length - 1) { setPlaying(false); return v; }
      return v + 1;
    }), 1000 / speed);
    return () => clearInterval(t);
  }, [playing, speed, steps.length]);

  const s = steps[i];
  return (
    <Modal title="Timelapse" onClose={onClose} wide>
      {error ? <p className="error">{error}</p> : !updates ? <p className="muted">Loading history…</p> : (
        <div className="timelapse">
          <div className="timelapse-view"><RasterPreview raster={raster} max={384} /></div>
          <div className="row">
            <button className="icon-btn" aria-label={playing ? 'Pause' : 'Play'} onClick={() => { if (!playing && i >= steps.length - 1) setI(0); setPlaying(!playing); }}>
              <Icon name={playing ? 'pause' : 'play'} />
            </button>
            <input type="range" min={0} max={Math.max(0, steps.length - 1)} value={i} onChange={(e) => { setPlaying(false); setI(+e.target.value); }} aria-label="Step" className="grow" />
            <select aria-label="Speed" value={speed} onChange={(e) => setSpeed(+e.target.value)}>
              {SPEEDS.map((v) => <option key={v} value={v}>{v} steps/s</option>)}
            </select>
          </div>
          <p className="muted small" data-testid="timelapse-step">
            Step {i + 1} of {steps.length}{s ? ` · ${new Date(s.time).toLocaleString()} · ${s.username || 'unknown'}${s.tool ? ` · ${s.tool}` : ''}` : ''}
          </p>
        </div>
      )}
    </Modal>
  );
}
