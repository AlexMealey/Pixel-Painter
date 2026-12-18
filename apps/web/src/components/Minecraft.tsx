import { useEffect, useMemo, useState } from 'react';
import { Drawing } from '@pp/core';
import { MC_TEMPLATES, modelById, modelFaces, drawingTemplate, validPath, COMMON_PATHS } from '@pp/mc';
import { useEditor } from '../editor/state';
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
export function MinecraftPanel({ drawing, drawingId, project, readOnly, onOpenPack, onOpen3d, onModel }: {
  drawing: Drawing; drawingId: string; project: ProjectRec | undefined; readOnly: boolean; onOpenPack: () => void;
  onOpen3d: () => void; /** Choose the 3D model: a template id, or '' for none. */ onModel: (template: string) => void;
}) {
  useStructure(drawing);
  const template = drawingTemplate(drawing);
  const path = project?.settings?.pack?.paths?.[drawingId] ?? '';
  const [open, setOpen] = useState(!!template || !!path);
  const [value, setValue] = useState(path);
  const { labels, outer, spin, mirror, view } = useMcView();
  useEffect(() => setValue(path), [path]);
  const valid = !value || validPath(value);
  const subject = subjectOf(drawing, path);
  const models = MC_TEMPLATES.filter((t) => t.model && t.width === drawing.width && t.height === drawing.height);
  // a template picked at another canvas size stays listed, so the menu shows what is in use
  if (template?.model && !models.includes(template)) models.push(template);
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
        <label className="field">3D model
          <select value={template?.model ? template.id : template?.block ? 'block' : ''} disabled={readOnly} onChange={(e) => onModel(e.target.value)}>
            <option value="">{path.startsWith('block/') ? 'Block (from the texture path)' : 'None'}</option>
            <option value="block">Block</option>
            {models.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        {subject && <>
          {view === '2d' && <>
            <ModelPreview drawing={drawing} subject={subject} />
            <button onClick={onOpen3d}><Icon name="cube" size={15} /> Open 3D view</button>
          </>}
          {subject === 'block' && project && <BlockSides projectId={project.id} drawingId={drawingId} />}
          <div className="row small wrap">
            {subject !== 'block' && view === '2d' && <label className="check"><input type="checkbox" checked={outer} onChange={(e) => useMcView.setState({ outer: e.target.checked, ...(!e.target.checked && { paintOn: 'body' }) })} /> Outer layer</label>}
            {subject !== 'block' && <label className="check"><input type="checkbox" checked={labels} onChange={(e) => useMcView.setState({ labels: e.target.checked })} /> Face labels</label>}
            {view === '2d' && <label className="check"><input type="checkbox" checked={spin} onChange={(e) => useMcView.setState({ spin: e.target.checked })} /> Spin</label>}
            {view === '2d' && <label className="check" title="Also paint the matching spot on the other side of the model"><input type="checkbox" checked={mirror} onChange={(e) => useMcView.setState({ mirror: e.target.checked })} /> Mirror on model</label>}
          </div>
        </>}
        {!subject && <p className="muted small"><Icon name="cube" size={13} /> Choose a 3D model to see and paint this drawing on it. Skins need a 64 × 64 canvas, or 64 × 32 for capes and creepers.</p>}
      </>}
    </section>
  );
}
