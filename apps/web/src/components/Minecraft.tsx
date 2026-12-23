import { useEffect, useMemo, useState } from 'react';
import { Drawing } from '@pp/core';
import { MC_TEMPLATES, Outline, SkinId, isSkin, otherSkin, drawingModel, drawingTemplate, modelFaces, modelOutline, textureScale, splitPaths, validPaths, COMMON_PATHS } from '@pp/mc';
import { useEditor } from '../editor/state';
import { useSettings } from '../store/settings';
import { CapeNote, CapeUse } from './CapeUse';
import { useLibrary, setProjectSettings, ProjectRec } from '../store/library';
import { useStructure } from './LayersPanel';
import { ModelPreview, subjectOf, useMcView } from './ModelView';
import { Icon } from './Icon';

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
  const model = drawingModel(drawing)?.model;
  const faces = useMemo(() => (model ? modelFaces(model) : []), [model]);
  // moving the view only moves the box around the labels
  const boxes = useMemo(() => faces.map((f) => (
        <div key={f.label + f.x + f.y} className={'uv-face' + (f.box.overlay ? ' outer' : '')}
          style={{ left: f.x * zoom, top: f.y * zoom, width: f.w * zoom, height: f.h * zoom }}>
          {f.w * zoom >= 44 && f.h * zoom >= 14 && <span>{f.label}</span>}
        </div>
  )), [faces, zoom]);
  if (!model || !labels || zoom < 3) return null;
  return <div className="uv-faces" style={{ transform: `translate(${panX}px, ${panY}px)` }}>{boxes}</div>;
}

/** Painted pixels of the current frame that the outline hides. */
function useHiddenPixels(drawing: Drawing, outline: Outline | null): number {
  const frameId = useEditor((s) => s.frameId);
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!outline || !frameId) { setCount(0); return; }
    let timer = 0;
    const update = () => {
      const hidden = new Set<number>();
      if (outline.mask.length === drawing.width * drawing.height) for (const l of drawing.layers()) {
        if (l.isReference) continue;
        const r = drawing.readRaster(l.id, frameId);
        for (let i = 0; i < r.data.length; i++) if (r.data[i] & 255 && !outline.mask[i]) hidden.add(i);
      }
      setCount(hidden.size);
    };
    update();
    const off = drawing.onChange(() => { clearTimeout(timer); timer = window.setTimeout(update, 500); });
    return () => { off(); clearTimeout(timer); };
  }, [drawing, outline, frameId]);
  return count;
}

/** Other drawings of the project for a block's top and bottom. */
function BlockSides({ projectId, drawingId }: { projectId: string; drawingId: string }) {
  const all = useLibrary((s) => s.drawings);
  const others = useMemo(() => all.filter((d) => d.projectId === projectId && d.id !== drawingId), [all, projectId, drawingId]);
  const { blockTop, blockBottom } = useMcView();
  const options = <><option value="">this drawing</option>{others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</>;
  return (
    <div className="row small">
      <label className="field">Top<select value={blockTop} onChange={(e) => useMcView.setState({ blockTop: e.target.value })}>{options}</select></label>
      <label className="field">Bottom<select value={blockBottom} onChange={(e) => useMcView.setState({ blockBottom: e.target.value })}>{options}</select></label>
    </div>
  );
}

// ---------------------------------------------------------------- sidebar panel

/** Minecraft tools for the open drawing: texture path in the project's resource pack, 3D preview, guide labels. */
export function MinecraftPanel({ drawing, drawingId, project, readOnly, onOpenPack, onOpen3d, onModel, onConvert }: {
  drawing: Drawing; drawingId: string; project: ProjectRec | undefined; readOnly: boolean; onOpenPack: () => void;
  onOpen3d: () => void; /** Choose the 3D model: a template id, or '' for none. */ onModel: (template: string) => void;
  /** Redraw the arms of a player skin at the other width. */ onConvert: (to: SkinId) => void;
}) {
  useStructure(drawing);
  const template = drawingTemplate(drawing);
  const path = project?.settings?.pack?.paths?.[drawingId] ?? '';
  const [open, setOpen] = useState(!!template || !!path);
  const [value, setValue] = useState(path);
  const { labels, outer, spin, mirror, view } = useMcView();
  useEffect(() => setValue(path), [path]);
  const valid = validPaths(value);
  const subject = subjectOf(drawing, path);
  const worn = drawingModel(drawing);
  const outlineOn = useSettings((s) => s.outline);
  const hiddenPixels = useHiddenPixels(drawing, worn?.fits && outlineOn ? modelOutline(worn.model) : null);
  const models = MC_TEMPLATES.filter((t) => t.model && textureScale(t, drawing.width, drawing.height));
  // a template picked at another canvas size stays listed, so the menu shows what is in use
  if (template?.model && !models.includes(template)) models.push(template);
  const store = (next: string) => {
    if (!project || !validPaths(next) || next === path) return;
    void setProjectSettings(project.id, (s) => {
      const paths = { ...(s.pack?.paths ?? {}) };
      if (next) paths[drawingId] = next; else delete paths[drawingId];
      return { ...s, pack: { ...s.pack, paths } };
    });
  };
  const save = () => store(splitPaths(value).join(' '));
  return (
    <section className="panel mc-panel" data-testid="mc-panel">
      <div className="panel-title">
        <button className="link" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} Minecraft</button>
        {open && <button className="link small" onClick={onOpenPack}>Resource pack…</button>}
      </div>
      {open && <>
        <label className="field">Texture path in the resource pack
          <input list="mc-paths" value={value} placeholder="e.g. block/stone" disabled={readOnly || !project} spellCheck={false}
            onChange={(e) => setValue(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} aria-invalid={!valid} />
        </label>
        <datalist id="mc-paths">{COMMON_PATHS.map((p) => <option key={p} value={p} />)}</datalist>
        {(template?.id === 'cape' || template?.id === 'cape-elytra') && project && <>
          <CapeUse value={path} disabled={readOnly} label="Use in the resource pack as" onChange={(p) => { setValue(p); store(p); }} />
          <CapeNote paths={splitPaths(path)} />
        </>}
        {!valid && <p className="error small">Use lowercase letters, digits, _ - . and / (for example block/oak_planks). Separate several paths with a space.</p>}
        {drawing.frames().length > 1 && path && <p className="muted small">{drawing.frames().length} frames: exported as an animated texture.</p>}
        <label className="field">3D model
          <select value={template?.model ? template.id : template?.block ? 'block' : ''} disabled={readOnly} onChange={(e) => onModel(e.target.value)}>
            <option value="">{path.startsWith('block/') ? 'Block (from the texture path)' : 'None'}</option>
            <option value="block">Block</option>
            {models.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        {worn?.fits && isSkin(worn.model.id) && !readOnly && (() => {
          const to = otherSkin(worn.model.id), slim = to === 'skin-slim';
          return <button title={`Redraws the painted arms and sleeves ${slim ? '3' : '4'} pixels wide. To change only the model, use the list above.`} onClick={() => onConvert(to)}>Convert to {slim ? 'slim' : 'classic'} arms</button>;
        })()}
        {subject && <>
          {view === '2d' && <>
            <ModelPreview drawing={drawing} subject={subject} />
            <button onClick={onOpen3d}><Icon name="cube" size={15} /> Open 3D view</button>
          </>}
          {subject === 'block' && project && <BlockSides projectId={project.id} drawingId={drawingId} />}
          {worn?.fits && <label className="check small" title="The file keeps its full size"><input type="checkbox" checked={outlineOn} onChange={(e) => useSettings.getState().set({ outline: e.target.checked })} /> Show only the used areas</label>}
          {hiddenPixels > 0 && <p className="muted small">{hiddenPixels} painted {hiddenPixels === 1 ? 'pixel' : 'pixels'} outside the used areas {hiddenPixels === 1 ? 'is' : 'are'} hidden.</p>}
          <div className="row small wrap">
            {subject !== 'block' && view === '2d' && <label className="check"><input type="checkbox" checked={outer} onChange={(e) => useMcView.setState({ outer: e.target.checked, ...(!e.target.checked && { paintOn: 'body' }) })} /> Outer layer</label>}
            {subject !== 'block' && <label className="check"><input type="checkbox" checked={labels} onChange={(e) => useMcView.setState({ labels: e.target.checked })} /> Face labels</label>}
            {view === '2d' && <label className="check"><input type="checkbox" checked={spin} onChange={(e) => useMcView.setState({ spin: e.target.checked })} /> Spin</label>}
            {view === '2d' && <label className="check" title="Also paint the matching spot on the other side of the model"><input type="checkbox" checked={mirror} onChange={(e) => useMcView.setState({ mirror: e.target.checked })} /> Mirror on model</label>}
          </div>
        </>}
        {!subject && <p className="muted small"><Icon name="cube" size={13} /> Choose a 3D model to see and paint this drawing on it. Skins need a 64 × 64 canvas, capes and creepers 64 × 32, or a whole multiple of that.</p>}
      </>}
    </section>
  );
}
