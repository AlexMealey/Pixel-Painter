import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { Drawing, Raster, flatten } from '@pp/core';
import { Box, FaceName, boxFaces, modelById, modelFaces, drawingTemplate, validPath, COMMON_PATHS } from '@pp/mc';
import { useEditor } from '../editor/state';
import { useLibrary, setProjectSettings, loadDrawingDoc, ProjectRec } from '../store/library';
import { useStructure } from './LayersPanel';
import { Icon } from './Icon';

export const useMcView = create<{ labels: boolean; outer: boolean; spin: boolean }>(() => ({ labels: true, outer: true, spin: true }));

function useView() {
  const zoom = useEditor((s) => s.zoom), panX = useEditor((s) => s.panX), panY = useEditor((s) => s.panY);
  return { zoom, panX, panY };
}

// ---------------------------------------------------------------- UV guide labels

/** Outlines and names of each face of the model on the canvas (skins, mobs). */
export function GuideLabels({ drawing }: { drawing: Drawing }) {
  useStructure(drawing);
  const labels = useMcView((s) => s.labels);
  const { zoom, panX, panY } = useView();
  const model = modelById(drawingTemplate(drawing)?.model);
  const faces = useMemo(() => (model ? modelFaces(model) : []), [model]);
  if (!model || !labels || zoom < 3) return null;
  return (
    <>
      {faces.map((f) => (
        <div key={f.label + f.x + f.y} className={'uv-face' + (f.box.overlay ? ' outer' : '')}
          style={{ left: panX + f.x * zoom, top: panY + f.y * zoom, width: f.w * zoom, height: f.h * zoom }}>
          {f.w * zoom >= 44 && f.h * zoom >= 14 && <span>{f.label}</span>}
        </div>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- 3D preview (CSS 3D, no WebGL needed)

interface FaceTex { url: string; texW: number; texH: number; x: number; y: number; w: number; h: number }
interface Solid { box: Box; tex: (face: FaceName) => FaceTex | null; inflate: number }

const ROT: Record<FaceName, string> = {
  front: '', back: 'rotateY(180deg)', right: 'rotateY(-90deg)', left: 'rotateY(90deg)', top: 'rotateX(90deg)', bottom: 'rotateX(-90deg)',
};

function Scene({ solids, k, height }: { solids: Solid[]; k: number; height: number }) {
  const { spin } = useMcView();
  const [angles, setAngles] = useState({ yaw: -30, pitch: -15 });
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  useEffect(() => {
    if (!spin || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let raf = 0, last = performance.now();
    const tick = (t: number) => {
      if (!drag.current) setAngles((a) => ({ ...a, yaw: (a.yaw + (t - last) * 0.03) % 360 }));
      last = t;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [spin]);
  return (
    <div className="scene3d" style={{ height }} data-testid="preview-3d"
      onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, ...angles }; }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) setAngles({ yaw: d.yaw + (e.clientX - d.x) * 0.6, pitch: Math.max(-89, Math.min(89, d.pitch - (e.clientY - d.y) * 0.6)) });
      }}
      onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)}>
      <div className="stage3d" style={{ transform: `rotateX(${angles.pitch}deg) rotateY(${angles.yaw}deg)` }}>
        {solids.flatMap(({ box, tex, inflate }, bi) => {
          const [W, H, D] = box.size.map((v) => v + inflate * 2);
          const [cx, cy, cz] = box.size.map((v, i) => box.pos[i] + v / 2);
          return boxFaces(box).map((f) => {
            const t = tex(f.face);
            if (!t) return null;
            const [pw, ph, dist] = f.face === 'front' || f.face === 'back' ? [W, H, D / 2] : f.face === 'left' || f.face === 'right' ? [D, H, W / 2] : [W, D, H / 2];
            const sx = (pw * k) / t.w, sy = (ph * k) / t.h;
            return (
              <div key={`${bi}-${f.face}`} className={'face3d' + (inflate ? '' : ' base')} style={{
                width: pw * k, height: ph * k,
                transform: `translate3d(${cx * k - (pw * k) / 2}px, ${cy * k - (ph * k) / 2}px, ${cz * k}px) ${ROT[f.face]} translateZ(${dist * k}px)`,
                backgroundImage: `url(${t.url})`, backgroundSize: `${t.texW * sx}px ${t.texH * sy}px`, backgroundPosition: `${-t.x * sx}px ${-t.y * sy}px`,
              }} />
            );
          });
        })}
      </div>
    </div>
  );
}

function rasterUrl(r: Raster) {
  const c = document.createElement('canvas');
  c.width = r.width; c.height = r.height;
  c.getContext('2d')!.putImageData(new ImageData(r.toRGBABytes() as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
  return c.toDataURL();
}

/** The current frame as a data URL, kept up to date while drawing. */
function useLiveTexture(drawing: Drawing) {
  const frameId = useEditor((s) => s.frameId);
  const [tex, setTex] = useState<{ url: string; w: number; h: number } | null>(null);
  useEffect(() => {
    let t = 0;
    const render = () => {
      if (!frameId || !drawing.framesMap.has(frameId)) return;
      const r = flatten(drawing, frameId);
      setTex({ url: rasterUrl(r), w: r.width, h: r.height });
    };
    render();
    const off = drawing.onChange(() => { clearTimeout(t); t = window.setTimeout(render, 120); });
    return () => { off(); clearTimeout(t); };
  }, [drawing, frameId]);
  return tex;
}

function ModelPreview({ drawing, modelId }: { drawing: Drawing; modelId: string }) {
  const tex = useLiveTexture(drawing);
  const outer = useMcView((s) => s.outer);
  const model = modelById(modelId)!;
  if (!tex) return null;
  const top = Math.min(...model.boxes.map((b) => b.pos[1])), bottom = Math.max(...model.boxes.map((b) => b.pos[1] + b.size[1]));
  const k = Math.max(2, Math.floor(150 / (bottom - top)));
  const solids: Solid[] = model.boxes.filter((b) => outer || !b.overlay).map((box) => {
    const faces = Object.fromEntries(boxFaces(box).map((f) => [f.face, f]));
    return {
      box: { ...box, pos: [box.pos[0], box.pos[1] - (top + bottom) / 2, box.pos[2]] }, inflate: box.overlay ? 0.5 : 0,
      tex: (face) => (faces[face] ? { url: tex.url, texW: tex.w, texH: tex.h, x: faces[face].x, y: faces[face].y, w: faces[face].w, h: faces[face].h } : null),
    };
  });
  return <Scene solids={solids} k={k} height={(bottom - top) * k + 60} />;
}

/** A block: every face shows this drawing, or other drawings of the project for the top and bottom. */
function BlockPreview({ drawing, projectId, drawingId }: { drawing: Drawing; projectId: string; drawingId: string }) {
  const tex = useLiveTexture(drawing);
  const all = useLibrary((s) => s.drawings);
  const others = useMemo(() => all.filter((d) => d.projectId === projectId && d.id !== drawingId), [all, projectId, drawingId]);
  const [topId, setTopId] = useState('');
  const [bottomId, setBottomId] = useState('');
  const [extra, setExtra] = useState<Record<string, { url: string; w: number; h: number }>>({});
  useEffect(() => {
    for (const id of [topId, bottomId]) {
      if (!id || extra[id]) continue;
      void loadDrawingDoc(id).then((d) => {
        const f = d?.frames()[0];
        if (d && f) { const r = flatten(d, f.id); setExtra((x) => ({ ...x, [id]: { url: rasterUrl(r), w: r.width, h: r.height } })); }
      });
    }
  }, [topId, bottomId, extra]);
  if (!tex) return null;
  const pick = (face: FaceName) => (face === 'top' && extra[topId]) || (face === 'bottom' && extra[bottomId]) || tex;
  const solid: Solid = {
    box: { name: 'Block', size: [16, 16, 16], pos: [-8, -8, -8], uv: [0, 0] }, inflate: 0,
    tex: (face) => { const t = pick(face); return { url: t.url, texW: t.w, texH: t.h, x: 0, y: 0, w: t.w, h: t.h }; },
  };
  return (
    <>
      <Scene solids={[solid]} k={6} height={170} />
      <div className="row small">
        <label className="field">Top<select value={topId} onChange={(e) => setTopId(e.target.value)}><option value="">this drawing</option>{others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
        <label className="field">Bottom<select value={bottomId} onChange={(e) => setBottomId(e.target.value)}><option value="">this drawing</option>{others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- sidebar panel

/** Minecraft tools for the open drawing: texture path in the project's resource pack, 3D preview, guide labels. */
export function MinecraftPanel({ drawing, drawingId, project, readOnly, onOpenPack }: {
  drawing: Drawing; drawingId: string; project: ProjectRec | undefined; readOnly: boolean; onOpenPack: () => void;
}) {
  useStructure(drawing);
  const template = drawingTemplate(drawing);
  const path = project?.settings?.pack?.paths?.[drawingId] ?? '';
  const [open, setOpen] = useState(!!template || !!path);
  const [value, setValue] = useState(path);
  const { labels, outer, spin } = useMcView();
  useEffect(() => setValue(path), [path]);
  const valid = !value || validPath(value);
  const isBlock = !!template?.block || path.startsWith('block/');
  const save = () => {
    if (!project || !valid || value === path) return;
    void setProjectSettings(project.id, (s) => {
      const paths = { ...(s.pack?.paths ?? {}) };
      if (value) paths[drawingId] = value; else delete paths[drawingId];
      return { ...s, pack: { ...s.pack, paths } };
    });
  };
  return (
    <section className="panel mc-panel" data-testid="mc-panel">
      <div className="panel-title">
        <button className="link" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} Minecraft</button>
        {open && <button className="link small" onClick={onOpenPack}>Resource pack…</button>}
      </div>
      {open && <>
        <label className="field">Texture path in the resource pack
          <input list="mc-paths" value={value} placeholder="e.g. block/stone" disabled={readOnly || !project} spellCheck={false}
            onChange={(e) => setValue(e.target.value.trim())} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} aria-invalid={!valid} />
        </label>
        <datalist id="mc-paths">{COMMON_PATHS.map((p) => <option key={p} value={p} />)}</datalist>
        {!valid && <p className="error small">Use lowercase letters, digits, _ - . and / (for example block/oak_planks).</p>}
        {drawing.frames().length > 1 && path && <p className="muted small">{drawing.frames().length} frames: exported as an animated texture.</p>}
        {template?.model && (
          <>
            <ModelPreview drawing={drawing} modelId={template.model} />
            <div className="row small wrap">
              <label className="check"><input type="checkbox" checked={outer} onChange={(e) => useMcView.setState({ outer: e.target.checked })} /> Outer layer</label>
              <label className="check"><input type="checkbox" checked={labels} onChange={(e) => useMcView.setState({ labels: e.target.checked })} /> Face labels</label>
              <label className="check"><input type="checkbox" checked={spin} onChange={(e) => useMcView.setState({ spin: e.target.checked })} /> Spin</label>
            </div>
          </>
        )}
        {!template?.model && isBlock && project && <BlockPreview drawing={drawing} projectId={project.id} drawingId={drawingId} />}
        {!template?.model && !isBlock && <p className="muted small"><Icon name="cube" size={13} /> A 3D preview appears for block textures (block/…) and for drawings made from the skin and mob templates.</p>}
      </>}
    </section>
  );
}
