import { api, ApiError } from '../net/api';
import {
  db, setMetaSink, setThumbUploader, useLibrary, MetaOp, ProjectRec, FolderRec, DrawingRec, Role, docName,
  pendingDocDrawings, currentNamespace,
  ProjectSettings,
} from '../store/library';
import { useSession } from '../store/session';
import { toast } from '../editor/state';

interface ServerLibrary {
  projects: { id: string; name: string; ownerId: string; ownerName: string; role: Role; updatedAt: number; settings: ProjectSettings | null }[];
  folders: { id: string; projectId: string; parentId: string | null; name: string; updatedAt: number }[];
  drawings: { id: string; projectId: string; folderId: string | null; name: string; width: number; height: number; updatedAt: number; hasThumb: number; template: number }[];
}

let flushing: Promise<void> | null = null;

/** Send queued project/folder/drawing changes to the server, in order. Stops quietly when offline. */
export function flushMeta(): Promise<void> {
  flushing ??= (async () => {
    try {
      const d = await db();
      for (;;) {
        const [op] = (await d.getAll('outbox', undefined, 1)) as MetaOp[];
        if (!op) break;
        try {
          await api(op.method, op.path, op.body);
          useSession.getState().setOnline(true);
        } catch (e) {
          const err = e as ApiError;
          if (err.offline) { useSession.getState().setOnline(false); return; }
          if (err.status === 401) { useSession.getState().sessionLost(); return; }
          if (err.status === 429) return; // try again later
          // the server refused this change for good (e.g. permissions): drop it so the queue moves on
          toast(`Not saved to the server: ${err.message}`, 'error');
        }
        await d.delete('outbox', op.id!);
      }
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

/** Counts changes made on this device, to notice one made while the library is being fetched. */
let changes = 0;

async function enqueue(op: Omit<MetaOp, 'time'>) {
  changes++;
  await (await db()).add('outbox', { ...op, time: Date.now() });
  void flushMeta();
}

let pulling: Promise<void> | null = null;
let afterPull: (() => void) | null = null;

/** Mirror the server's view of the user's projects into the local library. */
export function pullLibrary(): Promise<void> {
  pulling ??= (async () => {
    const ns = currentNamespace();
    try {
      // a list fetched before a change made here would put the old value back: fetch it again
      for (let tries = 0; tries < 5; tries++) {
        const seen = changes;
        await flushMeta();
        const lib = await api<ServerLibrary>('GET', '/api/library');
        if (ns !== currentNamespace()) return;
        useSession.getState().setOnline(true);
        if (changes !== seen) continue;
        await merge(lib);
        if (changes === seen) break;
      }
      await useLibrary.getState().refresh();
      useLibrary.setState({ pulled: true });
      afterPull?.();
    } catch (e) {
      const err = e as ApiError;
      if (err.offline) useSession.getState().setOnline(false);
      else if (err.status === 401) useSession.getState().sessionLost();
    } finally {
      pulling = null;
    }
  })();
  return pulling;
}

async function merge(lib: ServerLibrary) {
  const d = await db();
  const pendingPaths = ((await d.getAll('outbox')) as MetaOp[]).map((o) => o.path);
  const pendingDocs = new Set(await pendingDocDrawings());
  const pending = (id: string) => pendingPaths.some((p) => p.endsWith('/' + id));

  const localProjects = (await d.getAll('projects')) as ProjectRec[];
  const serverProjects = new Map(lib.projects.map((p) => [p.id, p]));
  for (const p of localProjects) {
    if (p.localOnly || serverProjects.has(p.id) || pending(p.id)) continue;
    // gone from the server (deleted, or we were removed): drop the local copy
    for (const dr of (await d.getAllFromIndex('drawings', 'project', p.id)) as DrawingRec[]) await dropDrawing(dr.id);
    for (const f of (await d.getAllFromIndex('folders', 'project', p.id)) as FolderRec[]) await d.delete('folders', f.id);
    await d.delete('projects', p.id);
  }
  for (const sp of lib.projects) {
    const cur = localProjects.find((p) => p.id === sp.id);
    await d.put('projects', {
      ...(cur ?? { createdAt: sp.updatedAt }), id: sp.id, name: pending(sp.id) && cur ? cur.name : sp.name,
      updatedAt: Math.max(cur?.updatedAt ?? 0, sp.updatedAt), localOnly: false, role: sp.role, ownerName: sp.ownerName,
      settings: pendingPaths.includes(`/api/projects/${sp.id}/settings`) && cur ? cur.settings : sp.settings ?? undefined,
    } satisfies ProjectRec);
  }

  const syncedIds = new Set(lib.projects.map((p) => p.id));
  const serverFolders = new Map(lib.folders.map((f) => [f.id, f]));
  for (const f of (await d.getAll('folders')) as FolderRec[])
    if (syncedIds.has(f.projectId) && !serverFolders.has(f.id) && !pending(f.id)) await d.delete('folders', f.id);
  for (const f of lib.folders) if (!pending(f.id)) await d.put('folders', { id: f.id, projectId: f.projectId, parentId: f.parentId, name: f.name });

  const serverDrawings = new Map(lib.drawings.map((x) => [x.id, x]));
  for (const r of (await d.getAll('drawings')) as DrawingRec[])
    if (syncedIds.has(r.projectId) && !serverDrawings.has(r.id) && !pending(r.id) && !pendingDocs.has(r.id)) await dropDrawing(r.id);
  for (const s of lib.drawings) {
    const cur = (await d.get('drawings', s.id)) as DrawingRec | undefined;
    if (cur && pending(s.id)) continue;
    const rec: DrawingRec = {
      ...(cur ?? {}), id: s.id, projectId: s.projectId, folderId: s.folderId, name: s.name, width: s.width, height: s.height,
      updatedAt: Math.max(cur?.updatedAt ?? 0, s.updatedAt), template: !!s.template,
    };
    if (s.hasThumb && (cur?.thumbAt ?? 0) < s.updatedAt) {
      try {
        const res = await fetch(`/api/drawings/${s.id}/thumb`, { credentials: 'same-origin' });
        if (res.ok) { rec.thumb = await res.blob(); rec.thumbAt = s.updatedAt; }
      } catch { /* keep the old thumbnail */ }
    }
    await d.put('drawings', rec);
  }
}

async function dropDrawing(id: string) {
  const d = await db();
  await d.delete('drawings', id);
  await d.delete('history', id);
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(docName(id));
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

const thumbTimers = new Map<string, number>();
function uploadThumb(id: string, png: Blob) {
  clearTimeout(thumbTimers.get(id));
  thumbTimers.set(id, window.setTimeout(() => {
    thumbTimers.delete(id);
    api('PUT', `/api/drawings/${id}/thumb`, png).catch(() => undefined);
  }, 3000));
}

/** Start syncing metadata for the signed-in user. Returns a stop function. */
export function startMetaSync(onPulled?: () => void): () => void {
  afterPull = onPulled ?? null;
  setMetaSink((op) => void enqueue(op));
  setThumbUploader(uploadThumb);
  const onOnline = () => { void pullLibrary(); };
  const onOffline = () => useSession.getState().setOnline(false);
  const onVisible = () => { if (document.visibilityState === 'visible') void pullLibrary(); };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisible);
  const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void pullLibrary(); }, 60_000);
  void pullLibrary();
  return () => {
    setMetaSink(null);
    setThumbUploader(null);
    afterPull = null;
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    document.removeEventListener('visibilitychange', onVisible);
    clearInterval(timer);
  };
}
