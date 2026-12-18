import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  History, Change, IsoGuide, Raster, defaultGuide, uid, writePxp, resizeCanvas, writeRaster,
} from '@pp/core';
import { CanvasView } from './CanvasView';
import { ToolEngine } from './engine';
import { useEditor, toast, Tool, TOOL_INFO } from './state';
import { Action, comboFromEvent, findAction } from './keymap';
import { useSettings } from '../store/settings';
import {
  openDrawing, OpenDrawing, loadHistory, saveHistory, saveThumbnail, getFileHandle, setFileHandle,
  importPxpAsDrawing, updateDrawingRec,
} from '../store/library';
import { saveFile, openFile, PXP_TYPE, DRAWING_TYPES, IMAGE_TYPES, decodeImageFile, baseName, download } from '../io/files';
import { navigate } from '../router';
import { Toolbar, ToolOptions } from '../components/Toolbar';
import { ColorPanel, PalettePanel } from '../components/ColorPanel';
import { LayersPanel, useHistoryState, useStructure } from '../components/LayersPanel';
import { PreviewPanel } from '../components/PreviewPanel';
import { MenuBar, Menu } from '../components/MenuBar';
import { Icon } from '../components/Icon';
import { ResizeDialog } from '../dialogs/ResizeDialog';
import { ImportDialog, ImportResult } from '../dialogs/ImportDialog';
import { SettingsDialog, ShortcutsDialog } from '../dialogs/MiscDialogs';
import { ExportDialog } from '../dialogs/ExportDialog';
import { PackDialog } from '../dialogs/PackDialog';
import { Timeline, frameActions, usePlayback } from '../components/Timeline';
import { MinecraftPanel, GuideLabels, useMcView } from '../components/Minecraft';
import { ReferencePanel } from '../components/ReferencePanel';
import { HistoryDialog } from '../dialogs/HistoryDialog';
import { ShareDialog } from '../dialogs/ShareDialog';
import { TimelapseDialog } from '../dialogs/TimelapseDialog';
import { DocProvider, useDocSync } from '../sync/docSync';
import { useComments, loadComments } from '../sync/comments';
import { PresenceLayer, PresenceAvatars, CommentPins, CommentsPanel, HeatmapLayer, useCollabView } from '../components/Collab';
import { useLibrary, resetLocalDrawing, isDrawingFile } from '../store/library';
import { pullLibrary } from '../sync/metaSync';
import { useSession } from '../store/session';

type Dialog =
  | { kind: 'resize' } | { kind: 'export' } | { kind: 'settings' } | { kind: 'shortcuts' } | { kind: 'history' }
  | { kind: 'share' } | { kind: 'timelapse' } | { kind: 'pack' }
  | { kind: 'import'; source: Raster; name: string };

export function EditorPage({ id }: { id: string }) {
  const [doc, setDoc] = useState<OpenDrawing | null>(null);
  const [provider, setProvider] = useState<DocProvider | null>(null);
  const [problem, setProblem] = useState<'missing' | 'waiting' | null>(null);
  const status = useSession((s) => s.status);
  const syncStatus = useDocSync((s) => s.status);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let closed = false;
    let opened: OpenDrawing | null = null;
    let prov: DocProvider | null = null;
    let resetting = false;
    setDoc(null); setProblem(null); setProvider(null);
    // signed in, a link to a drawing this device hasn't heard of yet: fetch the library first
    const open = async () => (await openDrawing(id)) ?? (status === 'user' ? pullLibrary().then(() => openDrawing(id)) : null);
    open().then((d) => {
      if (closed) { d?.close(); return; }
      if (!d) { setProblem('missing'); return; }
      opened = d;
      const show = () => { if (!closed && d.drawing.initialized) { setProblem(null); setDoc(d); } };
      if (status === 'user' && d.project && !d.project.localOnly) {
        prov = new DocProvider(id, d.drawing.doc, {
          onSessionLost: () => useSession.getState().sessionLost(),
          onDeleted: () => { toast('This drawing was deleted', 'error'); void pullLibrary(); navigate('/app'); },
          onError: (m) => toast(m, 'error'),
          onSynced: show,
          onRemoved: () => { toast('You no longer have access to this project', 'error'); void pullLibrary(); navigate('/app'); },
          onNotify: (kind) => {
            if (kind === 'comments') void loadComments(id);
            if (kind === 'access') void pullLibrary();
          },
          // an edit the server refused can't merge later: start again from the server's copy
          onDiverged: (message) => {
            if (resetting) return;
            resetting = true;
            toast(`${message} Your last change was undone and the drawing was reloaded from the server.`, 'error');
            closed = true;
            prov?.destroy();
            void (opened?.close() ?? Promise.resolve()).then(() => resetLocalDrawing(id)).then(() => setReload((k) => k + 1));
          },
        });
        setProvider(prov);
      }
      if (d.drawing.initialized) setDoc(d);
      else setProblem(prov ? 'waiting' : 'missing'); // a synced drawing not downloaded to this device yet
    });
    return () => { closed = true; prov?.destroy(); if (!resetting) opened?.close(); };
  }, [id, status, reload]);

  if (problem === 'missing') return (
    <div className="center-page"><p>That drawing doesn’t exist on this device.</p><button onClick={() => navigate('/app')}>Back to projects</button></div>
  );
  if (problem === 'waiting') return (
    <div className="center-page">
      <p>{syncStatus === 'offline' ? 'This drawing hasn’t been downloaded to this device yet. Connect to the internet to open it.' : 'Downloading…'}</p>
      <button onClick={() => navigate('/app')}>Back to projects</button>
    </div>
  );
  if (!doc) return <div className="center-page muted">Opening…</div>;
  return <Editor key={`${id}:${reload}`} open={doc} provider={provider} />;
}

function SyncIndicator() {
  const { status, pending, message } = useDocSync();
  const text = status === 'synced' ? (pending ? `Saving ${pending}…` : 'Saved') : status === 'connecting' ? 'Connecting…' : status === 'offline' ? (pending ? `Offline · ${pending} to sync` : 'Offline') : message || 'Not syncing';
  const title = status === 'synced' ? 'Changes are saved to the server and shared live'
    : status === 'offline' ? 'Changes are saved on this device and sync when you reconnect' : text;
  return <span className={'sync-status ' + status} title={title} data-testid="sync-status"><Icon name={status === 'synced' ? 'cloud' : 'cloudOff'} size={14} /> {text}</span>;
}

function Editor({ open, provider }: { open: OpenDrawing; provider: DocProvider | null }) {
  const { drawing, rec } = open;
  const synced = !!provider;
  const serverReadOnly = useDocSync((s) => s.readOnly);
  // the role can change while the drawing is open (the library is refreshed when the server says so)
  const liveProject = useLibrary((s) => s.projects.find((p) => p.id === rec.projectId)) ?? open.project;
  const role = liveProject?.role;
  const readOnly = role === 'viewer' || (synced && serverReadOnly && role !== 'editor' && role !== 'owner');
  const history = useMemo(() => new History(useSettings.getState().undoLimit), []);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const view = useRef<{ fit: () => void; zoomBy: (d: 1 | -1) => void } | null>(null);
  const { canUndo, canRedo } = useHistoryState(history);
  useStructure(drawing);

  // persistence of undo history + thumbnail, debounced
  const timers = useRef<{ h?: number; t?: number }>({});
  const onCommit = useCallback(() => {
    clearTimeout(timers.current.h);
    clearTimeout(timers.current.t);
    timers.current.h = window.setTimeout(() => saveHistory(rec.id, { undo: history.undoStack, redo: history.redoStack }), 400);
    timers.current.t = window.setTimeout(() => saveThumbnail(rec.id, drawing), 1500);
  }, [rec.id, history, drawing]);
  useEffect(() => {
    const flush = () => { clearTimeout(timers.current.t); saveThumbnail(rec.id, drawing); };
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); clearTimeout(timers.current.h); flush(); };
  }, [rec.id, drawing]);

  const engine = useMemo(() => new ToolEngine(drawing, history, onCommit), [drawing, history, onCommit]);
  useEffect(() => { engine.readOnly = readOnly; }, [engine, readOnly]);
  useEffect(() => { if (role === 'editor' || role === 'owner') useDocSync.setState({ readOnly: false }); }, [role]);

  // collaboration: comment tool, presence
  useEffect(() => {
    engine.onCommentArea = synced ? (x0, y0, x1, y1) => useComments.setState({ draft: { x0, y0, x1, y1 }, active: null }) : null;
    if (!synced && useEditor.getState().tool === 'comment') useEditor.getState().set({ tool: 'pencil' });
    return () => {
      useComments.setState({ drawingId: null, list: [], draft: null, active: null });
      useCollabView.setState({ heatmap: false, heatUser: '' });
    };
  }, [engine, synced]);
  const hoverTimer = useRef<{ t: number; pending: [number, number] | null | undefined }>({ t: 0, pending: undefined });
  const onHover = useCallback((p: [number, number] | null) => {
    if (!provider) return;
    const h = hoverTimer.current;
    h.pending = p;
    if (h.t) return;
    h.t = window.setTimeout(() => { h.t = 0; if (h.pending !== undefined) provider.setPresence({ cursor: h.pending }); h.pending = undefined; }, 60);
  }, [provider]);
  useEffect(() => {
    if (!provider) return;
    const push = () => { const s = useEditor.getState(); provider.setPresence({ tool: TOOL_INFO[s.tool].label, color: s.primary }); };
    push();
    return useEditor.subscribe((s, prev) => { if (s.tool !== prev.tool || s.primary !== prev.primary) push(); });
  }, [provider]);
  // handle for end-to-end tests and debugging from the console
  useEffect(() => { (window as unknown as { __pp: unknown }).__pp = { drawing, engine, history, editor: useEditor }; }, [drawing, engine, history]);

  // initial state: history, active layer/frame
  useEffect(() => {
    loadHistory(rec.id).then((h) => h && history.load(h));
    const s = useEditor.getState();
    const layers = drawing.layers();
    s.set({
      layerId: layers[layers.length - 1]?.id ?? '', frameId: drawing.frames()[0]?.id ?? '',
      selection: null, floating: null,
    });
    requestAnimationFrame(() => view.current?.fit());
  }, [drawing, history, rec.id]);

  // keep the active layer and frame valid when they change (undo of an add, a collaborator deleting one, ...)
  const layers = drawing.layers();
  const layerId = useEditor((s) => s.layerId);
  useEffect(() => {
    if (layers.length && !layers.some((l) => l.id === layerId)) useEditor.getState().set({ layerId: layers[layers.length - 1].id });
  }, [layers, layerId]);
  const frames = drawing.frames();
  const frameId = useEditor((s) => s.frameId);
  useEffect(() => {
    if (frames.length && !frames.some((f) => f.id === frameId)) useEditor.getState().set({ frameId: frames[0].id });
  }, [frames, frameId]);

  const apply = useCallback((label: string, fn: (c: Change) => void) => {
    if (engine.readOnly) return toast('You can view this drawing but not edit it');
    engine.commitFloating();
    const c = drawing.change({ tool: label, layerId: useEditor.getState().layerId });
    c.run(() => fn(c));
    history.push({ label, time: Date.now(), info: c.info, ops: c.ops() });
    onCommit();
    useEditor.getState().set({ selection: null });
  }, [drawing, engine, history, onCommit]);

  /** Change the drawing's isometric grid. A view setting, so it isn't an undo step and keeps the selection. */
  const setGuide = useCallback((g: IsoGuide) => {
    if (engine.readOnly) return toast('You can view this drawing but not edit it');
    drawing.change({ tool: 'isometric grid' }).setIso(g);
  }, [drawing, engine]);
  const iso = drawing.iso;
  const isoOn = !!iso;
  useEffect(() => {
    const s = useEditor.getState();
    if (!isoOn && s.tool === 'isobox') { engine.cancel(); s.set({ tool: 'pencil' }); }
  }, [isoOn, engine]);

  // ---------------------------------------------------------------- file actions
  const save = useCallback(async (as: boolean) => {
    try {
      engine.commitFloating();
      const bytes = writePxp(drawing);
      const handle = as ? null : await getFileHandle(rec.id);
      const h = await saveFile(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/x-pixel-painter' }), `${drawing.name}.pxp`, PXP_TYPE, handle);
      if (h) { await setFileHandle(rec.id, h); toast(`Saved to ${h.name}`); }
    } catch (e) {
      toast('Save failed: ' + (e as Error).message, 'error');
    }
  }, [drawing, engine, rec.id]);

  const openPxp = useCallback(async () => {
    const f = await openFile(DRAWING_TYPES);
    if (!f) return;
    try {
      const r = await importPxpAsDrawing(rec.projectId, rec.folderId, new Uint8Array(await f.file.arrayBuffer()), baseName(f.name));
      if (f.handle && f.name.endsWith('.pxp')) await setFileHandle(r.id, f.handle);
      navigate(`/app/d/${r.id}`);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }, [rec.projectId, rec.folderId]);

  const startImport = useCallback(async (file?: Blob, name = 'image') => {
    if (!file) {
      const f = await openFile(IMAGE_TYPES);
      if (!f) return;
      file = f.file; name = f.name;
    }
    try {
      const img = await decodeImageFile(file);
      setDialog({ kind: 'import', source: Raster.fromRGBABytes(img.width, img.height, img.data), name: baseName(name) });
    } catch {
      toast('Could not read that image', 'error');
    }
  }, []);

  const finishImport = useCallback((r: ImportResult) => {
    setDialog(null);
    const id = uid();
    const s = useEditor.getState();
    const ls = drawing.layers();
    const cur = ls.find((l) => l.id === s.layerId);
    const above = cur ? ls[ls.indexOf(cur) + 1] : undefined;
    const order = cur ? (cur.order + (above?.order ?? cur.order + 2)) / 2 : 0;
    apply('import', (c) => {
      if (r.target === 'resize-canvas') resizeCanvas(c, Math.max(drawing.width, r.raster.width), Math.max(drawing.height, r.raster.height), [0, 0]);
      const isReference = r.target === 'reference';
      c.create('layers', id, { name: r.name, visible: true, locked: false, opacity: isReference ? 0.5 : 1, isReference, order });
      writeRaster(c, id, s.frameId, r.raster);
    });
    s.set({ layerId: id });
    if (r.target === 'resize-canvas') requestAnimationFrame(() => view.current?.fit());
  }, [apply, drawing]);

  const frameOps = useMemo(() => frameActions(drawing, apply), [drawing, apply]);

  const rename = useCallback(() => {
    if (engine.readOnly) return;
    const name = prompt('Drawing name', drawing.name);
    if (!name || name === drawing.name) return;
    apply('rename', (c) => c.setMeta('name', name));
    updateDrawingRec(rec.id, { name });
  }, [apply, drawing, rec.id, engine]);

  // ---------------------------------------------------------------- actions
  const run = useCallback((a: Action) => {
    const s = useEditor.getState();
    const st = useSettings.getState();
    if (a.startsWith('tool.')) {
      const tool = a.slice(5) as Tool;
      if (tool === 'isobox' && !drawing.iso) return toast('Turn on the isometric grid first (View menu)');
      if (tool !== 'move') engine.commitFloating();
      s.set({ tool });
      return;
    }
    switch (a) {
      case 'color.swap': return s.swap();
      case 'brush.smaller': return s.set({ brushSize: Math.max(1, s.brushSize - 1) });
      case 'brush.bigger': return s.set({ brushSize: Math.min(16, s.brushSize + 1) });
      case 'shape.toggleFill': return s.set({ filled: !s.filled });
      case 'edit.undo': return engine.undo();
      case 'edit.redo': return engine.redo();
      case 'edit.copy': return void engine.copy();
      case 'edit.cut': return void engine.cut();
      case 'edit.paste': return void engine.paste().then((r) => {
        if (r === 'image') navigator.clipboard.read().then(async (items) => {
          for (const it of items) if (it.types.includes('image/png')) return startImport(await it.getType('image/png'), 'pasted image');
        });
      });
      case 'edit.delete': return engine.deleteSelection();
      case 'select.all': return engine.selectAll();
      case 'select.none': return engine.deselect();
      case 'select.flipH': return engine.transform('flipH');
      case 'select.flipV': return engine.transform('flipV');
      case 'select.rotate': return engine.transform('rotate');
      case 'view.zoomIn': return view.current?.zoomBy(1);
      case 'view.zoomOut': return view.current?.zoomBy(-1);
      case 'view.fit': return view.current?.fit();
      case 'view.grid': return st.set({ grid: !st.grid });
      case 'view.iso': {
        const g = drawing.isoGuide;
        return setGuide(g ? { ...g, on: !g.on } : defaultGuide(drawing.width, drawing.height));
      }
      case 'view.tile': return s.set({ tilePreview: !s.tilePreview });
      case 'view.symH': return s.set({ symH: !s.symH });
      case 'view.symV': return s.set({ symV: !s.symV });
      case 'file.save': return void save(false);
      case 'file.saveAs': return void save(true);
      case 'file.open': return void openPxp();
      case 'file.import': return engine.readOnly ? toast('You can view this drawing but not edit it') : void startImport();
      case 'file.export': engine.commitFloating(); return setDialog({ kind: 'export' });
      case 'frame.prev': return frameOps.prev();
      case 'frame.next': return frameOps.next();
      case 'frame.play': return usePlayback.setState((p) => ({ playing: !p.playing && drawing.frames().length > 1 }));
      case 'frame.new': return frameOps.add(false);
      case 'frame.duplicate': return frameOps.add(true);
      case 'view.onion': return s.set({ onion: !s.onion });
      case 'view.labels': return useMcView.setState((v) => ({ labels: !v.labels }));
      case 'canvas.resize': return setDialog({ kind: 'resize' });
      case 'layer.new': {
        const id = uid();
        const ls = drawing.layers();
        apply('add layer', (c) => c.create('layers', id, { name: `Layer ${ls.length + 1}`, visible: true, locked: false, opacity: 1, isReference: false, order: (ls[ls.length - 1]?.order ?? 0) + 1 }));
        return s.set({ layerId: id });
      }
      case 'help.shortcuts': return setDialog({ kind: 'shortcuts' });
    }
  }, [engine, save, openPxp, startImport, apply, drawing, frameOps, setGuide]);

  // keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog) return;
      const t = e.target as HTMLElement;
      // typing in a field isn't a shortcut; a focused checkbox or button shouldn't block shortcuts
      if ((t instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(t.type)) || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      const s = useEditor.getState();
      if (e.key.startsWith('Arrow') && (s.tool === 'move' || s.floating)) {
        e.preventDefault();
        const n = e.shiftKey ? 8 : 1;
        const [dx, dy] = { ArrowLeft: [-n, 0], ArrowRight: [n, 0], ArrowUp: [0, -n], ArrowDown: [0, n] }[e.key as 'ArrowLeft']!;
        return engine.nudge(dx, dy);
      }
      const action = findAction(comboFromEvent(e), useSettings.getState().bindings);
      if (!action) return;
      if (action === 'select.none' && e.key === 'Escape' && engine.busy) { e.preventDefault(); return engine.cancel(); }
      e.preventDefault();
      run(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [run, engine, dialog]);

  // paste images / drop files anywhere in the editor
  useEffect(() => {
    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      if (isDrawingFile(f.name)) {
        const r = await importPxpAsDrawing(rec.projectId, rec.folderId, new Uint8Array(await f.arrayBuffer()), baseName(f.name));
        navigate(`/app/d/${r.id}`);
      } else if (f.type.startsWith('image/')) startImport(f, f.name);
    };
    const onDragOver = (e: DragEvent) => e.preventDefault();
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragover', onDragOver);
    return () => { window.removeEventListener('drop', onDrop); window.removeEventListener('dragover', onDragOver); };
  }, [startImport, rec.projectId, rec.folderId]);

  const bindings = useSettings((s) => s.bindings);
  const k = (a: Action) => bindings[a]?.[0];
  const tilePreview = useEditor((s) => s.tilePreview);
  const grid = useSettings((s) => s.grid);
  const hasSel = useEditor((s) => !!(s.selection || s.floating));
  const heatmap = useCollabView((s) => s.heatmap);
  const onion = useEditor((s) => s.onion);
  const labels = useMcView((s) => s.labels);

  const menus: Menu[] = [
    { label: 'File', items: [
      { label: 'Save to file', key: k('file.save'), run: () => run('file.save') },
      { label: 'Save as…', key: k('file.saveAs'), run: () => run('file.saveAs') },
      { label: 'Open .pxp / Aseprite…', key: k('file.open'), run: () => run('file.open') },
      '-',
      { label: 'Import image…', key: k('file.import'), run: () => run('file.import') },
      { label: 'Export (PNG, GIF, sheet, SVG, Aseprite)…', key: k('file.export'), run: () => run('file.export') },
      ...(liveProject ? [{ label: 'Resource pack…', run: () => setDialog({ kind: 'pack' }) }] : []),
      { label: 'Download .pxp', run: () => download(new Blob([writePxp(drawing) as Uint8Array<ArrayBuffer>]), `${drawing.name}.pxp`) },
      '-',
      { label: 'Rename drawing…', run: rename, disabled: readOnly },
      ...(synced ? [
        { label: 'History & versions…', run: () => setDialog({ kind: 'history' }) },
        { label: 'Timelapse…', run: () => setDialog({ kind: 'timelapse' }) },
        { label: 'Share…', run: () => setDialog({ kind: 'share' }) },
      ] : []),
      { label: 'Back to projects', run: () => navigate('/app') },
    ] },
    { label: 'Edit', items: [
      { label: 'Undo', key: k('edit.undo'), run: () => run('edit.undo'), disabled: !canUndo },
      { label: 'Redo', key: k('edit.redo'), run: () => run('edit.redo'), disabled: !canRedo },
      '-',
      { label: 'Cut', key: k('edit.cut'), run: () => run('edit.cut') },
      { label: 'Copy', key: k('edit.copy'), run: () => run('edit.copy') },
      { label: 'Paste', key: k('edit.paste'), run: () => run('edit.paste') },
      { label: 'Delete', key: k('edit.delete'), run: () => run('edit.delete'), disabled: !hasSel },
      '-',
      { label: 'Select all', key: k('select.all'), run: () => run('select.all') },
      { label: 'Deselect', key: k('select.none'), run: () => run('select.none'), disabled: !hasSel },
      { label: 'Flip horizontal', key: k('select.flipH'), run: () => run('select.flipH') },
      { label: 'Flip vertical', key: k('select.flipV'), run: () => run('select.flipV') },
      { label: 'Rotate 90°', key: k('select.rotate'), run: () => run('select.rotate') },
      '-',
      { label: 'Settings…', run: () => setDialog({ kind: 'settings' }) },
    ] },
    { label: 'Canvas', items: [
      { label: 'Canvas size…', key: k('canvas.resize'), run: () => run('canvas.resize') },
      { label: 'New layer', key: k('layer.new'), run: () => run('layer.new') },
      '-',
      { label: 'New frame', key: k('frame.new'), run: () => run('frame.new'), disabled: readOnly },
      { label: 'Duplicate frame', key: k('frame.duplicate'), run: () => run('frame.duplicate'), disabled: readOnly },
      { label: 'Previous frame', key: k('frame.prev'), run: () => run('frame.prev') },
      { label: 'Next frame', key: k('frame.next'), run: () => run('frame.next') },
      { label: 'Play / stop', key: k('frame.play'), run: () => run('frame.play'), disabled: frames.length < 2 },
    ] },
    { label: 'View', items: [
      { label: 'Zoom in', key: k('view.zoomIn'), run: () => run('view.zoomIn') },
      { label: 'Zoom out', key: k('view.zoomOut'), run: () => run('view.zoomOut') },
      { label: 'Fit to screen', key: k('view.fit'), run: () => run('view.fit') },
      '-',
      { label: (grid ? '✓ ' : '') + 'Pixel grid', key: k('view.grid'), run: () => run('view.grid') },
      { label: (isoOn ? '✓ ' : '') + 'Isometric grid', key: k('view.iso'), run: () => run('view.iso'), disabled: readOnly },
      { label: (tilePreview ? '✓ ' : '') + 'Tiled preview', key: k('view.tile'), run: () => run('view.tile') },
      { label: (onion ? '✓ ' : '') + 'Onion skin', key: k('view.onion'), run: () => run('view.onion') },
      { label: (labels ? '✓ ' : '') + 'UV guide labels', key: k('view.labels'), run: () => run('view.labels') },
      ...(synced ? [{ label: (heatmap ? '✓ ' : '') + 'Edit heatmap', run: () => useCollabView.setState({ heatmap: !heatmap }) }] : []),
    ] },
    { label: 'Help', items: [
      { label: 'Keyboard & mouse…', key: k('help.shortcuts'), run: () => run('help.shortcuts') },
    ] },
  ];

  const tool = useEditor((s) => s.tool);
  const zoom = useEditor((s) => s.zoom);

  return (
    <div className="editor">
      <header className="editor-header">
        <button className="icon-btn" title="Projects" aria-label="Back to projects" onClick={() => navigate('/app')}><Icon name="back" /></button>
        <MenuBar menus={menus} />
        <button className="title-btn" onClick={rename} title="Rename">{drawing.name}</button>
        <span className="muted small">{drawing.width} × {drawing.height}</span>
        {readOnly && <span className="badge">View only</span>}
        <span className="spacer" />
        {synced && <PresenceAvatars />}
        {synced && <SyncIndicator />}
        {synced && liveProject && <button title="People and public links" onClick={() => setDialog({ kind: 'share' })}><Icon name="share" size={16} /> Share</button>}
        {synced && <button className="icon-btn" title="History & versions" aria-label="History" onClick={() => setDialog({ kind: 'history' })}><Icon name="clock" /></button>}
        <button className="icon-btn" title={`Undo (${k('edit.undo')})`} aria-label="Undo" disabled={!canUndo} onClick={() => run('edit.undo')}><Icon name="undo" /></button>
        <button className="icon-btn" title={`Redo (${k('edit.redo')})`} aria-label="Redo" disabled={!canRedo} onClick={() => run('edit.redo')}><Icon name="redo" /></button>
        <button title="Save to a file on this device (Ctrl+S)" onClick={() => run('file.save')}>Save</button>
        <button className="icon-btn" title="Settings" aria-label="Settings" onClick={() => setDialog({ kind: 'settings' })}><Icon name="gear" /></button>
      </header>
      <ToolOptions onTransform={(t) => engine.transform(t)} onDeselect={() => engine.deselect()} isoTile={iso?.tile} />
      <div className="editor-body">
        <Toolbar onBeforeToolChange={() => engine.commitFloating()} collab={synced} iso={isoOn} />
        <main className="editor-main">
          <CanvasView drawing={drawing} engine={engine} onReady={(api) => (view.current = api)} onHover={synced ? onHover : undefined}>
            <GuideLabels drawing={drawing} />
            {synced && <>
              <HeatmapLayer drawingId={rec.id} drawing={drawing} />
              <CommentPins drawing={drawing} />
              <PresenceLayer />
            </>}
          </CanvasView>
          <Timeline drawing={drawing} apply={apply} readOnly={readOnly} />
          <div className="status-bar">
            <span>{TOOL_INFO[tool].label}</span>
            <span>{zoom % 1 ? zoom.toFixed(1) : zoom}×</span>
            <span className="muted">Middle-drag or Space+drag to pan · wheel to zoom · Alt+click picks colour · ? for shortcuts</span>
          </div>
        </main>
        <aside className="sidebar">
          <ColorPanel />
          <PalettePanel />
          <PreviewPanel drawing={drawing} />
          <fieldset className="plain" disabled={readOnly}>
            <LayersPanel drawing={drawing} history={history} onCommit={onCommit} />
          </fieldset>
          <MinecraftPanel drawing={drawing} drawingId={rec.id} project={liveProject} readOnly={readOnly} onOpenPack={() => setDialog({ kind: 'pack' })} />
          <ReferencePanel drawingId={rec.id} />
          {synced && <CommentsPanel drawing={drawing} drawingId={rec.id} canModerate={!readOnly} isOwner={role === 'owner'} />}
        </aside>
      </div>
      {dialog?.kind === 'resize' && <ResizeDialog drawing={drawing} onApply={(l, fn) => { apply(l, fn); requestAnimationFrame(() => view.current?.fit()); }} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'export' && <ExportDialog drawing={drawing} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'pack' && liveProject && <PackDialog project={liveProject} canEdit={!readOnly} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'settings' && <SettingsDialog onClose={() => setDialog(null)} current={{ drawing, readOnly, setGuide }} />}
      {dialog?.kind === 'shortcuts' && <ShortcutsDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === 'share' && liveProject && <ShareDialog project={liveProject} drawingId={rec.id} canEdit={!readOnly} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'timelapse' && <TimelapseDialog drawingId={rec.id} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'history' && (
        <HistoryDialog drawingId={rec.id} canEdit={!readOnly} onClose={() => setDialog(null)}
          layerName={(lid) => drawing.layers().find((l) => l.id === lid)?.name ?? 'deleted layer'} />
      )}
      {dialog?.kind === 'import' && (
        <ImportDialog source={dialog.source} name={dialog.name} canvas={{ width: drawing.width, height: drawing.height }}
          onImport={finishImport} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

