import * as Y from 'yjs';
import { parseGuide } from './iso';

/**
 * WebSocket protocol for drawing sync (binary, lib0 varint framing):
 *   [MSG_SYNC][y-protocols sync message]                       both ways (step1 / step2 / update)
 *   [MSG_EDIT][varString EditMeta JSON][varUint8Array update]  client -> server: a local edit with log metadata
 *   [MSG_ACK][varUint seq]                                     server -> client: edit stored (outbox can drop it)
 *   [MSG_ERROR][varString code][varString message]             server -> client
 *   [MSG_AWARENESS][varUint8Array y-protocols awareness update] both ways: presence (cursors). The server
 *                                                              stamps each state with the sender's real identity.
 *   [MSG_NOTIFY][varString kind][varString JSON]               server -> client: something besides the doc changed
 *                                                              (kind 'comments' or 'access')
 */
export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
export const MSG_EDIT = 2;
export const MSG_ACK = 3;
export const MSG_ERROR = 4;
export const MSG_NOTIFY = 5;

/** What each client shares about itself in a drawing (Yjs awareness state). */
export interface PresenceState {
  /** Hovered pixel, canvas-relative, or null when the pointer is off the canvas. */
  cursor: [number, number] | null;
  tool: string;
  /** Primary colour, RGBA uint32. */
  color: number;
  /** Set by the server from the signed-in session; anything a client sends here is replaced. */
  user?: { id: string; name: string; hue: number };
}

/** Keep only the known, bounded fields of a client's presence state. */
export function sanitizePresence(raw: unknown): Omit<PresenceState, 'user'> | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const c = r.cursor;
  const cursor = Array.isArray(c) && c.length === 2 && c.every((n) => Number.isInteger(n) && Math.abs(n as number) <= 100_000)
    ? [c[0] as number, c[1] as number] as [number, number] : null;
  const tool = typeof r.tool === 'string' ? r.tool.slice(0, 24) : '';
  const color = Number.isInteger(r.color) && (r.color as number) >= 0 && (r.color as number) <= 0xffffffff ? (r.color as number) : 0;
  return { cursor, tool, color };
}

/** Stable per-user hue for cursors, avatars and heatmaps. */
export function userHue(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 360;
}

export interface EditMeta {
  /** Client-side sequence number, echoed in MSG_ACK. */
  seq: number;
  /** Groups the updates of one stroke/operation into a single edit-log entry. */
  changeId: string;
  tool: string;
  layerId?: string;
  frameId?: string;
  clientTime: number;
  /** True when the edit was made while disconnected and is being replayed. */
  offline: boolean;
}

export const ID_RE = /^[A-Za-z0-9_-]{6,40}$/;
const PX_MAP_RE = /^px:[A-Za-z0-9_-]{1,40}:[A-Za-z0-9_-]{1,40}$/;
const PX_KEY_RE = /^-?\d{1,5},-?\d{1,5}$/;
const META_KEYS = new Set(['width', 'height', 'originX', 'originY', 'name', 'createdAt', 'guide', 'iso']);
const OBJ_KEYS: Record<string, Set<string>> = {
  layers: new Set(['name', 'visible', 'locked', 'opacity', 'isReference', 'order']),
  frames: new Set(['duration', 'order']),
};

type AnyItem = Y.Item;

interface Loc { top: string | null; key: string | null }

/**
 * Work out which shared map (and key) a decoded item writes to. Items that overwrite a key only
 * reference the entry they follow (origin), so we follow that reference into the update itself or
 * into the receiving document. For nested items (layer/frame properties) `top` is the collection.
 */
function locate(item: AnyItem, findInUpdate: (id: Y.ID) => AnyItem | null, doc: Y.Doc | undefined, depth = 0): Loc | null {
  if (depth > 64) return null;
  const parent = item.parent as unknown as string | Y.ID | Y.AbstractType<unknown> | null;
  if (typeof parent === 'string') return { top: parent, key: item.parentSub };
  if (parent instanceof Y.ID) {
    const container = findInUpdate(parent) ?? findInDoc(parent, doc);
    if (!container) return null;
    const cloc = container.parent instanceof Y.AbstractType ? integratedLoc(container, doc!) : locate(container, findInUpdate, doc, depth + 1);
    return cloc && cloc.top !== null ? { top: cloc.top + '/*', key: item.parentSub } : null;
  }
  const ref = item.origin ?? item.rightOrigin;
  if (!ref) return null;
  const neighbour = findInUpdate(ref) ?? findInDoc(ref, doc);
  if (!neighbour) return null;
  if (neighbour.parent instanceof Y.AbstractType) return integratedLoc(neighbour, doc!);
  return locate(neighbour, findInUpdate, doc, depth + 1);
}

function integratedLoc(item: AnyItem, doc: Y.Doc): Loc | null {
  const parent = item.parent as Y.AbstractType<unknown>;
  if (parent._item) {
    const outer = integratedLoc(parent._item, doc);
    return outer && outer.top !== null ? { top: outer.top + '/*', key: item.parentSub } : null;
  }
  for (const [name, t] of doc.share) if (t === parent) return { top: name, key: item.parentSub };
  return null;
}

function findInDoc(id: Y.ID, doc: Y.Doc | undefined): AnyItem | null {
  if (!doc || !doc.store.clients.has(id.client)) return null;
  try {
    const s = Y.getItem(doc.store, id);
    return s instanceof Y.Item ? s : null;
  } catch {
    return null;
  }
}

/**
 * Check that an update from a client only touches the drawing's known structure, so a malicious
 * client can't stuff arbitrary data into a shared document. Pass the receiving document so entries
 * that overwrite existing keys can be traced to their map. Returns a reason, or null if fine.
 */
export function validateUpdate(update: Uint8Array, maxCanvas: number, doc?: Y.Doc): string | null {
  let decoded;
  try {
    decoded = Y.decodeUpdate(update);
  } catch {
    return 'malformed update';
  }
  const byClient = new Map<number, AnyItem[]>();
  for (const s of decoded.structs) if (s instanceof Y.Item) {
    const list = byClient.get(s.id.client) ?? [];
    list.push(s);
    byClient.set(s.id.client, list);
  }
  const findInUpdate = (id: Y.ID): AnyItem | null => {
    for (const s of byClient.get(id.client) ?? []) if (id.clock >= s.id.clock && id.clock < s.id.clock + s.length) return s;
    return null;
  };
  for (const s of decoded.structs) {
    if (!(s instanceof Y.Item)) continue; // GC / Skip structs carry no content
    const content = s.content;
    // overwritten/deleted entries keep a placeholder with no data: always harmless
    if (content instanceof Y.ContentDeleted) continue;
    const loc = locate(s, findInUpdate, doc);
    if (!loc) return 'unknown parent';
    const { top, key } = loc;
    if (top === null || key === null) return 'arrays and text are not allowed';
    if (top === 'meta') {
      if (!META_KEYS.has(key)) return `meta.${key} not allowed`;
      if (!(content instanceof Y.ContentAny)) return 'meta values must be plain';
      const v = content.arr[0];
      if ((key === 'width' || key === 'height') && !(Number.isInteger(v) && (v as number) >= 1 && (v as number) <= maxCanvas)) return 'canvas size out of range';
      if (key === 'name' && (typeof v !== 'string' || v.length > 120)) return 'bad name';
      if (key === 'iso' && v !== undefined && v !== null && !parseGuide(v)) return 'bad isometric grid';
    } else if (top === 'layers' || top === 'frames') {
      if (!ID_RE.test(key)) return `bad ${top} id`;
      if (!(content instanceof Y.ContentType) || !(content.type instanceof Y.Map)) return `${top} entries must be maps`;
    } else if (top === 'layers/*' || top === 'frames/*') {
      if (!OBJ_KEYS[top.slice(0, -2)].has(key)) return `property ${key} not allowed`;
      if (!(content instanceof Y.ContentAny)) return 'property values must be plain';
      const v = content.arr[0];
      if (typeof v === 'string' && v.length > 120) return 'value too long';
      if (typeof v === 'object' && v !== null) return 'property values must be plain';
    } else if (PX_MAP_RE.test(top)) {
      if (!PX_KEY_RE.test(key)) return 'bad pixel key';
      if (!(content instanceof Y.ContentAny) || content.arr.length !== 1 || !Number.isInteger(content.arr[0]) ||
        (content.arr[0] as number) < 0 || (content.arr[0] as number) > 0xffffffff) return 'bad pixel value';
    } else {
      return `unknown map ${top.slice(0, 40)}`;
    }
  }
  return null;
}
