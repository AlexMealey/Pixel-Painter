import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { create } from 'zustand';
import { MSG_SYNC, MSG_EDIT, MSG_ACK, MSG_ERROR, MSG_AWARENESS, MSG_NOTIFY, TxOrigin, uid, EditMeta, PresenceState } from '@pp/core';
import { queueDocUpdate, docOutbox, ackDocUpdate } from '../store/library';
import { flushMeta } from './metaSync';

export type DocStatus = 'offline' | 'connecting' | 'synced' | 'error';

/** Status of the drawing open in the editor, for the header indicator. */
export const useDocSync = create<{ status: DocStatus; pending: number; readOnly: boolean; message: string }>(() => ({
  status: 'offline', pending: 0, readOnly: false, message: '',
}));

export interface ProviderHooks {
  onSessionLost: () => void;
  onDeleted: () => void;
  onError: (message: string) => void;
  onSynced?: () => void;
  /** We were removed from the project. */
  onRemoved?: () => void;
  /** The server refused one of our edits: this copy can no longer merge and must be reloaded from the server. */
  onDiverged?: (message: string) => void;
  /** Something besides the document changed (comments, our role). */
  onNotify?: (kind: string, data: unknown) => void;
}

export interface Peer extends PresenceState { clientId: number }

/** Other people in the open drawing. */
export const usePresence = create<{ peers: Peer[] }>(() => ({ peers: [] }));

/** Drawings with a live provider; background flushing leaves them alone. */
const live = new Set<string>();

const wsUrl = (id: string) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/doc/${id}`;

function frame(type: number, write: (e: encoding.Encoder) => void) {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, type);
  write(e);
  return encoding.toUint8Array(e);
}

/**
 * Keeps one drawing's Y.Doc in sync with the server. Local edits are written to an IndexedDB outbox
 * first (with who/what metadata for the edit log) and removed once the server acknowledges them,
 * so edits made offline survive reloads and are replayed, in order, on reconnect.
 */
export class DocProvider {
  private ws: WebSocket | null = null;
  private stopped = false;
  private retryMs = 1000;
  private retryTimer = 0;
  private handshake = false;
  private sentThisConnection = new Set<number>();
  private chain: Promise<unknown> = Promise.resolve();
  everSynced = false;
  readonly awareness: awarenessProtocol.Awareness;

  constructor(readonly drawingId: string, readonly doc: Y.Doc, private hooks: ProviderHooks) {
    live.add(drawingId);
    this.awareness = new awarenessProtocol.Awareness(doc);
    this.awareness.on('update', this.onAwareness);
    this.awareness.on('change', this.publishPeers);
    usePresence.setState({ peers: [] });
    doc.on('update', this.onLocalUpdate);
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
    useDocSync.setState({ status: 'offline', pending: 0, readOnly: false, message: '' });
    void this.refreshPending();
    void this.connect();
  }

  /** Share our cursor/tool/colour with the others in this drawing. */
  setPresence(p: Partial<Omit<PresenceState, 'user'>>) {
    const cur = (this.awareness.getLocalState() ?? { cursor: null, tool: '', color: 0 }) as Omit<PresenceState, 'user'>;
    this.awareness.setLocalState({ ...cur, ...p });
  }

  private onAwareness = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin !== 'local') return;
    const changed = [...added, ...updated, ...removed];
    if (!this.handshake || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(frame(MSG_AWARENESS, (e) => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed))));
  };

  private publishPeers = () => {
    const peers: Peer[] = [];
    this.awareness.getStates().forEach((st, clientId) => {
      if (clientId !== this.doc.clientID && st && (st as PresenceState).user) peers.push({ ...(st as PresenceState), clientId });
    });
    usePresence.setState({ peers });
  };

  /** Forget everyone else (we lost the connection, so their states are stale). */
  private clearPeers() {
    const others = [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID);
    if (others.length) awarenessProtocol.removeAwarenessStates(this.awareness, others, 'server');
  }

  private onOnline = () => { if (!this.ws) { this.retryMs = 1000; clearTimeout(this.retryTimer); void this.connect(); } };
  /** The OS says we lost the network: don't wait for the socket to time out. */
  private onOffline = () => {
    const ws = this.ws;
    this.ws = null;
    this.handshake = false;
    clearTimeout(this.retryTimer);
    if (ws) { ws.onclose = null; ws.close(); }
    this.clearPeers();
    useDocSync.setState({ status: 'offline' });
  };

  private onLocalUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this || this.stopped) return;
    const o = (origin && typeof origin === 'object' && 'local' in origin ? origin : null) as TxOrigin | null;
    if (!o) return; // loads from the local cache (y-indexeddb) are not new edits
    const meta: Omit<EditMeta, 'seq'> = {
      changeId: o.id ?? uid(), tool: o.tool, layerId: o.layerId, frameId: o.frameId, clientTime: o.clientTime,
      offline: !this.handshake,
    };
    this.chain = this.chain.then(async () => {
      const seq = await queueDocUpdate(this.drawingId, meta, update);
      this.bumpPending(1);
      if (this.handshake) this.sendEdit(seq, meta, update);
    });
  };

  private sendEdit(seq: number, meta: Omit<EditMeta, 'seq'>, update: Uint8Array) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.sentThisConnection.has(seq)) return;
    this.sentThisConnection.add(seq);
    this.ws.send(frame(MSG_EDIT, (e) => {
      encoding.writeVarString(e, JSON.stringify({ ...meta, seq }));
      encoding.writeVarUint8Array(e, update);
    }));
  }

  private async refreshPending() {
    useDocSync.setState({ pending: (await docOutbox(this.drawingId)).length });
  }
  private bumpPending(n: number) { useDocSync.setState((s) => ({ pending: Math.max(0, s.pending + n) })); }

  private async connect() {
    if (this.stopped || this.ws) return;
    if (!navigator.onLine) { useDocSync.setState({ status: 'offline' }); return; }
    useDocSync.setState({ status: 'connecting' });
    await flushMeta(); // the server must know the drawing before we can open it
    if (this.stopped || this.ws) return;
    const ws = new WebSocket(wsUrl(this.drawingId));
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.handshake = false;
    this.sentThisConnection.clear();
    ws.onopen = () => {
      this.retryMs = 1000;
      ws.send(frame(MSG_SYNC, (e) => syncProtocol.writeSyncStep1(e, this.doc)));
    };
    ws.onmessage = (ev) => { this.chain = this.chain.then(() => this.onMessage(new Uint8Array(ev.data as ArrayBuffer))); };
    ws.onclose = (ev) => {
      if (this.ws === ws) this.ws = null;
      this.handshake = false;
      this.clearPeers();
      if (this.stopped) return;
      if (ev.code === 4410) { useDocSync.setState({ status: 'error', message: 'No access' }); this.hooks.onRemoved?.(); return; }
      if (ev.code === 4401) { useDocSync.setState({ status: 'error', message: 'Signed out' }); this.hooks.onSessionLost(); return; }
      if (ev.code === 4404) { useDocSync.setState({ status: 'error', message: 'Deleted' }); this.hooks.onDeleted(); return; }
      if (ev.code === 4403 || ev.code === 4400) { useDocSync.setState({ status: 'error', message: 'Refused' }); return; }
      useDocSync.setState({ status: navigator.onLine ? 'connecting' : 'offline' });
      clearTimeout(this.retryTimer);
      this.retryTimer = window.setTimeout(() => void this.connect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, 30_000);
    };
  }

  private async onMessage(data: Uint8Array) {
    const dec = decoding.createDecoder(data);
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      const sub = decoding.readVarUint(dec);
      if (sub === syncProtocol.messageYjsSyncStep1) {
        // replay queued edits first so they reach the edit log with their metadata, then send the rest
        const sv = decoding.readVarUint8Array(dec);
        this.handshake = true;
        for (const e of await docOutbox(this.drawingId)) this.sendEdit(e.seq, e.meta, e.update);
        this.ws?.send(frame(MSG_SYNC, (e) => syncProtocol.writeSyncStep2(e, this.doc, sv)));
        // announce ourselves (presence)
        if (this.awareness.getLocalState())
          this.ws?.send(frame(MSG_AWARENESS, (e) => encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]))));
        return;
      }
      const update = decoding.readVarUint8Array(dec);
      Y.applyUpdate(this.doc, update, this);
      if (sub === syncProtocol.messageYjsSyncStep2) {
        this.everSynced = true;
        useDocSync.setState({ status: 'synced', message: '' });
        this.hooks.onSynced?.();
      }
      return;
    }
    if (type === MSG_ACK) {
      await ackDocUpdate(decoding.readVarUint(dec));
      this.bumpPending(-1);
      return;
    }
    if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(dec), 'server');
      return;
    }
    if (type === MSG_NOTIFY) {
      const kind = decoding.readVarString(dec);
      let data: unknown = {};
      try { data = JSON.parse(decoding.readVarString(dec)); } catch { /* ignore */ }
      if (kind === 'access') useDocSync.setState({ readOnly: (data as { role?: string }).role === 'viewer' });
      this.hooks.onNotify?.(kind, data);
      return;
    }
    if (type === MSG_ERROR) {
      const code = decoding.readVarString(dec), message = decoding.readVarString(dec);
      if (code === 'read-only') useDocSync.setState({ readOnly: true });
      if (code === 'read-only' || code === 'rejected' || code === 'quota') this.hooks.onDiverged?.(message);
      else this.hooks.onError(message);
    }
  }

  destroy() {
    this.stopped = true;
    live.delete(this.drawingId);
    clearTimeout(this.retryTimer);
    this.doc.off('update', this.onLocalUpdate);
    this.awareness.off('update', this.onAwareness);
    this.awareness.off('change', this.publishPeers);
    this.awareness.destroy();
    usePresence.setState({ peers: [] });
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
    this.ws?.close();
    this.ws = null;
  }
}

/** Push queued edits of a drawing that isn't open (e.g. after working offline). */
export async function flushDrawingOutbox(drawingId: string): Promise<void> {
  if (live.has(drawingId)) return;
  const entries = await docOutbox(drawingId);
  if (!entries.length || !navigator.onLine) return;
  await flushMeta();
  await new Promise<void>((resolve) => {
    const ws = new WebSocket(wsUrl(drawingId));
    ws.binaryType = 'arraybuffer';
    const waiting = new Set(entries.map((e) => e.seq));
    const done = () => { clearTimeout(t); ws.close(); resolve(); };
    const t = window.setTimeout(done, 15_000);
    ws.onmessage = async (ev) => {
      const dec = decoding.createDecoder(new Uint8Array(ev.data as ArrayBuffer));
      const type = decoding.readVarUint(dec);
      if (type === MSG_SYNC && decoding.readVarUint(dec) === syncProtocol.messageYjsSyncStep1) {
        for (const e of entries) ws.send(frame(MSG_EDIT, (enc) => {
          encoding.writeVarString(enc, JSON.stringify({ ...e.meta, seq: e.seq }));
          encoding.writeVarUint8Array(enc, e.update);
        }));
      } else if (type === MSG_ACK) {
        const seq = decoding.readVarUint(dec);
        await ackDocUpdate(seq);
        waiting.delete(seq);
        if (!waiting.size) done();
      }
    };
    ws.onclose = () => { clearTimeout(t); resolve(); };
  });
}

let flushingAll = false;
/** Upload edits queued for drawings that aren't open (e.g. made offline before a reload). */
export async function flushAllOutboxes(pending: () => Promise<string[]>) {
  if (flushingAll) return;
  flushingAll = true;
  try {
    for (const id of await pending()) await flushDrawingOutbox(id);
  } finally {
    flushingAll = false;
  }
}
