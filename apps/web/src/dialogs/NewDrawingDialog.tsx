import { useMemo, useState } from 'react';
import { SIZE_PRESETS, MAX_CANVAS } from '@pp/core';
import { MC_TEMPLATES } from '@pp/mc';
import { Modal } from './Modal';
import { useLibrary } from '../store/library';
import { Icon } from '../components/Icon';
import { IsoTileField } from '../components/IsoTileField';

export type NewDrawingSpec =
  | { kind: 'blank'; name: string; width: number; height: number; isoTile?: number }
  | { kind: 'mc'; name: string; templateId: string; /** Multiple of the normal size. */ scale: number }
  | { kind: 'copy'; name: string; drawingId: string };

type Tab = 'blank' | 'mc' | 'mine';

/** New drawing: a blank canvas, a Minecraft template (with UV guides), or a copy of one of your templates. */
export function NewDrawingDialog({ onCreate, onClose }: { onCreate: (spec: NewDrawingSpec) => void; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('blank');
  const [name, setName] = useState('Untitled');
  const [w, setW] = useState(8);
  const [h, setH] = useState(8);
  const [iso, setIso] = useState(false);
  const [isoTile, setIsoTile] = useState(32);
  const [mc, setMc] = useState(MC_TEMPLATES[0].id);
  const [mcScale, setMcScale] = useState(1);
  const mcTemplate = MC_TEMPLATES.find((t) => t.id === mc)!;
  const all = useLibrary((s) => s.drawings);
  const templates = useMemo(() => all.filter((d) => d.template), [all]);
  const projects = useLibrary((s) => s.projects);
  const [mine, setMine] = useState<string>('');
  const groups = [...new Set(SIZE_PRESETS.filter((p) => p.group !== 'Minecraft').map((p) => p.group))];
  const mcGroups = [...new Set(MC_TEMPLATES.map((t) => t.group))];
  const clamp = (n: number) => Math.max(1, Math.min(MAX_CANVAS, Math.round(n) || 1));
  const nm = name.trim() || 'Untitled';
  const chosen = templates.find((t) => t.id === mine);
  const spec: NewDrawingSpec | null = tab === 'blank' ? { kind: 'blank', name: nm, width: w, height: h, isoTile: iso ? isoTile : undefined }
    : tab === 'mc' ? { kind: 'mc', name: nm, templateId: mc, scale: mcScale }
    : chosen ? { kind: 'copy', name: nm, drawingId: chosen.id } : null;
  const create = () => spec && onCreate(spec);
  const pickName = (n: string) => { if (name === 'Untitled' || name === lastAuto) { setName(n); setLastAuto(n); } };
  const [lastAuto, setLastAuto] = useState('');

  return (
    <Modal title="New drawing" onClose={onClose} wide
      footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={!spec} onClick={create}>Create</button></>}>
      <div className="tabs-row" role="tablist">
        <button role="tab" aria-selected={tab === 'blank'} className={tab === 'blank' ? 'active' : ''} onClick={() => setTab('blank')}>Blank</button>
        <button role="tab" aria-selected={tab === 'mc'} className={tab === 'mc' ? 'active' : ''} onClick={() => setTab('mc')}><Icon name="cube" size={15} /> Minecraft</button>
        <button role="tab" aria-selected={tab === 'mine'} className={tab === 'mine' ? 'active' : ''} onClick={() => setTab('mine')}><Icon name="template" size={15} /> My templates{templates.length ? ` (${templates.length})` : ''}</button>
      </div>
      <label className="field">Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} /></label>

      {tab === 'blank' && <>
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
                <button key={p.id} className={w === p.width && h === p.height ? 'active' : ''} onClick={() => { setW(p.width); setH(p.height); if (p.iso) { setIso(true); setIsoTile(p.iso); } }}>{p.name}</button>
              ))}
            </div>
          </div>
        ))}
        <label className="check"><input type="checkbox" checked={iso} onChange={(e) => setIso(e.target.checked)} /> Isometric grid</label>
        {iso && <IsoTileField value={isoTile} onChange={setIsoTile} />}
      </>}

      {tab === 'mc' && <>
        {mcGroups.map((g) => (
          <div key={g} className="preset-group">
            <div className="panel-sub">{g}</div>
            <div className="quick">
              {MC_TEMPLATES.filter((t) => t.group === g).map((t) => (
                <button key={t.id} className={mc === t.id ? 'active' : ''} onClick={() => { setMc(t.id); if (!(t.scales ?? [1]).includes(mcScale)) setMcScale(1); pickName(t.name); }} title={t.hint}>
                  {t.name} <small>{t.width}×{t.height}</small>
                </button>
              ))}
            </div>
          </div>
        ))}
        {mcTemplate.scales && <>
          <div className="panel-sub">Resolution</div>
          <div className="seg wrap" role="group" aria-label="Resolution">
            {mcTemplate.scales.map((k) => (
              <button key={k} className={mcScale === k ? 'active' : ''} aria-pressed={mcScale === k} onClick={() => setMcScale(k)}>{mcTemplate.width * k} × {mcTemplate.height * k}</button>
            ))}
          </div>
        </>}
        <p className="muted small">{mcTemplate.hint}{mcScale > 1 && ` ${mcTemplate.hdNote}`}{mcTemplate.model && ' It comes with a colour-coded UV guide layer (not exported) and a 3D preview.'}</p>
      </>}

      {tab === 'mine' && (templates.length ? (
        <div className="template-grid" role="listbox" aria-label="Your templates">
          {templates.map((t) => (
            <button key={t.id} role="option" aria-selected={mine === t.id} className={'template' + (mine === t.id ? ' active' : '')}
              onClick={() => { setMine(t.id); pickName(t.name); }}>
              <TemplateThumb blob={t.thumb} />
              <span>{t.name}</span>
              <span className="muted small">{t.width}×{t.height} · {projects.find((p) => p.id === t.projectId)?.name ?? ''}</span>
            </button>
          ))}
        </div>
      ) : <p className="muted">No templates yet. In the project list, use “Use as template” on any drawing to start new drawings from it.</p>)}
    </Modal>
  );
}

function TemplateThumb({ blob }: { blob?: Blob }) {
  const [url] = useState(() => (blob ? URL.createObjectURL(blob) : ''));
  return url ? <img src={url} alt="" className="pixelated" /> : <span className="thumb-empty" />;
}
