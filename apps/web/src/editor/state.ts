import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { RGBA, rgba, pushRecent, BrushShape, Floating, Pt } from '@pp/core';
import type { IconName } from '../components/Icon';

export type Tool =
  | 'hand' | 'pencil' | 'eraser' | 'bucket' | 'line' | 'rect' | 'ellipse' | 'select' | 'lasso' | 'wand'
  | 'move' | 'picker' | 'shade' | 'dither' | 'gradient' | 'replace' | 'isobox' | 'comment';

export const TOOL_INFO: Record<Tool, { label: string; icon: IconName; action: string }> = {
  hand: { label: 'Hand', icon: 'hand', action: 'tool.hand' },
  pencil: { label: 'Pencil', icon: 'pencil', action: 'tool.pencil' },
  eraser: { label: 'Eraser', icon: 'eraser', action: 'tool.eraser' },
  bucket: { label: 'Bucket', icon: 'bucket', action: 'tool.bucket' },
  line: { label: 'Line', icon: 'line', action: 'tool.line' },
  rect: { label: 'Rectangle', icon: 'rect', action: 'tool.rect' },
  ellipse: { label: 'Ellipse', icon: 'ellipse', action: 'tool.ellipse' },
  select: { label: 'Select', icon: 'select', action: 'tool.select' },
  lasso: { label: 'Lasso', icon: 'lasso', action: 'tool.lasso' },
  wand: { label: 'Magic wand', icon: 'wand', action: 'tool.wand' },
  move: { label: 'Move', icon: 'move', action: 'tool.move' },
  picker: { label: 'Eyedropper', icon: 'picker', action: 'tool.picker' },
  shade: { label: 'Shade', icon: 'shade', action: 'tool.shade' },
  dither: { label: 'Dither', icon: 'dither', action: 'tool.dither' },
  gradient: { label: 'Gradient', icon: 'gradient', action: 'tool.gradient' },
  replace: { label: 'Replace colour', icon: 'replace', action: 'tool.replace' },
  isobox: { label: 'Isometric box', icon: 'isobox', action: 'tool.isobox' },
  comment: { label: 'Comment', icon: 'comment', action: 'tool.comment' },
};

export interface EditorState {
  tool: Tool;
  primary: RGBA;
  secondary: RGBA;
  recent: RGBA[];
  brushSize: number;
  brushShape: BrushShape;
  pixelPerfect: boolean;
  filled: boolean;
  /** Height of isometric boxes in pixels; null = half the tile width. */
  isoHeight: number | null;
  tolerance: number;
  contiguous: boolean;
  shadeAmount: number;
  shadeHueShift: number;
  ditherLevel: number;
  gradientSteps: number;
  gradientDither: boolean;
  symH: boolean;
  symV: boolean;
  tileDraw: boolean;
  tilePreview: boolean;
  onion: boolean;
  activePaletteId: string;

  // not persisted
  zoom: number;
  panX: number;
  panY: number;
  layerId: string;
  frameId: string;
  selection: Uint8Array | null;
  floating: Floating | null;
  /** Bumped when the canvas needs a redraw for reasons outside the doc (preview, selection). */
  tick: number;

  set: (p: Partial<EditorState>) => void;
  setColor: (which: 'primary' | 'secondary', c: RGBA) => void;
  useColor: (c: RGBA, recentMax: number) => void;
  swap: () => void;
  redraw: () => void;
}

export const useEditor = create<EditorState>()(
  persist(
    (set) => ({
      tool: 'hand',
      primary: rgba(20, 21, 27),
      secondary: rgba(255, 255, 255),
      recent: [],
      brushSize: 1,
      brushShape: 'square',
      pixelPerfect: false,
      filled: false,
      isoHeight: null,
      tolerance: 0,
      contiguous: true,
      shadeAmount: 0.08,
      shadeHueShift: 4,
      ditherLevel: 8,
      gradientSteps: 4,
      gradientDither: true,
      symH: false,
      symV: false,
      tileDraw: false,
      tilePreview: false,
      onion: false,
      activePaletteId: 'db32',
      zoom: 16,
      panX: 0,
      panY: 0,
      layerId: '',
      frameId: '',
      selection: null,
      floating: null,
      tick: 0,
      set: (p) => set(p),
      setColor: (which, c) => set({ [which]: c } as Partial<EditorState>),
      useColor: (c, max) => set((s) => ((c & 255) === 0 || s.recent[0] === c ? {} : { recent: pushRecent(s.recent, c, max) })),
      swap: () => set((s) => ({ primary: s.secondary, secondary: s.primary })),
      redraw: () => set((s) => ({ tick: s.tick + 1 })),
    }),
    {
      name: 'pp-editor',
      partialize: (s) => {
        const { tool, zoom, panX, panY, layerId, frameId, selection, floating, tick, set, setColor, useColor, swap, redraw, ...rest } = s;
        void tool; void zoom; void panX; void panY; void layerId; void frameId; void selection; void floating; void tick;
        void set; void setColor; void useColor; void swap; void redraw;
        return rest;
      },
    },
  ),
);

/** Pixels about to be painted, outlined in the map and the 3D view. `from` says which one the pointer is in. */
export const useHover = create<{ from: 'map' | 'model'; pts: Pt[] | null }>(() => ({ from: 'map', pts: null }));

interface Toast { id: number; text: string; kind: 'info' | 'error' }
export const useToasts = create<{ toasts: Toast[]; push: (text: string, kind?: Toast['kind']) => void }>((set) => ({
  toasts: [],
  push: (text, kind = 'info') => {
    const id = Date.now() + Math.random();
    set((s) => ({ toasts: [...s.toasts, { id, text, kind }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 3500);
  },
}));
export const toast = (text: string, kind?: Toast['kind']) => useToasts.getState().push(text, kind);
