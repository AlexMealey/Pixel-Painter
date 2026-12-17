import { Drawing, EditInfo, Op, TxOrigin, uid } from './doc';

export interface HistoryEntry {
  label: string;
  time: number;
  info: EditInfo;
  ops: Op[];
}

/**
 * Per-user undo/redo. Entries hold before/after values, so the stack can be serialised (persisted
 * in IndexedDB) and survives reloads. Undo only reverts a pixel if it still has the value this
 * user gave it, so a collaborator's later edit to the same pixel is never clobbered.
 */
export class History {
  undoStack: HistoryEntry[] = [];
  redoStack: HistoryEntry[] = [];
  private listeners = new Set<() => void>();

  constructor(public limit = 200) {}

  push(entry: HistoryEntry) {
    if (!entry.ops.length) return;
    this.undoStack.push(entry);
    if (this.undoStack.length > this.limit) this.undoStack.splice(0, this.undoStack.length - this.limit);
    this.redoStack = [];
    this.emit();
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }

  undo(d: Drawing): HistoryEntry | null {
    const e = this.undoStack.pop();
    if (!e) return null;
    const applied = replay(d, e, true);
    if (applied.ops.length) this.redoStack.push(applied);
    this.emit();
    return e;
  }

  redo(d: Drawing): HistoryEntry | null {
    const e = this.redoStack.pop();
    if (!e) return null;
    const applied = replay(d, e, false);
    if (applied.ops.length) this.undoStack.push(applied);
    this.emit();
    return e;
  }

  toJSON() {
    return { limit: this.limit, undo: this.undoStack, redo: this.redoStack };
  }

  load(json: { undo?: HistoryEntry[]; redo?: HistoryEntry[] } | null | undefined) {
    this.undoStack = json?.undo ?? [];
    this.redoStack = json?.redo ?? [];
    this.emit();
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }
}

function replay(d: Drawing, e: HistoryEntry, inverse: boolean): HistoryEntry {
  const ops = inverse ? [...e.ops].reverse() : e.ops;
  const applied: Op[] = [];
  const origin: TxOrigin = { local: true, clientTime: Date.now(), id: uid(), ...e.info, tool: (inverse ? 'undo:' : 'redo:') + e.info.tool };
  d.doc.transact(() => {
    for (const op of ops) if (d.applyOp(op, inverse, op.k === 'px')) applied.push(op);
  }, origin);
  return { ...e, ops: inverse ? applied.reverse() : applied };
}
