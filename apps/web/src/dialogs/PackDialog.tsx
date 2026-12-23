import { useEffect, useMemo, useState } from 'react';
import { flatten, renderFrames, MAX_CANVAS } from '@pp/core';
import {
  MC_VERSIONS, DEFAULT_VERSION, formatLabel, parseFormat, splitPaths, validPaths, COMMON_PATHS, buildResourcePack, listPackTextures, textureFrames,
  drawingFromFrames, FoundTexture, PackTexture,
} from '@pp/mc';
import { Modal } from './Modal';
import { useLibrary, setProjectSettings, loadDrawingDoc, createDrawing, ProjectRec, PackSettings } from '../store/library';
import { saveFile, openFile, ZIP_TYPE, PACK_TYPES } from '../io/files';
import { toast } from '../editor/state';
import { Icon } from '../components/Icon';
import { CapeNote, CapeUse, capeSized } from '../components/CapeUse';

/**
 * A project's resource pack: Minecraft version, description, icon and which drawing becomes which
 * texture. Settings are shared with the project's members. Building reads every mapped drawing
 * (from the server if this device hasn't downloaded it) and saves a .zip ready for the
 * resourcepacks folder.
 */
export function PackDialog({ project, canEdit, onClose }: { project: ProjectRec; canEdit: boolean; onClose: () => void }) {
  const all = useLibrary((s) => s.drawings);
  const drawings = useMemo(() => all.filter((d) => d.projectId === project.id).sort((a, b) => a.name.localeCompare(b.name)), [all, project.id]);
  const live = useLibrary((s) => s.projects.find((p) => p.id === project.id)) ?? project;
  // edited here first, so a quick "Build" right after a change uses it; saved to the project in the background
  const [pack, setPack] = useState<PackSettings>(live.settings?.pack ?? {});
  const stored = live.settings?.pack;
  useEffect(() => { if (stored) setPack(stored); }, [stored]);
  const paths = pack.paths ?? {};
  const versionId = pack.version ?? DEFAULT_VERSION.id;
  const [customFormat, setCustomFormat] = useState(pack.format ?? '');
  const [description, setDescription] = useState(pack.description ?? live.name);
  const [importing, setImporting] = useState<FoundTexture[] | null>(null);
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState<{ files: string[]; warnings: string[] } | null>(null);
  const [onlyMapped, setOnlyMapped] = useState(false);
  const [extraPaths, setExtraPaths] = useState<string[]>([]);

  const update = (f: (p: PackSettings) => PackSettings) => {
    if (!canEdit) return;
    const next = f({ ...pack });
    setPack(next);
    return setProjectSettings(project.id, (s) => ({ ...s, pack: next }));
  };
  const format: [number, number] | null = versionId === 'custom' ? parseFormat(customFormat) : MC_VERSIONS.find((v) => v.id === versionId)?.format ?? DEFAULT_VERSION.format;
  // members who can only view choose for their own download; it isn't saved
  const [ownSkip, setOwnSkip] = useState<string[] | null>(null);
  const skip = new Set(ownSkip ?? pack.skip ?? []);
  const withPath = drawings.filter((d) => paths[d.id]);
  const chosen = withPath.filter((d) => !skip.has(d.id));
  const choose = (ids: string[], on: boolean) => {
    const next = withPath.map((d) => d.id).filter((id) => (ids.includes(id) ? !on : skip.has(id)));
    if (canEdit) void update((s) => ({ ...s, skip: next })); else setOwnSkip(next);
  };
  const suggestions = useMemo(() => [...new Set([...extraPaths, ...COMMON_PATHS])], [extraPaths]);

  const setPath = (id: string, p: string) => update((s) => {
    const next = { ...(s.paths ?? {}) };
    if (p) next[id] = p; else delete next[id];
    // a new path means the drawing should be in the pack
    return { ...s, paths: next, skip: (s.skip ?? []).filter((x) => x !== id) };
  });

  const build = async () => {
    if (!format) return toast('Enter the pack format number, like 46 or 97.1', 'error');
    setBusy('Building…'); setResult(null);
    try {
      const textures: PackTexture[] = [];
      const missing: string[] = [];
      for (const d of chosen) {
        const doc = await loadDrawingDoc(d.id);
        if (!doc) { missing.push(d.name); continue; }
        const frames = renderFrames(doc);
        for (const path of splitPaths(paths[d.id])) textures.push({ path, frames: frames.map((f) => f.raster), durations: frames.map((f) => f.duration) });
      }
      let icon = null;
      if (pack.iconId) {
        const doc = await loadDrawingDoc(pack.iconId);
        const f = doc?.frames()[0];
        if (doc && f) icon = flatten(doc, f.id);
      }
      const out = buildResourcePack({ description: description || live.name, format, icon, textures });
      const warnings = [...missing.map((n) => `“${n}” couldn’t be read (not on this device and the server is unreachable).`), ...out.warnings];
      await saveFile(new Blob([out.zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), `${live.name.replace(/[^\w .-]+/g, '_')}.zip`, ZIP_TYPE);
      setResult({ files: out.files, warnings });
    } catch (e) {
      toast('Building the pack failed: ' + (e as Error).message, 'error');
    } finally {
      setBusy('');
    }
  };

  const pickImport = async () => {
    const f = await openFile(PACK_TYPES);
    if (!f) return;
    setBusy(`Reading ${f.name}…`);
    await new Promise((r) => setTimeout(r, 30)); // let the message paint before unzipping
    try {
      const found = listPackTextures(new Uint8Array(await f.file.arrayBuffer()));
      if (!found.length) toast('No textures found in that file', 'error');
      else { setImporting(found); setExtraPaths(found.map((t) => t.path)); }
    } catch {
      toast('That isn’t a zip or .jar file', 'error');
    } finally {
      setBusy('');
    }
  };

  return (
    <Modal title={`Resource pack · ${live.name}`} onClose={onClose} wide
      footer={<>
        {busy && <span className="muted small">{busy}</span>}
        <button onClick={onClose}>Close</button>
        <button className="primary" disabled={!!busy || !chosen.length || !format} onClick={build}><Icon name="download" size={15} /> Build pack (.zip)</button>
      </>}>
      {importing ? (
        <ImportTextures found={importing} projectId={project.id} existing={new Set(Object.values(paths).flatMap(splitPaths))}
          onDone={async (made) => {
            setImporting(null);
            if (made.length) {
              await update((s) => ({ ...s, paths: { ...(s.paths ?? {}), ...Object.fromEntries(made) } }));
              toast(`Imported ${made.length} texture${made.length > 1 ? 's' : ''}`);
            }
          }} />
      ) : <>
        <fieldset className="plain pack-settings" disabled={!canEdit}>
          <label className="field">Minecraft version
            <select value={versionId} onChange={(e) => update((s) => ({ ...s, version: e.target.value }))}>
              {MC_VERSIONS.map((v) => <option key={v.id} value={v.id}>Java {v.label} (format {formatLabel(v.format)})</option>)}
              <option value="custom">Other (enter the format)…</option>
            </select>
          </label>
          {versionId === 'custom' && (
            <label className="field">Pack format
              <input value={customFormat} placeholder="e.g. 46 or 97.1" onChange={(e) => setCustomFormat(e.target.value)}
                onBlur={() => update((s) => ({ ...s, format: customFormat }))} aria-invalid={!format} />
            </label>
          )}
          <label className="field grow">Description
            <input value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} onBlur={() => update((s) => ({ ...s, description }))} />
          </label>
          <label className="field">Pack icon
            <select value={pack.iconId ?? ''} onChange={(e) => update((s) => ({ ...s, iconId: e.target.value || null }))}>
              <option value="">None</option>
              {drawings.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
        </fieldset>
        <p className="muted small">If the game says the pack is for a newer or older version, pick “Other” and enter the format number for your version.</p>

        <div className="row">
          <h3 className="grow">Textures <span className="muted small">({chosen.length} of {drawings.length} drawings in the pack)</span></h3>
          <label className="check small"><input type="checkbox" checked={onlyMapped} onChange={(e) => setOnlyMapped(e.target.checked)} /> Only those with a path</label>
          {canEdit && <button onClick={pickImport} disabled={!!busy}>Import from a pack or .jar…</button>}
        </div>
        <datalist id="pack-paths">{suggestions.map((p) => <option key={p} value={p} />)}</datalist>
        {withPath.length > 0 && (
          <label className="check small pack-all">
            <input type="checkbox" checked={chosen.length === withPath.length} ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < withPath.length; }}
              onChange={(e) => choose(withPath.map((d) => d.id), e.target.checked)} /> Include all drawings that have a path
          </label>
        )}
        <div className="pack-list" data-testid="pack-list">
          {drawings.filter((d) => !onlyMapped || paths[d.id]).map((d) => (
            <PathRow key={d.id} name={d.name} size={`${d.width}×${d.height}`} thumb={d.thumb} value={paths[d.id] ?? ''} disabled={!canEdit} onChange={(p) => setPath(d.id, p)}
              cape={capeSized(d)} included={!!paths[d.id] && !skip.has(d.id)} onInclude={(on) => choose([d.id], on)} />
          ))}
          {!drawings.length && <p className="muted">This project has no drawings yet.</p>}
        </div>
        <CapeNote paths={chosen.flatMap((d) => splitPaths(paths[d.id]))} />
        {result && (
          <div className={'pack-result' + (result.warnings.length ? ' warn' : '')} role="status">
            <strong>Pack saved with {result.files.length} files.</strong> Put the .zip in Minecraft’s <code>resourcepacks</code> folder.
            {result.warnings.length > 0 && <ul>{result.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
            <details><summary>Files</summary><ul className="mono small">{result.files.map((f) => <li key={f}>{f}</li>)}</ul></details>
          </div>
        )}
      </>}
    </Modal>
  );
}

function PathRow({ name, size, thumb, value, disabled, onChange, cape, included, onInclude }: {
  name: string; size: string; thumb?: Blob; value: string; disabled: boolean; onChange: (p: string) => void;
  /** Offer the cape and elytra choices. */ cape: boolean; included: boolean; onInclude: (on: boolean) => void;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!thumb) return;
    const u = URL.createObjectURL(thumb);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [thumb]);
  const ok = validPaths(v);
  const commit = () => { const next = splitPaths(v).join(' '); if (ok && next !== value) onChange(next); };
  return (
    <div className="pack-row">
      <input type="checkbox" checked={included} disabled={!value} aria-label={`Include ${name}`} title={value ? 'Include in the pack' : 'Enter a texture path first'} onChange={(e) => onInclude(e.target.checked)} />
      {url ? <img src={url} alt="" className="pixelated" /> : <span className="thumb-empty" />}
      <span className="grow">{name} <span className="muted small">{size}</span></span>
      {cape && <CapeUse value={value} disabled={disabled} label={`Use ${name} as`} onChange={onChange} />}
      <input list="pack-paths" value={v} placeholder="not in the pack" disabled={disabled} spellCheck={false} aria-label={`Texture path for ${name}`} aria-invalid={!ok}
        onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
    </div>
  );
}

/** Pick textures from a pack or the game .jar to bring in as drawings (animated ones keep their frames). */
function ImportTextures({ found, projectId, existing, onDone }: {
  found: FoundTexture[]; projectId: string; existing: Set<string>; onDone: (made: [string, string][]) => void;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const shown = found.filter((t) => t.path.includes(q.trim().toLowerCase())).slice(0, 400);
  const go = async () => {
    setBusy(true);
    const made: [string, string][] = [];
    for (const t of found.filter((x) => sel.has(x.path))) {
      try {
        const tex = textureFrames(t);
        const { width, height } = tex.frames[0];
        if (width > MAX_CANVAS || height > MAX_CANVAS) { toast(`${t.path} is larger than ${MAX_CANVAS} pixels; skipped`, 'error'); continue; }
        const name = t.path.split('/').pop()!.replace(/^[^:]*:/, '');
        const rec = await createDrawing(projectId, null, name, (doc) => drawingFromFrames(tex.frames, tex.durations, doc, name));
        made.push([rec.id, t.path]);
      } catch {
        toast(`Couldn’t read ${t.path}`, 'error');
      }
    }
    onDone(made);
  };
  return (
    <div className="stack">
      <p>{found.length} textures found. Choose the ones to bring in as drawings; each is linked to its path so the pack replaces it.</p>
      <div className="row">
        <input className="grow" placeholder="Search, e.g. block/stone or sword" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search textures" autoFocus />
        <span className="muted small">{sel.size} selected</span>
      </div>
      <div className="import-list" role="listbox" aria-multiselectable="true" aria-label="Textures">
        {shown.map((t) => (
          <label key={t.path} className="check">
            <input type="checkbox" checked={sel.has(t.path)} onChange={(e) => {
              const n = new Set(sel);
              if (e.target.checked) n.add(t.path); else n.delete(t.path);
              setSel(n);
            }} />
            <span className="mono">{t.path}</span>{t.mcmeta ? <span className="badge small">animated</span> : null}{existing.has(t.path) ? <span className="muted small">already in the pack</span> : null}
          </label>
        ))}
        {shown.length === 400 && <p className="muted small">Showing the first 400 matches; search to narrow the list.</p>}
      </div>
      <div className="row">
        <button onClick={() => onDone([])}>Back</button>
        <button className="primary" disabled={!sel.size || busy} onClick={go}>{busy ? 'Importing…' : `Import ${sel.size || ''} as drawings`}</button>
      </div>
    </div>
  );
}
