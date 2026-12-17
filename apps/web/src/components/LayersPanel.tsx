import { useEffect, useState } from 'react';
import * as Y from 'yjs';
import { Drawing, History, uid, pxMapName, composite } from '@pp/core';
import { useEditor } from '../editor/state';
import { Icon } from './Icon';

/** Re-render when layers, frames or meta change (not on every pixel). */
export function useStructure(drawing: Drawing) {
  const [rev, setRev] = useState(0);
  useEffect(() => drawing.onChange((tx) => {
    for (const t of tx.changed.keys()) {
      const ty = t as unknown;
      if (t._item || ty === drawing.meta || ty === drawing.layersMap || ty === drawing.framesMap) {
        setRev((r) => r + 1);
        return;
      }
    }
  }), [drawing]);
  return rev;
}

interface Props { drawing: Drawing; history: History; onCommit: () => void }

export function LayersPanel({ drawing, history, onCommit }: Props) {
  useStructure(drawing);
  const layerId = useEditor((s) => s.layerId);
  const frameId = useEditor((s) => s.frameId);
  const set = useEditor((s) => s.set);
  const [renaming, setRenaming] = useState<string | null>(null);
  const layers = drawing.layers();
  const top = [...layers].reverse();
  const idx = layers.findIndex((l) => l.id === layerId);
  const current = layers[idx];

  const commit = (label: string, fn: (c: ReturnType<Drawing['change']>) => void) => {
    const c = drawing.change({ tool: 'layer:' + label, layerId });
    c.run(() => fn(c));
    history.push({ label, time: Date.now(), info: c.info, ops: c.ops() });
    onCommit();
  };

  const addLayer = (isReference = false) => {
    const id = uid();
    const order = current ? (current.order + (layers[idx + 1]?.order ?? current.order + 2)) / 2 : 0;
    commit('add', (c) => c.create('layers', id, {
      name: isReference ? 'Reference' : `Layer ${layers.length + 1}`, visible: true, locked: false, opacity: isReference ? 0.5 : 1, isReference, order,
    }));
    set({ layerId: id });
  };

  const duplicate = () => {
    if (!current) return;
    const id = uid();
    const order = (current.order + (layers[idx + 1]?.order ?? current.order + 2)) / 2;
    commit('duplicate', (c) => {
      const { id: _old, ...rest } = current;
      void _old;
      c.create('layers', id, { ...rest, name: current.name + ' copy', order });
      for (const f of drawing.frames()) {
        const src = drawing.pixels(current.id, f.id);
        src.forEach((v, k) => c.setKey(pxMapName(id, f.id), k, v));
      }
    });
    set({ layerId: id });
  };

  const remove = () => {
    if (!current || layers.length <= 1) return;
    const next = layers[idx - 1] ?? layers[idx + 1];
    commit('delete', (c) => c.remove('layers', current.id));
    set({ layerId: next.id });
  };

  const move = (dir: 1 | -1) => {
    const other = layers[idx + dir];
    if (!current || !other) return;
    commit('reorder', (c) => {
      c.setField('layers', current.id, 'order', other.order);
      c.setField('layers', other.id, 'order', current.order);
    });
  };

  const mergeDown = () => {
    const below = layers[idx - 1];
    if (!current || !below) return;
    commit('merge', (c) => {
      for (const f of drawing.frames()) {
        const merged = composite(drawing.width, drawing.height, [
          { raster: drawing.readRaster(below.id, f.id), opacity: below.opacity, visible: true },
          { raster: drawing.readRaster(current.id, f.id), opacity: current.opacity, visible: current.visible },
        ]);
        for (let y = 0; y < drawing.height; y++) for (let x = 0; x < drawing.width; x++)
          c.setPixel(below.id, f.id, x, y, merged.data[y * drawing.width + x]);
      }
      if (below.opacity !== 1) c.setField('layers', below.id, 'opacity', 1);
      c.remove('layers', current.id);
    });
    set({ layerId: below.id });
  };

  const field = (id: string, k: string, v: unknown) => commit(k, (c) => c.setField('layers', id, k, v));

  return (
    <div className="panel layers-panel">
      <div className="panel-title">Layers</div>
      <ul className="layer-list">
        {top.map((l) => (
          <li key={l.id} className={l.id === layerId ? 'active' : ''} onClick={() => set({ layerId: l.id })}>
            <button className="icon-btn" title={l.visible ? 'Hide' : 'Show'} aria-label={l.visible ? 'Hide layer' : 'Show layer'} onClick={(e) => { e.stopPropagation(); field(l.id, 'visible', !l.visible); }}>
              <Icon name={l.visible ? 'eye' : 'eyeOff'} size={16} />
            </button>
            <button className="icon-btn" title={l.locked ? 'Unlock' : 'Lock'} aria-label={l.locked ? 'Unlock layer' : 'Lock layer'} onClick={(e) => { e.stopPropagation(); field(l.id, 'locked', !l.locked); }}>
              <Icon name={l.locked ? 'lock' : 'unlock'} size={16} />
            </button>
            <LayerThumb drawing={drawing} layerId={l.id} frameId={frameId} />
            {renaming === l.id ? (
              <input
                autoFocus
                defaultValue={l.name}
                onBlur={(e) => { setRenaming(null); if (e.target.value && e.target.value !== l.name) field(l.id, 'name', e.target.value); }}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null); e.stopPropagation(); }}
              />
            ) : (
              <span className="layer-name" onDoubleClick={() => setRenaming(l.id)} title="Double-click to rename">
                {l.name}{l.isReference && <em className="tag">ref</em>}
              </span>
            )}
          </li>
        ))}
      </ul>
      {current && (
        <>
          <label className="slider">
            <span>Opacity</span>
            <input type="range" min={0} max={100} value={Math.round(current.opacity * 100)}
              onChange={(e) => field(current.id, 'opacity', +e.target.value / 100)} />
            <span className="num">{Math.round(current.opacity * 100)}%</span>
          </label>
          <label className="check" title="Reference layers are shown faded and never exported">
            <input type="checkbox" checked={current.isReference} onChange={(e) => field(current.id, 'isReference', e.target.checked)} />
            Reference / tracing layer
          </label>
        </>
      )}
      <div className="row wrap">
        <button onClick={() => addLayer()} title="New layer (Ctrl+Shift+N)">+ Layer</button>
        <button onClick={duplicate}>Duplicate</button>
        <button onClick={() => move(1)} disabled={idx >= layers.length - 1} title="Move up">▲</button>
        <button onClick={() => move(-1)} disabled={idx <= 0} title="Move down">▼</button>
        <button onClick={mergeDown} disabled={idx <= 0}>Merge down</button>
        <button className="danger" onClick={remove} disabled={layers.length <= 1}>Delete</button>
      </div>
    </div>
  );
}

function LayerThumb({ drawing, layerId, frameId }: { drawing: Drawing; layerId: string; frameId: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let t = 0;
    const render = () => {
      const r = drawing.readRaster(layerId, frameId);
      const c = document.createElement('canvas');
      c.width = r.width; c.height = r.height;
      c.getContext('2d')!.putImageData(new ImageData(r.toRGBABytes() as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
      setUrl(c.toDataURL());
    };
    render();
    const name = pxMapName(layerId, frameId);
    const off = drawing.onChange((tx) => {
      for (const ty of tx.changed.keys()) if (drawing.doc.share.get(name) === ty || (ty as unknown) === drawing.meta) {
        clearTimeout(t);
        t = window.setTimeout(render, 250);
        return;
      }
    });
    return () => { off(); clearTimeout(t); };
  }, [drawing, layerId, frameId]);
  return <img className="layer-thumb" src={url} alt="" />;
}

export function useHistoryState(history: History) {
  const [, setRev] = useState(0);
  useEffect(() => { const u = history.subscribe(() => setRev((r) => r + 1)); return () => { u(); }; }, [history]);
  return { canUndo: history.canUndo, canRedo: history.canRedo };
}
