import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Change, Drawing, FrameInfo, flatten, addFrame, deleteFrame, moveFrame, setFrameDuration, setAllDurations } from '@pp/core';
import { useEditor } from '../editor/state';
import { useStructure } from './LayersPanel';
import { Icon } from './Icon';

export const usePlayback = create<{ playing: boolean }>(() => ({ playing: false }));

type Apply = (label: string, fn: (c: Change) => void) => void;

/** Frame operations shared by the timeline buttons and keyboard shortcuts. */
export function frameActions(drawing: Drawing, apply: Apply) {
  const ed = () => useEditor.getState();
  const go = (dir: 1 | -1) => {
    const fs = drawing.frames();
    const i = fs.findIndex((f) => f.id === ed().frameId);
    ed().set({ frameId: fs[(i + dir + fs.length) % fs.length].id });
  };
  return {
    prev: () => go(-1),
    next: () => go(1),
    add: (copy: boolean) => {
      const cur = ed().frameId;
      let id = '';
      apply(copy ? 'duplicate frame' : 'new frame', (c) => { id = addFrame(c, { afterId: cur, copyFrom: copy ? cur : undefined }); });
      if (id) ed().set({ frameId: id });
    },
    remove: () => {
      let next: string | null = null;
      apply('delete frame', (c) => { next = deleteFrame(c, ed().frameId); });
      if (next) ed().set({ frameId: next });
    },
    move: (dir: -1 | 1) => apply('move frame', (c) => moveFrame(c, ed().frameId, dir)),
    duration: (ms: number, all = false) => apply('frame time', (c) => (all ? setAllDurations(c, ms) : setFrameDuration(c, ed().frameId, ms))),
  };
}

/** Animation timeline: frame thumbnails, playback, onion skin and frame timing. */
export function Timeline({ drawing, apply, readOnly }: { drawing: Drawing; apply: Apply; readOnly: boolean }) {
  useStructure(drawing);
  const frames = drawing.frames();
  const frameId = useEditor((s) => s.frameId);
  const onion = useEditor((s) => s.onion);
  const playing = usePlayback((s) => s.playing);
  const act = frameActions(drawing, apply);
  const index = frames.findIndex((f) => f.id === frameId);
  const cur = frames[index];
  const total = frames.reduce((s, f) => s + f.duration, 0);
  const [ms, setMs] = useState(String(cur?.duration ?? 100));
  useEffect(() => setMs(String(cur?.duration ?? 100)), [cur?.duration, frameId]);

  // playback: advance by each frame's own duration
  useEffect(() => {
    if (!playing) return;
    if (drawing.frames().length < 2) { usePlayback.setState({ playing: false }); return; }
    let t = 0;
    const step = () => {
      const fs = drawing.frames();
      const i = fs.findIndex((f) => f.id === useEditor.getState().frameId);
      const next = fs[(i + 1) % fs.length];
      useEditor.getState().set({ frameId: next.id });
      t = window.setTimeout(step, next.duration);
    };
    t = window.setTimeout(step, cur?.duration ?? 100);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, drawing]);
  useEffect(() => () => usePlayback.setState({ playing: false }), []);

  const commitMs = (all = false) => {
    const v = Math.round(+ms);
    if (v > 0 && (all || v !== cur?.duration)) act.duration(v, all);
  };

  return (
    <div className="timeline" data-testid="timeline">
      <div className="timeline-controls">
        <button className="icon-btn" aria-label="Previous frame" title="Previous frame (,)" onClick={act.prev}><Icon name="prevFrame" size={16} /></button>
        <button className={'icon-btn' + (playing ? ' active' : '')} aria-label={playing ? 'Stop' : 'Play'} title="Play / stop (P)"
          disabled={frames.length < 2} onClick={() => usePlayback.setState({ playing: !playing })}><Icon name={playing ? 'pause' : 'play'} size={16} /></button>
        <button className="icon-btn" aria-label="Next frame" title="Next frame (.)" onClick={act.next}><Icon name="nextFrame" size={16} /></button>
        <span className="sep" />
        <button className={'icon-btn' + (onion ? ' active' : '')} aria-label="Onion skin" aria-pressed={onion} title="Onion skin: show the previous (red) and next (blue) frames (O)"
          onClick={() => useEditor.getState().set({ onion: !onion })}><Icon name="onion" size={16} /></button>
        <fieldset className="plain row" disabled={readOnly}>
          <button className="icon-btn" aria-label="New frame" title="New empty frame (Alt+N)" onClick={() => act.add(false)}><Icon name="plus" size={16} /></button>
          <button className="icon-btn" aria-label="Duplicate frame" title="Duplicate frame (Alt+D)" onClick={() => act.add(true)}><Icon name="copy" size={16} /></button>
          <button className="icon-btn" aria-label="Move frame earlier" title="Move earlier" disabled={index <= 0} onClick={() => act.move(-1)}><Icon name="left" size={16} /></button>
          <button className="icon-btn" aria-label="Move frame later" title="Move later" disabled={index >= frames.length - 1} onClick={() => act.move(1)}><Icon name="right" size={16} /></button>
          <button className="icon-btn" aria-label="Delete frame" title="Delete frame" disabled={frames.length < 2} onClick={act.remove}><Icon name="trash" size={16} /></button>
          <label className="frame-ms" title="How long this frame shows">
            <input type="number" min={10} max={60000} step={10} value={ms} aria-label="Frame duration (ms)"
              onChange={(e) => setMs(e.target.value)} onBlur={() => commitMs()} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /> ms
          </label>
          <button className="link small" onClick={() => commitMs(true)} title="Use this duration for every frame">all</button>
        </fieldset>
        <span className="spacer" />
        <span className="muted small">Frame {index + 1}/{frames.length} · {(total / 1000).toFixed(2)} s{frames.length > 1 ? ` · ${(1000 * frames.length / total).toFixed(1)} fps avg` : ''}</span>
      </div>
      <div className="frames" role="listbox" aria-label="Frames">
        {frames.map((f, i) => <FrameThumb key={f.id} drawing={drawing} frame={f} n={i + 1} active={f.id === frameId} />)}
      </div>
    </div>
  );
}

function FrameThumb({ drawing, frame, n, active }: { drawing: Drawing; frame: FrameInfo; n: number; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let t = 0;
    const render = () => {
      const c = ref.current;
      if (!c || !drawing.framesMap.has(frame.id)) return;
      const r = flatten(drawing, frame.id);
      c.width = r.width; c.height = r.height;
      c.getContext('2d')!.putImageData(new ImageData(r.toRGBABytes() as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
    };
    render();
    const off = drawing.onChange(() => { clearTimeout(t); t = window.setTimeout(render, 250); });
    return () => { off(); clearTimeout(t); };
  }, [drawing, frame.id]);
  useEffect(() => { if (active) ref.current?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [active]);
  const aspect = drawing.width / drawing.height;
  return (
    <button role="option" aria-selected={active} className={'frame' + (active ? ' active' : '')} title={`Frame ${n} · ${frame.duration} ms`}
      onClick={() => useEditor.getState().set({ frameId: frame.id })}>
      <canvas ref={ref} style={aspect >= 1 ? { width: 36, height: 36 / aspect } : { height: 36, width: 36 * aspect }} />
      <span>{n}</span>
    </button>
  );
}
