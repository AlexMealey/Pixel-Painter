import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_BINDINGS, Action } from '../editor/keymap';

export type PressureMode = 'off' | 'size' | 'dither';
export type BarrelAction = 'picker' | 'eraser' | 'pan' | 'secondary';

export interface Settings {
  theme: 'dark' | 'light' | 'system';
  recentMax: number;
  undoLimit: number;
  /** Tablet support master switch: pressure, eraser end, barrel buttons, palm rejection. */
  tablet: boolean;
  pressure: PressureMode;
  barrel: BarrelAction;
  palmRejection: boolean;
  touchGestures: boolean;
  grid: boolean;
  gridMinZoom: number;
  /** Show only the part of the canvas a Minecraft model uses. */
  outline: boolean;
  majorGrid: number;
  gridColor: string;
  checkerSize: number;
  checkerA: string;
  checkerB: string;
  bindings: Record<Action, string[]>;
  set: (patch: Partial<Omit<Settings, 'set' | 'rebind' | 'resetBindings'>>) => void;
  rebind: (action: Action, combos: string[]) => void;
  resetBindings: () => void;
}

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      theme: 'dark',
      recentMax: 16,
      undoLimit: 200,
      tablet: false,
      pressure: 'off',
      barrel: 'picker',
      palmRejection: true,
      touchGestures: true,
      grid: true,
      gridMinZoom: 8,
      outline: true,
      majorGrid: 8,
      gridColor: '#ffffff22',
      checkerSize: 8,
      checkerA: '#3a3d4a',
      checkerB: '#2e313c',
      bindings: DEFAULT_BINDINGS,
      set: (patch) => set(patch),
      rebind: (action, combos) => set((s) => {
        // a combo can only belong to one action
        const bindings = { ...s.bindings };
        for (const k of Object.keys(bindings) as Action[]) bindings[k] = bindings[k].filter((c) => !combos.includes(c));
        bindings[action] = combos;
        return { bindings };
      }),
      resetBindings: () => set({ bindings: DEFAULT_BINDINGS }),
    }),
    {
      name: 'pp-settings',
      version: 1,
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<Settings>;
        // new actions added in later versions get their default bindings
        return { ...current, ...p, bindings: { ...DEFAULT_BINDINGS, ...(p.bindings ?? {}) } };
      },
    },
  ),
);
