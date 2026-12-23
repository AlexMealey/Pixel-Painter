import { useEffect, useMemo, useState } from 'react';
import { Drawing, defaultGuide } from '@pp/core';
import {
  useLibrary, createProject, renameProject, deleteProject, createFolder, renameFolder, deleteFolder,
  createDrawing, deleteDrawing, moveDrawing, importPxpAsDrawing, setFileHandle, DrawingRec, updateDrawingRec, renameDrawing, cleanName,
  ProjectRec, guestProjects, copyGuestProject, uploadProject, loadDrawingDoc, createFromDrawing,
} from '../store/library';
import { createFromTemplate, templateById } from '@pp/mc';
import { NewDrawingDialog, NewDrawingSpec } from '../dialogs/NewDrawingDialog';
import { PackDialog } from '../dialogs/PackDialog';
import { navigate } from '../router';
import { useSession } from '../store/session';
import { AccountDialog } from '../dialogs/AccountDialog';
import { Modal } from '../dialogs/Modal';
import { ShareDialog } from '../dialogs/ShareDialog';
import { SettingsDialog } from '../dialogs/MiscDialogs';
import { openFile, DRAWING_TYPES, baseName } from '../io/files';
import { flushDrawingOutbox } from '../sync/docSync';
import { InstallButton } from '../components/Install';
import { toast } from '../editor/state';
import { Icon } from '../components/Icon';

function Thumb({ rec }: { rec: DrawingRec }) {
  const url = useMemo(() => (rec.thumb ? URL.createObjectURL(rec.thumb) : ''), [rec.thumb]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return <div className="thumb">{url ? <img src={url} alt="" /> : <span className="muted">empty</span>}</div>;
}

let creatingFirst = false;

function NewProjectDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (name: string, localOnly: boolean) => void }) {
  const [name, setName] = useState('');
  const [localOnly, setLocalOnly] = useState(false);
  return (
    <Modal title="New project" onClose={onClose} footer={<>
      <button onClick={onClose}>Cancel</button>
      <button className="primary" disabled={!name.trim()} onClick={() => onCreate(name.trim(), localOnly)}>Create</button>
    </>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onCreate(name.trim(), localOnly); }}>
        <label className="field">Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></label>
        <label className="check"><input type="checkbox" checked={localOnly} onChange={(e) => setLocalOnly(e.target.checked)} /> Keep on this device only (not uploaded or shared)</label>
      </form>
    </Modal>
  );
}

function GuestImports() {
  const [list, setList] = useState<ProjectRec[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { guestProjects().then(setList); }, []);
  if (!list.length) return null;
  return (
    <div className="guest-imports">
      <div className="panel-title">Guest projects on this device</div>
      <p className="muted small">Kept separately from your account. Copy one in to sync it.</p>
      <ul>
        {list.map((p) => (
          <li key={p.id}>
            <span>{p.name}</span>
            <button className="link" disabled={!!busy} onClick={async () => {
              setBusy(p.id);
              try { await copyGuestProject(p.id); toast(`Copied “${p.name}” into your account`); } finally { setBusy(null); }
            }}>{busy === p.id ? 'Copying…' : 'Copy in'}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ProjectBrowser() {
  const { projects, folders, drawings, loaded, refresh } = useLibrary();
  const [projectId, setProjectId] = useState<string | null>(() => localStorage.getItem('pp-last-project'));
  const [folderId, setFolderId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'new' | 'settings' | 'account' | 'project' | 'share' | 'pack' | null>(null);
  const { status, user, online } = useSession();
  const pulled = useLibrary((s) => s.pulled);
  const signedIn = status === 'user';

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (!loaded) return;
    if (!projects.length) {
      // signed in: only once we know the account has no projects yet (avoids a duplicate per device)
      if (!creatingFirst && (!signedIn || pulled)) { creatingFirst = true; createProject('My first project').then((p) => { creatingFirst = false; setProjectId(p.id); }); }
      return;
    }
    if (!projectId || !projects.some((p) => p.id === projectId)) setProjectId(projects[0].id);
  }, [loaded, projects, projectId, signedIn, pulled]);
  useEffect(() => { if (projectId) localStorage.setItem('pp-last-project', projectId); setFolderId(null); }, [projectId]);

  const project = projects.find((p) => p.id === projectId);
  const canEdit = !project || project.role !== 'viewer';
  const isOwner = !project || !project.role || project.role === 'owner';
  const pFolders = folders.filter((f) => f.projectId === projectId);
  const crumbs: { id: string | null; name: string }[] = [];
  for (let f = pFolders.find((x) => x.id === folderId); f; f = pFolders.find((x) => x.id === f!.parentId)) crumbs.unshift({ id: f.id, name: f.name });
  crumbs.unshift({ id: null, name: project?.name ?? '' });
  const subFolders = pFolders.filter((f) => f.parentId === folderId).sort((a, b) => a.name.localeCompare(b.name));
  const items = drawings.filter((d) => d.projectId === projectId && d.folderId === folderId).sort((a, b) => b.updatedAt - a.updatedAt);

  const newDrawing = async (spec: NewDrawingSpec) => {
    if (!projectId) return;
    let rec: DrawingRec;
    if (spec.kind === 'blank') rec = await createDrawing(projectId, folderId, spec.name, (doc) => Drawing.create({
      width: spec.width, height: spec.height, name: spec.name,
      iso: spec.isoTile ? defaultGuide(spec.width, spec.height, spec.isoTile) : undefined,
    }, doc));
    else if (spec.kind === 'mc') rec = await createDrawing(projectId, folderId, spec.name, (doc) => createFromTemplate(templateById(spec.templateId)!, doc, spec.name, spec.scale));
    else {
      const src = await loadDrawingDoc(spec.drawingId);
      if (!src) return toast('That template isn’t on this device yet. Open it once while online.', 'error');
      rec = await createFromDrawing(projectId, folderId, spec.name, src);
    }
    navigate(`/app/d/${rec.id}`);
  };

  const rename = async (d: DrawingRec) => {
    const name = cleanName(prompt('Rename drawing', d.name));
    if (!name) return;
    if (!(await renameDrawing(d.id, name))) return toast('This drawing hasn’t been downloaded to this device yet. Connect to the internet to rename it.', 'error');
    void flushDrawingOutbox(d.id);
  };

  const openPxp = async () => {
    if (!projectId) return;
    const f = await openFile(DRAWING_TYPES);
    if (!f) return;
    try {
      const rec = await importPxpAsDrawing(projectId, folderId, new Uint8Array(await f.file.arrayBuffer()), baseName(f.name));
      if (f.handle && f.name.endsWith('.pxp')) await setFileHandle(rec.id, f.handle);
      navigate(`/app/d/${rec.id}`);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  return (
    <div className="browser">
      <header className="browser-header">
        <img src="/icons/icon.svg" alt="" className="logo" />
        <strong>Pixel Painter</strong>
        {signedIn
          ? <span className={'badge' + (online ? '' : ' warn')} title={online ? 'Connected: changes sync to the server' : 'Offline: changes are kept on this device and sync when you reconnect'}>
              <Icon name={online ? 'cloud' : 'cloudOff'} size={14} /> {online ? 'Synced' : 'Offline'}
            </span>
          : <span className="badge" title="Guest mode works offline and keeps everything on this device">Guest · offline</span>}
        <span className="spacer" />
        <InstallButton />
        <button className="icon-btn" title="Settings" aria-label="Settings" onClick={() => setDialog('settings')}><Icon name="gear" /></button>
        {signedIn ? (
          <>
            {user?.isAdmin && <button onClick={() => navigate('/admin')}><Icon name="shield" size={16} /> Admin</button>}
            <button onClick={() => setDialog('account')} title="Account and security"><Icon name="user" size={16} /> {user?.username}</button>
            <button onClick={async () => { await useSession.getState().signOut(); navigate('/'); }}>Sign out</button>
          </>
        ) : (
          <button onClick={async () => { await useSession.getState().signOut(); navigate('/'); }}>Sign in…</button>
        )}
      </header>
      <div className="browser-body">
        <aside className="project-list">
          <div className="panel-title">Projects <button onClick={async () => {
            if (signedIn) return setDialog('project');
            const n = prompt('Project name'); if (n) setProjectId((await createProject(n)).id);
          }}>+ New</button></div>
          <ul>
            {projects.map((p) => (
              <li key={p.id} className={p.id === projectId ? 'active' : ''}>
                <button className="link" onClick={() => setProjectId(p.id)}>{p.name}</button>
                {signedIn && <span className="muted" title={p.localOnly ? 'On this device only' : p.role === 'owner' ? 'Synced' : `Shared by ${p.ownerName} · ${p.role}`}>
                  <Icon name={p.localOnly ? 'device' : p.role === 'owner' ? 'cloud' : 'user'} size={14} />
                </span>}
                <span className="muted small">{drawings.filter((d) => d.projectId === p.id).length}</span>
              </li>
            ))}
          </ul>
          {signedIn ? <GuestImports /> : <p className="muted small guest-note">Guest projects live only in this browser. Use <em>Save to file</em> in the editor to keep copies on your device.</p>}
        </aside>
        <main className="project-main">
          {!project && loaded && signedIn && !pulled && <div className="empty-state muted">{online ? 'Loading your projects…' : 'You’re offline and this device has no copy of your projects yet.'}</div>}
          {project && (
            <>
              <div className="project-bar">
                <nav className="crumbs">
                  {crumbs.map((c, i) => (
                    <span key={c.id ?? 'root'}>{i > 0 && ' / '}<button className="link" onClick={() => setFolderId(c.id)}>{c.name}</button></span>
                  ))}
                </nav>
                {signedIn && project.role && project.role !== 'owner' && <span className="badge small">{project.role} · shared by {project.ownerName}</span>}
                <span className="spacer" />
                {signedIn && !project.localOnly && <button onClick={() => setDialog('share')} title="People in this project"><Icon name="users" size={16} /> People</button>}
                {canEdit && <>
                  <button className="primary" onClick={() => setDialog('new')}>+ New drawing</button>
                  <button onClick={() => { const n = prompt('Folder name'); if (n) createFolder(project.id, folderId, n); }}>+ Folder</button>
                  <button onClick={openPxp} title="Open a .pxp or Aseprite file as a new drawing">Open file…</button>
                </>}
                <button onClick={() => setDialog('pack')} title="Build a Minecraft resource pack from this project"><Icon name="cube" size={16} /> Resource pack</button>
                <details className="more">
                  <summary>Project ▾</summary>
                  <div className="more-menu">
                    {isOwner && <button onClick={() => { const n = prompt('Rename project', project.name); if (n) renameProject(project.id, n); }}>Rename project</button>}
                    {signedIn && project.localOnly && <button onClick={async () => {
                      if (!confirm(`Upload "${project.name}" to your account? It will sync to your other devices.`)) return;
                      await uploadProject(project.id);
                      toast('Uploading project…');
                    }}>Upload to my account</button>}
                    {isOwner && <button className="danger" onClick={() => confirm(project.localOnly || !signedIn
                      ? `Delete project "${project.name}" and all its drawings from this device?`
                      : `Delete project "${project.name}" and all its drawings for everyone? This can’t be undone.`) && deleteProject(project.id)}>Delete project</button>}
                  </div>
                </details>
              </div>
              <div className="grid">
                {subFolders.map((f) => (
                  <div key={f.id} className="card folder" onDoubleClick={() => setFolderId(f.id)}>
                    <button className="card-main" onClick={() => setFolderId(f.id)}><div className="thumb folder-icon"><Icon name="folder" size={56} /></div><span>{f.name}</span></button>
                    {canEdit && <div className="card-actions">
                      <button className="link small" onClick={() => { const n = prompt('Rename folder', f.name); if (n) renameFolder(f.id, n); }}>Rename</button>
                      <button className="link small danger" onClick={() => confirm(`Delete folder "${f.name}"? Its drawings move up a level.`) && deleteFolder(f.id)}>Delete</button>
                    </div>}
                  </div>
                ))}
                {items.map((d) => (
                  <div key={d.id} className="card">
                    <button className="card-main" onClick={() => navigate(`/app/d/${d.id}`)}>
                      <Thumb rec={d} />
                      <span>{d.name}</span>
                      <span className="muted small">{d.width} × {d.height}{d.template ? ' · template' : ''}</span>
                    </button>
                    {canEdit && <div className="card-actions">
                      <select value={d.folderId ?? ''} onChange={(e) => moveDrawing(d.id, e.target.value || null)} title="Move to folder" aria-label="Move to folder">
                        <option value="">(project root)</option>
                        {pFolders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                      </select>
                      <button className="link small" onClick={() => rename(d)}>Rename</button>
                      <button className="link small" aria-pressed={!!d.template} title="Offer this drawing in New drawing → My templates"
                        onClick={() => { void updateDrawingRec(d.id, { template: !d.template }); toast(d.template ? `“${d.name}” is no longer a template` : `“${d.name}” is now a template`); }}>
                        {d.template ? 'Unmark template' : 'Use as template'}
                      </button>
                      <button className="link small danger" onClick={() => confirm(project.localOnly || !signedIn ? `Delete "${d.name}" from this device?` : `Delete "${d.name}" for everyone in this project?`) && deleteDrawing(d.id)}>Delete</button>
                    </div>}
                  </div>
                ))}
                {!subFolders.length && !items.length && (
                  <div className="empty-state">
                    <p>No drawings here yet.</p>
                    {canEdit && <button className="primary" onClick={() => setDialog('new')}>Create your first drawing</button>}
                  </div>
                )}
              </div>
            </>
          )}
        </main>
      </div>
      {dialog === 'new' && <NewDrawingDialog onClose={() => setDialog(null)} onCreate={(spec) => { setDialog(null); void newDrawing(spec); }} />}
      {dialog === 'pack' && project && <PackDialog project={project} canEdit={canEdit} onClose={() => setDialog(null)} />}
      {dialog === 'settings' && <SettingsDialog onClose={() => setDialog(null)} />}
      {dialog === 'account' && <AccountDialog onClose={() => setDialog(null)} />}
      {dialog === 'share' && project && <ShareDialog project={project} canEdit={canEdit} onClose={() => setDialog(null)} />}
      {dialog === 'project' && <NewProjectDialog onClose={() => setDialog(null)} onCreate={async (n, localOnly) => { setDialog(null); setProjectId((await createProject(n, localOnly)).id); }} />}
    </div>
  );
}
