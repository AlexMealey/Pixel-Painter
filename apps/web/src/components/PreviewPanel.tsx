import { useEffect, useRef, useState } from 'react';
import { Drawing, flatten } from '@pp/core';
import { useEditor } from '../editor/state';

/** Actual-size (1x and 2x) preview of the flattened drawing, optionally tiled 3x3. */
export function PreviewPanel({ drawing }: { drawing: Drawing }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const frameId = useEditor((s) => s.frameId);
  const [scale, setScale] = useState(2);
  const [tiled, setTiled] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    if (collapsed) return;
    let t = 0;
    const render = () => {
      const c = ref.current;
      if (!c || !frameId) return;
      const r = flatten(drawing, frameId);
      const n = tiled ? 3 : 1;
      c.width = r.width * n; c.height = r.height * n;
      const ctx = c.getContext('2d')!;
      const img = new ImageData(r.toRGBABytes() as Uint8ClampedArray<ArrayBuffer>, r.width, r.height);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) ctx.putImageData(img, x * r.width, y * r.height);
    };
    render();
    const off = drawing.onChange(() => { clearTimeout(t); t = window.setTimeout(render, 120); });
    return () => { off(); clearTimeout(t); };
  }, [drawing, frameId, tiled, collapsed]);

  const n = tiled ? 3 : 1;
  const maxW = 260;
  const s = Math.min(scale, Math.max(1, Math.floor(maxW / (drawing.width * n))));
  return (
    <div className="panel preview-panel">
      <div className="panel-title">
        <button className="link" onClick={() => setCollapsed(!collapsed)}>{collapsed ? '▸' : '▾'} Preview</button>
        {!collapsed && (
          <span className="row">
            <button className={scale === 1 ? 'active' : ''} onClick={() => setScale(1)}>1×</button>
            <button className={scale === 2 ? 'active' : ''} onClick={() => setScale(2)}>2×</button>
            <button className={tiled ? 'active' : ''} onClick={() => setTiled(!tiled)} title="Tile 3×3 to check seams">Tile</button>
          </span>
        )}
      </div>
      {!collapsed && (
        <div className="preview-box">
          <canvas ref={ref} style={{ width: drawing.width * n * s, height: drawing.height * n * s }} />
        </div>
      )}
    </div>
  );
}
