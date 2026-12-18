import { useEffect, useRef, useState } from 'react';
import { rgba } from '@pp/core';
import { getReference, setReference } from '../store/library';
import { openFile, IMAGE_TYPES } from '../io/files';
import { useEditor, toast } from '../editor/state';
import { useSettings } from '../store/settings';
import { Icon } from './Icon';

const ZOOMS = [0, 1, 2, 4, 8]; // 0 = fit
const FIT = 250;

/** Display size: scaled to fit the panel (small pixel art is enlarged), or an exact zoom. */
function size(b: ImageBitmap, z: number) {
  const k = z || Math.min(FIT / b.width, FIT / b.height);
  return { width: b.width * k, height: b.height * k, maxWidth: 'none', maxHeight: 'none' };
}

/**
 * A reference picture beside the canvas (photo, concept art, a vanilla texture...). It is not part
 * of the drawing and stays on this device. Click it to pick a colour.
 */
export function ReferencePanel({ drawingId }: { drawingId: string }) {
  const [img, setImg] = useState<{ url: string; name: string; bmp: ImageBitmap } | null>(null);
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(0);
  const [smooth, setSmooth] = useState(false);
  const canvas = useRef<HTMLCanvasElement | null>(null);

  const show = async (blob: Blob, name: string) => {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d', { willReadFrequently: true })!.drawImage(bmp, 0, 0);
    canvas.current = c;
    setImg((old) => { if (old) URL.revokeObjectURL(old.url); return { url: URL.createObjectURL(blob), name, bmp }; });
  };

  useEffect(() => {
    let off = false;
    void getReference(drawingId).then((r) => { if (r && !off) { setOpen(true); void show(r.blob, r.name); } });
    return () => { off = true; };
  }, [drawingId]);

  const load = async () => {
    const f = await openFile(IMAGE_TYPES);
    if (!f) return;
    try {
      await show(f.file, f.name);
      await setReference(drawingId, { blob: f.file, name: f.name });
      setOpen(true);
    } catch { toast('Could not read that image', 'error'); }
  };

  const pick = (e: React.MouseEvent<HTMLImageElement>) => {
    const c = canvas.current;
    if (!c || !img) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * img.bmp.width), y = Math.floor(((e.clientY - r.top) / r.height) * img.bmp.height);
    const [R, G, B, A] = c.getContext('2d')!.getImageData(x, y, 1, 1).data;
    if (!A) return;
    const col = rgba(R, G, B, A);
    const s = useEditor.getState();
    s.setColor(e.button === 2 || e.shiftKey ? 'secondary' : 'primary', col);
    s.useColor(col, useSettings.getState().recentMax);
  };

  const z = ZOOMS[zoom];
  return (
    <section className="panel ref-panel" data-testid="reference-panel">
      <div className="panel-title">
        <button className="link" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} Reference</button>
        {open && img && (
          <span className="row">
            <button className="icon-btn" aria-label="Zoom reference out" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>−</button>
            <span className="small muted">{z ? `${z}×` : 'fit'}</span>
            <button className="icon-btn" aria-label="Zoom reference in" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)}>+</button>
          </span>
        )}
      </div>
      {open && (img ? (
        <>
          <div className={'ref-box' + (z ? ' scroll' : '')}>
            <img src={img.url} alt={`Reference: ${img.name}`} className={smooth ? '' : 'pixelated'} onClick={pick} onContextMenu={(e) => { e.preventDefault(); pick(e); }}
              title="Click to pick the primary colour (Shift or right-click: secondary)" style={size(img.bmp, z)} />
          </div>
          <div className="row small">
            <span className="muted grow" title={img.name}>{img.name} · {img.bmp.width}×{img.bmp.height}</span>
            <label className="check"><input type="checkbox" checked={smooth} onChange={(e) => setSmooth(e.target.checked)} /> Smooth</label>
            <button className="link small" onClick={load}>Replace</button>
            <button className="link small danger" onClick={async () => { await setReference(drawingId, null); if (img) URL.revokeObjectURL(img.url); setImg(null); }}>Remove</button>
          </div>
        </>
      ) : (
        <div className="stack">
          <p className="muted small">Keep a picture beside your work and pick colours from it. It stays on this device and isn’t part of the drawing.</p>
          <button onClick={load}><Icon name="image" size={15} /> Choose an image…</button>
        </div>
      ))}
    </section>
  );
}
