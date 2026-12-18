import { useEffect, useMemo, useState } from 'react';
import { zipSync, strToU8 } from 'fflate';
import {
  Drawing, exportPng, renderFrames, encodeGif, buildSpritesheet, encodePng, toSvg, writeAseprite, flatten, SheetLayout,
} from '@pp/core';
import { Modal } from './Modal';
import { saveFile, PNG_TYPE, GIF_TYPE, SVG_TYPE, ASE_TYPE, ZIP_TYPE } from '../io/files';
import { useEditor, toast } from '../editor/state';

type Format = 'png' | 'gif' | 'sheet' | 'svg' | 'aseprite';
const FORMATS: [Format, string, string][] = [
  ['png', 'PNG', 'The current frame as an image.'],
  ['gif', 'GIF', 'Animated GIF of every frame (1-bit transparency).'],
  ['sheet', 'Spritesheet', 'Every frame in one PNG, optionally with JSON for game engines.'],
  ['svg', 'SVG', 'The current frame as sharp vector squares, for print and the web.'],
  ['aseprite', 'Aseprite', 'Layers, frames and timing, to open in Aseprite.'],
];
const SCALES = [1, 2, 4, 8, 16, 32];
const MAX_SIDE = 4096;

interface Output { blob: Blob; name: string; type: typeof PNG_TYPE; preview: boolean }

/** Export the drawing in any supported format. Reference layers and hidden layers are left out of images. */
export function ExportDialog({ drawing, onClose }: { drawing: Drawing; onClose: () => void }) {
  const frameCount = drawing.frames().length;
  const [format, setFormat] = useState<Format>(frameCount > 1 ? 'gif' : 'png');
  const [scale, setScale] = useState(1);
  const [layout, setLayout] = useState<SheetLayout>('row');
  const [columns, setColumns] = useState(Math.ceil(Math.sqrt(frameCount)));
  const [padding, setPadding] = useState(0);
  const [json, setJson] = useState(true);
  const [loop, setLoop] = useState(true);
  const name = drawing.name;
  const suffix = scale > 1 ? `@${scale}x` : '';

  const out: Output | { error: string } = useMemo(() => {
    try {
      const frameId = useEditor.getState().frameId;
      switch (format) {
        case 'png':
          return { blob: blob(exportPng(drawing, frameId, scale), 'image/png'), name: `${name}${suffix}.png`, type: PNG_TYPE, preview: true };
        case 'gif': {
          const frames = renderFrames(drawing).map((f) => ({ raster: f.raster, delay: f.duration }));
          return { blob: blob(encodeGif(frames, { scale, loop: loop ? 0 : -1 }), 'image/gif'), name: `${name}${suffix}.gif`, type: GIF_TYPE, preview: true };
        }
        case 'sheet': {
          const sheet = buildSpritesheet(renderFrames(drawing), { layout, columns, padding, scale, name });
          if (sheet.raster.width > MAX_SIDE * 2 || sheet.raster.height > MAX_SIDE * 2) return { error: 'That sheet would be too large; use a smaller scale or a grid.' };
          const png = encodePng(sheet.raster);
          if (!json) return { blob: blob(png, 'image/png'), name: `${name}${suffix}.png`, type: PNG_TYPE, preview: true };
          const zip = zipSync({ [`${name}.png`]: png, [`${name}.json`]: strToU8(JSON.stringify(sheet.json, null, 2)) });
          return { blob: blob(zip, 'application/zip'), name: `${name}${suffix}-sheet.zip`, type: ZIP_TYPE, preview: false, png } as Output;
        }
        case 'svg':
          return { blob: new Blob([toSvg(flatten(drawing, frameId), scale)], { type: 'image/svg+xml' }), name: `${name}.svg`, type: SVG_TYPE, preview: true };
        case 'aseprite':
          return { blob: blob(writeAseprite(drawing), 'application/x-aseprite'), name: `${name}.aseprite`, type: ASE_TYPE, preview: false };
      }
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [format, scale, layout, columns, padding, json, loop, drawing, name, suffix]);

  // preview image (for the sheet zip, the PNG inside it)
  const [url, setUrl] = useState('');
  useEffect(() => {
    if ('error' in out) return setUrl('');
    const png = (out as Output & { png?: Uint8Array }).png;
    const src = out.preview ? out.blob : png ? blob(png, 'image/png') : null;
    if (!src) return setUrl('');
    const u = URL.createObjectURL(src);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [out]);

  const scaled = format !== 'svg' && format !== 'aseprite';
  const maxScale = Math.max(1, Math.floor(MAX_SIDE / Math.max(drawing.width, drawing.height)));
  const save = async () => {
    if ('error' in out) return;
    try {
      await saveFile(out.blob, out.name, out.type);
      onClose();
    } catch (e) {
      toast('Export failed: ' + (e as Error).message, 'error');
    }
  };

  return (
    <Modal title="Export" onClose={onClose} wide
      footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={'error' in out} onClick={save}>Export {FORMATS.find((f) => f[0] === format)![1]}</button></>}>
      <div className="export">
        <div className="stack">
          <div className="seg wrap" role="radiogroup" aria-label="Format">
            {FORMATS.map(([f, label]) => (
              <button key={f} role="radio" aria-checked={format === f} className={format === f ? 'active' : ''} onClick={() => setFormat(f)}>{label}</button>
            ))}
          </div>
          <p className="muted small">{FORMATS.find((f) => f[0] === format)![2]}{format === 'png' || format === 'svg' ? ` (frame ${drawing.frames().findIndex((f) => f.id === useEditor.getState().frameId) + 1} of ${frameCount})` : ''}</p>
          {scaled && (
            <label className="field">Scale
              <select value={scale} onChange={(e) => setScale(+e.target.value)}>
                {SCALES.filter((s) => s <= maxScale).map((s) => <option key={s} value={s}>{s}× ({drawing.width * s} × {drawing.height * s})</option>)}
              </select>
            </label>
          )}
          {format === 'svg' && (
            <label className="field">Size in the file
              <select value={scale} onChange={(e) => setScale(+e.target.value)}>
                {SCALES.map((s) => <option key={s} value={s}>{s} unit{s > 1 ? 's' : ''} per pixel</option>)}
              </select>
            </label>
          )}
          {format === 'gif' && <label className="check"><input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> Loop forever</label>}
          {format === 'sheet' && (
            <>
              <label className="field">Layout
                <select value={layout} onChange={(e) => setLayout(e.target.value as SheetLayout)}>
                  <option value="row">One row</option><option value="column">One column</option><option value="grid">Grid</option>
                </select>
              </label>
              {layout === 'grid' && <label className="field">Columns<input type="number" min={1} max={frameCount} value={columns} onChange={(e) => setColumns(Math.max(1, +e.target.value))} /></label>}
              <label className="field">Space between frames (px)<input type="number" min={0} max={64} value={padding} onChange={(e) => setPadding(Math.max(0, +e.target.value))} /></label>
              <label className="check"><input type="checkbox" checked={json} onChange={(e) => setJson(e.target.checked)} /> Include JSON frame data (zip)</label>
            </>
          )}
          {'error' in out ? <p className="error">{out.error}</p> : <p className="muted small">{out.name} · {(out.blob.size / 1024).toFixed(1)} KB</p>}
        </div>
        <div className="export-preview">
          {url ? <img src={url} alt="Export preview" data-testid="export-preview" /> : <span className="muted small">{format === 'aseprite' ? 'Opens with all layers and frames in Aseprite.' : ''}</span>}
        </div>
      </div>
    </Modal>
  );
}

function blob(b: Uint8Array, type: string) {
  return new Blob([b as Uint8Array<ArrayBuffer>], { type });
}
