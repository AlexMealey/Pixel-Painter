import { openDB, IDBPDatabase } from 'idb';
import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import { Drawing, uid, readPxp, Palette, HistoryEntry, flatten, Raster, EditMeta } from '@pp/core';
import { create } from 'zustand';

/**
 * Local library in IndexedDB. Guests and each signed-in account get their own namespace, so guest
 * work stays separate from account data. For signed-in users this is also the offline cache of
 * synced projects; changes to synced projects are queued for the server (see sync/metaSync).
 */

export type Role = 'owner' | 'editor' | 'viewer';

export interface ProjectRec {
  id: string; name: string; createdAt: number; updatedAt: number;
  /** Never uploaded. Always true for guests. */
  localOnly: boolean;
  role?: Role;
  ownerName?: string;
}
export interface FolderRec { id: string; projectId: string; parentId: string | null; name: string }
export interface DrawingRec {
  id: string; projectId: string; folderId: string | null; name: string;
  width: number; height: number; updatedAt: number; thumb?: Blob;
  /** Server's updatedAt when we last fetched its thumbnail. */
  thumbAt?: number;
}
export interface PaletteRec extends Palette { projectId: string | null }

export interface MetaOp { id?: number; method: 'PUT' | 'DELETE'; path: string; body?: unknown; time: number }
export interface DocOutboxEntry { seq?: number; drawingId: string; meta: Omit<EditMeta, 'seq'>; update: Uint8Array }

interface Schema {
  projects: ProjectRec; folders: FolderRec; drawings: DrawingRec; palettes: PaletteRec;
  history: { undo: HistoryEntry[]; redo: HistoryEntry[] }; fileHandles: FileSystemFileHandle;
  outbox: MetaOp; docOutbox: DocOutboxEntry;
}

let namespace = 'guest';
let dbp: Promise<IDBPDatabase> | null = null;

export function setNamespace(ns: string) {
  if (ns === namespace && dbp) return;
  namespace = ns;
  dbp = null;
}
export const currentNamespace = () => namespace;

export function db(ns = namespace): Promise<IDBPDatabase> {
  const open = () => openDB(`pp-local-${ns}`, 2, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        d.createObjectStore('projects', { keyPath: 'id' });
        d.createObjectStore('folders', { keyPath: 'id' }).createIndex('project', 'projectId');
        d.createObjectStore('drawings', { keyPath: 'id' }).createIndex('project', 'projectId');
        d.createObjectStore('palettes', { keyPath: 'id' });
        d.createObjectStore('history');
        d.createObjectStore('fileHandles');
      }
      if (oldVersion < 2) {
        d.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
        d.createObjectStore('docOutbox', { keyPath: 'seq', autoIncrement: true }).createIndex('drawing', 'drawingId');
      }
    },
  });
  if (ns !== namespace) return open();
  if (!dbp) dbp = open();
  return dbp;
}

async function all<K extends keyof Schema>(store: K): Promise<Schema[K][]> {
  return (await db()).getAll(store);
}

interface LibraryState {
  projects: ProjectRec[];
  folders: FolderRec[];
  drawings: DrawingRec[];
  palettes: PaletteRec[];
  loaded: boolean;
  /** Signed in: the server's library has been fetched at least once this session. */
  pulled: boolean;
  refresh: () => Promise<void>;
}

export const useLibrary = create<LibraryState>((set) => ({
  projects: [], folders: [], drawings: [], palettes: [], loaded: false, pulled: false,
  refresh: async () => {
    const ns = namespace;
    const [projects, folders, drawings, palettes] = await Promise.all([all('projects'), all('folders'), all('drawings'), all('palettes')]);
    if (ns !== namespace) return; // switched account meanwhile
    projects.sort((a, b) => b.updatedAt - a.updatedAt);
    set({ projects, folders, drawings, palettes, loaded: true });
  },
}));

const refresh = () => useLibrary.getState().refresh();

// ---------------------------------------------------------------- server sink

type Sink = (op: Omit<MetaOp, 'time'>) => void;
let sink: Sink | null = null;
/** Set by the sync layer when signed in; receives changes to synced projects. */
export function setMetaSink(s: Sink | null) { sink = s; }

async function synced(projectId: string): Promise<boolean> {
  if (!sink) return false;
  const p = (await (await db()).get('projects', projectId)) as ProjectRec | undefined;
  return !!p && !p.localOnly;
}

const isGuest = () => namespace === 'guest';

// ---------------------------------------------------------------- projects & folders

export async function createProject(name: string, localOnly = isGuest()): Promise<ProjectRec> {
  const p: ProjectRec = { id: uid(), name, createdAt: Date.now(), updatedAt: Date.now(), localOnly: isGuest() || localOnly, role: 'owner' };
  await (await db()).put('projects', p);
  if (!p.localOnly) sink?.({ method: 'PUT', path: `/api/projects/${p.id}`, body: { name } });
  await refresh();
  return p;
}

export async function renameProject(id: string, name: string) {
  const d = await db();
  const p = (await d.get('projects', id)) as ProjectRec | undefined;
  if (!p) return;
  await d.put('projects', { ...p, name, updatedAt: Date.now() });
  if (!p.localOnly) sink?.({ method: 'PUT', path: `/api/projects/${id}`, body: { name } });
  await refresh();
}

/** Remove a project from this device (and, if `remote`, from the server too). */
export async function deleteProject(id: string, remote = true) {
  const d = await db();
  const p = (await d.get('projects', id)) as ProjectRec | undefined;
  for (const dr of (await d.getAllFromIndex('drawings', 'project', id)) as DrawingRec[]) await deleteDrawing(dr.id, false, false);
  for (const f of (await d.getAllFromIndex('folders', 'project', id)) as FolderRec[]) await d.delete('folders', f.id);
  await d.delete('projects', id);
  if (remote && p && !p.localOnly) sink?.({ method: 'DELETE', path: `/api/projects/${id}` });
  await refresh();
}

export async function setProjectLocalOnly(id: string, localOnly: boolean) {
  const d = await db();
  const p = (await d.get('projects', id)) as ProjectRec | undefined;
  if (p) await d.put('projects', { ...p, localOnly });
  await refresh();
}

export async function createFolder(projectId: string, parentId: string | null, name: string) {
  const f: FolderRec = { id: uid(), projectId, parentId, name };
  await (await db()).put('folders', f);
  if (await synced(projectId)) sink?.({ method: 'PUT', path: `/api/folders/${f.id}`, body: { projectId, parentId, name } });
  await refresh();
}

export async function renameFolder(id: string, name: string) {
  const d = await db();
  const f = (await d.get('folders', id)) as FolderRec | undefined;
  if (!f) return;
  await d.put('folders', { ...f, name });
  if (await synced(f.projectId)) sink?.({ method: 'PUT', path: `/api/folders/${id}`, body: { projectId: f.projectId, parentId: f.parentId, name } });
  await refresh();
}

/** Deleting a folder moves its drawings and sub-folders up to the parent (the server does the same). */
export async function deleteFolder(id: string) {
  const d = await db();
  const f = (await d.get('folders', id)) as FolderRec | undefined;
  if (!f) return;
  for (const dr of (await d.getAllFromIndex('drawings', 'project', f.projectId)) as DrawingRec[])
    if (dr.folderId === id) await d.put('drawings', { ...dr, folderId: f.parentId });
  for (const sub of (await d.getAllFromIndex('folders', 'project', f.projectId)) as FolderRec[])
    if (sub.parentId === id) await d.put('folders', { ...sub, parentId: f.parentId });
  await d.delete('folders', id);
  if (await synced(f.projectId)) sink?.({ method: 'DELETE', path: `/api/folders/${id}` });
  await refresh();
}

// ---------------------------------------------------------------- drawings

export const docName = (id: string, ns = namespace) => `pp-doc-${ns}-${id}`;

const drawingBody = (r: DrawingRec) => ({ projectId: r.projectId, folderId: r.folderId, name: r.name, width: r.width, height: r.height });

export async function createDrawing(projectId: string, folderId: string | null, name: string, init: (doc: Y.Doc) => Drawing, id = uid()): Promise<DrawingRec> {
  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(docName(id), doc);
  await persistence.whenSynced;
  const d = init(doc);
  if (d.name !== name) doc.transact(() => d.meta.set('name', name));
  const rec: DrawingRec = { id, projectId, folderId, name, width: d.width, height: d.height, updatedAt: Date.now() };
  await (await db()).put('drawings', rec);
  if (await synced(projectId)) {
    sink?.({ method: 'PUT', path: `/api/drawings/${id}`, body: drawingBody(rec) });
    // the initial content goes up through the document outbox like any other edit
    await queueDocUpdate(id, { changeId: 'create-' + id, tool: 'create', clientTime: Date.now(), offline: false }, Y.encodeStateAsUpdate(doc));
  }
  await touchProject(projectId);
  await persistence.destroy();
  await refresh();
  return rec;
}

export async function importPxpAsDrawing(projectId: string, folderId: string | null, bytes: Uint8Array, fallbackName: string) {
  return createDrawing(projectId, folderId, fallbackName, (doc) => readPxp(bytes, doc).drawing);
}

export interface OpenDrawing {
  rec: DrawingRec;
  project: ProjectRec | undefined;
  drawing: Drawing;
  close: () => Promise<void>;
}

export async function openDrawing(id: string): Promise<OpenDrawing | null> {
  const d = await db();
  const rec = (await d.get('drawings', id)) as DrawingRec | undefined;
  if (!rec) return null;
  const project = (await d.get('projects', rec.projectId)) as ProjectRec | undefined;
  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(docName(id), doc);
  await persistence.whenSynced;
  return { rec, project, drawing: new Drawing(doc), close: () => persistence.destroy() };
}

export async function updateDrawingRec(id: string, patch: Partial<DrawingRec>, push = true) {
  const d = await db();
  const rec = (await d.get('drawings', id)) as DrawingRec | undefined;
  if (!rec) return;
  const next = { ...rec, ...patch, updatedAt: Date.now() };
  await d.put('drawings', next);
  const meta = patch.name !== undefined || patch.folderId !== undefined || patch.width !== undefined || patch.height !== undefined;
  if (push && meta && (await synced(rec.projectId)))
    sink?.({ method: 'PUT', path: `/api/drawings/${id}`, body: drawingBody(next) });
  await touchProject(rec.projectId);
  await refresh();
}

let thumbUploader: ((id: string, png: Blob) => void) | null = null;
export function setThumbUploader(f: typeof thumbUploader) { thumbUploader = f; }

/** Store a small PNG thumbnail of the first frame for the project browser (and upload it for synced drawings). */
export async function saveThumbnail(id: string, drawing: Drawing) {
  const f = drawing.frames()[0];
  if (!f || !drawing.width) return;
  const flat: Raster = flatten(drawing, f.id);
  const canvas = new OffscreenCanvas(flat.width, flat.height);
  canvas.getContext('2d')!.putImageData(new ImageData(flat.toRGBABytes() as Uint8ClampedArray<ArrayBuffer>, flat.width, flat.height), 0, 0);
  const thumb = await canvas.convertToBlob({ type: 'image/png' });
  const rec = (await (await db()).get('drawings', id)) as DrawingRec | undefined;
  if (!rec) return;
  const changed = rec.width !== drawing.width || rec.height !== drawing.height || rec.name !== drawing.name;
  await updateDrawingRec(id, { thumb, width: drawing.width, height: drawing.height, name: drawing.name }, changed);
  if (await synced(rec.projectId)) thumbUploader?.(id, thumb);
}

export async function deleteDrawing(id: string, doRefresh = true, remote = true) {
  const d = await db();
  const rec = (await d.get('drawings', id)) as DrawingRec | undefined;
  if (remote && rec && (await synced(rec.projectId))) sink?.({ method: 'DELETE', path: `/api/drawings/${id}` });
  await d.delete('drawings', id);
  await d.delete('history', id);
  await d.delete('fileHandles', id);
  await clearDocOutbox(id);
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(docName(id));
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
  if (doRefresh) await refresh();
}

/** Throw away this device's copy of a synced drawing (it is downloaded again from the server). */
export async function resetLocalDrawing(id: string) {
  const d = await db();
  await d.delete('history', id);
  await clearDocOutbox(id);
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(docName(id));
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

export async function moveDrawing(id: string, folderId: string | null) {
  await updateDrawingRec(id, { folderId });
}

async function touchProject(id: string) {
  const d = await db();
  const p = await d.get('projects', id);
  if (p) await d.put('projects', { ...p, updatedAt: Date.now() });
}

// ---------------------------------------------------------------- document outbox (edits waiting for the server)

export async function queueDocUpdate(drawingId: string, meta: Omit<EditMeta, 'seq'>, update: Uint8Array): Promise<number> {
  return (await (await db()).add('docOutbox', { drawingId, meta, update })) as number;
}
export async function docOutbox(drawingId: string): Promise<(DocOutboxEntry & { seq: number })[]> {
  return (await (await db()).getAllFromIndex('docOutbox', 'drawing', drawingId)) as (DocOutboxEntry & { seq: number })[];
}
export async function ackDocUpdate(seq: number) { await (await db()).delete('docOutbox', seq); }
export async function clearDocOutbox(drawingId: string) {
  const d = await db();
  for (const e of await docOutbox(drawingId)) await d.delete('docOutbox', e.seq);
}
export async function pendingDocDrawings(): Promise<string[]> {
  const entries = (await (await db()).getAll('docOutbox')) as DocOutboxEntry[];
  return [...new Set(entries.map((e) => e.drawingId))];
}

// ---------------------------------------------------------------- misc stores

export async function loadHistory(id: string) {
  return ((await (await db()).get('history', id)) ?? null) as Schema['history'] | null;
}

export async function saveHistory(id: string, h: Schema['history']) {
  await (await db()).put('history', h, id);
}

export async function getFileHandle(id: string) {
  return ((await (await db()).get('fileHandles', id)) ?? null) as FileSystemFileHandle | null;
}

export async function setFileHandle(id: string, handle: FileSystemFileHandle) {
  try {
    await (await db()).put('fileHandles', handle, id);
  } catch {
    /* some browsers can't store handles; Save will ask again */
  }
}

export async function savePalette(p: PaletteRec) {
  await (await db()).put('palettes', p);
  await refresh();
}

export async function deletePalette(id: string) {
  await (await db()).delete('palettes', id);
  await refresh();
}

/** Start syncing a local-only project: create it on the server and queue every drawing's content. */
export async function uploadProject(id: string) {
  const d = await db();
  const p = (await d.get('projects', id)) as ProjectRec | undefined;
  if (!p || !p.localOnly || !sink) return;
  await d.put('projects', { ...p, localOnly: false, role: 'owner' });
  sink({ method: 'PUT', path: `/api/projects/${id}`, body: { name: p.name } });
  const folders = (await d.getAllFromIndex('folders', 'project', id)) as FolderRec[];
  const done = new Set<string | null>([null]);
  while (done.size <= folders.length) {
    const next = folders.find((f) => !done.has(f.id) && done.has(f.parentId));
    if (!next) break;
    sink({ method: 'PUT', path: `/api/folders/${next.id}`, body: { projectId: id, parentId: next.parentId, name: next.name } });
    done.add(next.id);
  }
  for (const r of (await d.getAllFromIndex('drawings', 'project', id)) as DrawingRec[]) {
    sink({ method: 'PUT', path: `/api/drawings/${r.id}`, body: drawingBody(r) });
    const doc = new Y.Doc();
    const persistence = new IndexeddbPersistence(docName(r.id), doc);
    await persistence.whenSynced;
    await queueDocUpdate(r.id, { changeId: 'upload-' + r.id, tool: 'upload', clientTime: Date.now(), offline: false }, Y.encodeStateAsUpdate(doc));
    await persistence.destroy();
    if (r.thumb) thumbUploader?.(r.id, r.thumb);
  }
  await refresh();
}

/** Copy a guest project (all drawings) into the signed-in account's library. */
export async function copyGuestProject(guestProjectId: string): Promise<ProjectRec | null> {
  const gdb = await db('guest');
  const gp = (await gdb.get('projects', guestProjectId)) as ProjectRec | undefined;
  if (!gp) return null;
  const project = await createProject(gp.name, false);
  const folders = (await gdb.getAllFromIndex('folders', 'project', guestProjectId)) as FolderRec[];
  const folderMap = new Map<string, string>();
  // parents before children
  const pending = [...folders];
  while (pending.length) {
    const i = pending.findIndex((f) => f.parentId === null || folderMap.has(f.parentId));
    const f = pending.splice(i < 0 ? 0 : i, 1)[0];
    const id = uid();
    folderMap.set(f.id, id);
    const rec: FolderRec = { id, projectId: project.id, parentId: f.parentId ? folderMap.get(f.parentId) ?? null : null, name: f.name };
    await (await db()).put('folders', rec);
    if (!project.localOnly) sink?.({ method: 'PUT', path: `/api/folders/${id}`, body: { projectId: project.id, parentId: rec.parentId, name: rec.name } });
  }
  for (const gd of (await gdb.getAllFromIndex('drawings', 'project', guestProjectId)) as DrawingRec[]) {
    const src = new Y.Doc();
    const p = new IndexeddbPersistence(docName(gd.id, 'guest'), src);
    await p.whenSynced;
    const state = Y.encodeStateAsUpdate(src);
    await p.destroy();
    const rec = await createDrawing(project.id, gd.folderId ? folderMap.get(gd.folderId) ?? null : null, gd.name, (doc) => {
      Y.applyUpdate(doc, state);
      return new Drawing(doc);
    });
    if (gd.thumb) await (await db()).put('drawings', { ...rec, thumb: gd.thumb });
  }
  await refresh();
  return project;
}

export async function guestProjects(): Promise<ProjectRec[]> {
  return (await db('guest')).getAll('projects') as Promise<ProjectRec[]>;
}
