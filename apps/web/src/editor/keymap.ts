/** Every keyboard-bindable action. Mouse/pen gestures are listed separately (see GESTURES). */
export const ACTIONS = {
  'tool.pencil': 'Pencil',
  'tool.eraser': 'Eraser',
  'tool.bucket': 'Bucket fill',
  'tool.line': 'Line',
  'tool.rect': 'Rectangle',
  'tool.ellipse': 'Ellipse',
  'tool.select': 'Rectangle select',
  'tool.lasso': 'Lasso select',
  'tool.wand': 'Magic wand',
  'tool.move': 'Move',
  'tool.picker': 'Eyedropper',
  'tool.shade': 'Shade (lighten / darken)',
  'tool.dither': 'Dither brush',
  'tool.gradient': 'Gradient',
  'tool.replace': 'Colour replace',
  'tool.isobox': 'Isometric box (isometric drawings)',
  'tool.comment': 'Comment on an area (synced drawings)',
  'color.swap': 'Swap primary / secondary',
  'brush.smaller': 'Brush smaller',
  'brush.bigger': 'Brush bigger',
  'shape.toggleFill': 'Toggle filled shapes',
  'edit.undo': 'Undo',
  'edit.redo': 'Redo',
  'edit.copy': 'Copy',
  'edit.cut': 'Cut',
  'edit.paste': 'Paste',
  'edit.delete': 'Delete selection',
  'select.all': 'Select all',
  'select.none': 'Deselect / commit',
  'select.flipH': 'Flip horizontal',
  'select.flipV': 'Flip vertical',
  'select.rotate': 'Rotate 90° clockwise',
  'view.zoomIn': 'Zoom in',
  'view.zoomOut': 'Zoom out',
  'view.fit': 'Fit to screen',
  'view.grid': 'Toggle grid',
  'view.iso': 'Toggle isometric grid',
  'view.tile': 'Toggle tiled preview',
  'view.symH': 'Toggle horizontal symmetry',
  'view.symV': 'Toggle vertical symmetry',
  'file.save': 'Save to file',
  'file.saveAs': 'Save as…',
  'file.open': 'Open file…',
  'file.import': 'Import image…',
  'file.export': 'Export…',
  'canvas.resize': 'Resize canvas…',
  'layer.new': 'New layer',
  'frame.prev': 'Previous frame',
  'frame.next': 'Next frame',
  'frame.play': 'Play / stop animation',
  'frame.new': 'New empty frame',
  'frame.duplicate': 'Duplicate frame',
  'view.onion': 'Toggle onion skin',
  'view.labels': 'Toggle UV guide labels',
  'help.shortcuts': 'Keyboard shortcuts',
} as const;

export type Action = keyof typeof ACTIONS;

/** Key combos look like "Ctrl+Shift+Z" (Ctrl also matches Cmd on macOS). */
export const DEFAULT_BINDINGS: Record<Action, string[]> = {
  'tool.pencil': ['B'],
  'tool.eraser': ['E'],
  'tool.bucket': ['G'],
  'tool.line': ['L'],
  'tool.rect': ['U'],
  'tool.ellipse': ['Shift+U'],
  'tool.select': ['M'],
  'tool.lasso': ['Q'],
  'tool.wand': ['W'],
  'tool.move': ['V'],
  'tool.picker': ['I'],
  'tool.shade': ['S'],
  'tool.dither': ['D'],
  'tool.gradient': ['Shift+G'],
  'tool.replace': ['R'],
  'tool.isobox': ['Shift+B'],
  'tool.comment': ['C'],
  'color.swap': ['X'],
  'brush.smaller': ['['],
  'brush.bigger': [']'],
  'shape.toggleFill': ['F'],
  'edit.undo': ['Ctrl+Z'],
  'edit.redo': ['Ctrl+Shift+Z', 'Ctrl+Y'],
  'edit.copy': ['Ctrl+C'],
  'edit.cut': ['Ctrl+X'],
  'edit.paste': ['Ctrl+V'],
  'edit.delete': ['Delete', 'Backspace'],
  'select.all': ['Ctrl+A'],
  'select.none': ['Ctrl+D', 'Enter', 'Escape'],
  'select.flipH': ['Shift+H'],
  'select.flipV': ['Shift+V'],
  'select.rotate': ['Shift+R'],
  'view.zoomIn': ['=', '+'],
  'view.zoomOut': ['-'],
  'view.fit': ['0'],
  'view.grid': ['Ctrl+\''],
  'view.iso': ['Shift+I'],
  'view.tile': ['T'],
  'view.symH': ['Alt+H'],
  'view.symV': ['Alt+V'],
  'file.save': ['Ctrl+S'],
  'file.saveAs': ['Ctrl+Shift+S'],
  'file.open': ['Ctrl+O'],
  'file.import': ['Ctrl+I'],
  'file.export': ['Ctrl+E'],
  'canvas.resize': ['Ctrl+Alt+C'],
  'layer.new': ['Ctrl+Shift+N'],
  'frame.prev': [','],
  'frame.next': ['.'],
  'frame.play': ['P'],
  'frame.new': ['Alt+N'],
  'frame.duplicate': ['Alt+D'],
  'view.onion': ['O'],
  'view.labels': ['Shift+L'],
  'help.shortcuts': ['?', 'F1'],
};

/** Pointer gestures (documented in the cheat sheet; modifier behaviour is fixed). */
export const GESTURES: [string, string][] = [
  ['Middle-drag / Space+drag', 'Pan'],
  ['Wheel', 'Zoom at cursor'],
  ['Shift+wheel / Ctrl+wheel', 'Scroll sideways / zoom'],
  ['Alt+click', 'Pick colour (any drawing tool)'],
  ['Right-click', 'Paint with secondary colour / darken with Shade'],
  ['Shift+click (pencil, eraser)', 'Straight line from the last point'],
  ['Shift while drawing a line', 'Snap to 0°, 45°, 90° and pixel-art 2:1 angles (isometric drawings: along the grid)'],
  ['Shift while drawing a shape', 'Square / circle'],
  ['Ctrl+Shift while drawing a shape', 'Draw from the centre'],
  ['Shift / Ctrl with selection tools', 'Add to / subtract from selection'],
  ['Shift with bucket', 'Fill all matching pixels (not just contiguous)'],
  ['Arrow keys with Move', 'Nudge 1 pixel (Shift: 8 pixels)'],
  ['Pen eraser end', 'Erase (tablet support on)'],
  ['Two-finger drag / pinch', 'Pan / zoom (touch)'],
  ['Two-finger tap', 'Undo (touch)'],
];

export function comboFromEvent(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  let key = e.key;
  if (key === ' ') key = 'Space';
  if (key.length === 1) key = key.toUpperCase();
  // Shift is implied by symbols like "?" and "+"; only record it for letters and named keys
  if (e.shiftKey && (/^[A-Z]$/.test(key) || key.length > 1)) parts.push('Shift');
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return parts.join('+');
  parts.push(key);
  return parts.join('+');
}

export function findAction(combo: string, bindings: Record<string, string[]>): Action | null {
  for (const [action, combos] of Object.entries(bindings)) if (combos.includes(combo)) return action as Action;
  return null;
}
