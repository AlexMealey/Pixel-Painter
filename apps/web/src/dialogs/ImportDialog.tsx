import { useEffect, useMemo, useState } from 'react';
import { Raster, importImage, ImportOptions, FitMode, Resample, Dither, BUILTIN_PALETTES, MAX_CANVAS, SIZE_PRESETS } from '@pp/core';
import { SkinId, detectSkin, isSkin, templateById, textureScale } from '@pp/mc';
import { Modal, RasterPreview } from './Modal';
import { useLibrary } from '../store/library';
import { useEditor } from '../editor/state';

export type ImportTarget = 'layer' | 'reference' | 'resize-canvas';

export interface ImportResult {
  raster: Raster;
  target: ImportTarget;
  name: string;
  /** Show the drawing on this player model. */
  skin?: SkinId;
}

/**
 * Bring an image into the drawing: scale to the canvas, a preset or a custom size, choose how to
 * handle aspect ratio and colours, and place it as a normal or reference layer.
 */
export function ImportDialog({ source, name, canvas, template, onImport, onClose }: {
  source: Raster; name: string; canvas: { width: number; height: number };
  /** The template (3D model) the drawing has now. */
  template?: string;
  onImport: (r: ImportResult) => void; onClose: () => void;
}) {
  const palettes = useLibrary((s) => s.palettes);
  const activePalette = useEditor((s) => s.activePaletteId);
  const [sizeMode, setSizeMode] = useState<'canvas' | 'original' | 'preset' | 'custom'>(() => (
    // a skin only works at its own size, unless the canvas is made for skins
    detectSkin(source) && !textureScale({ width: 64, height: 64 }, canvas.width, canvas.height) ? 'original' : 'canvas'));
  const [useSkin, setUseSkin] = useState(true);
  const [preset, setPreset] = useState(SIZE_PRESETS[1].id);
  const [cw, setCw] = useState(canvas.width);
  const [ch, setCh] = useState(canvas.height);
  const [fit, setFit] = useState<FitMode>('fit');
  const [resample, setResample] = useState<Resample>('box');
  const [colorKind, setColorKind] = useState<'keep' | 'quantize' | 'palette'>('keep');
  const [colors, setColors] = useState(16);
  const [paletteId, setPaletteId] = useState(activePalette);
  const [dither, setDither] = useState<Dither>('none');
  const [binaryAlpha, setBinaryAlpha] = useState(true);
  const [target, setTarget] = useState<ImportTarget>('layer');

  const size = useMemo(() => {
    const clamp = (n: number) => Math.max(1, Math.min(MAX_CANVAS, Math.round(n) || 1));
    if (sizeMode === 'canvas') return { width: canvas.width, height: canvas.height };
    if (sizeMode === 'original') return { width: clamp(source.width), height: clamp(source.height) };
    if (sizeMode === 'preset') { const p = SIZE_PRESETS.find((x) => x.id === preset)!; return { width: p.width, height: p.height }; }
    return { width: clamp(cw), height: clamp(ch) };
  }, [sizeMode, preset, cw, ch, canvas, source]);

  const allPalettes = [...BUILTIN_PALETTES, ...palettes];
  const opts: ImportOptions = {
    ...size, fit, resample, dither,
    color: colorKind === 'keep' ? { kind: 'keep' } : colorKind === 'quantize' ? { kind: 'quantize', colors } : { kind: 'palette', palette: (allPalettes.find((p) => p.id === paletteId) ?? BUILTIN_PALETTES[1]).colors },
    alphaThreshold: binaryAlpha ? 128 : null,
  };
  const [result, setResult] = useState<Raster | null>(null);
  const key = JSON.stringify({ ...opts, color: colorKind, colors, paletteId });
  useEffect(() => {
    const t = setTimeout(() => setResult(importImage(source, opts)), 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, source]);

  const sizeDiffers = size.width !== canvas.width || size.height !== canvas.height;
  useEffect(() => { if (sizeDiffers && target !== 'resize-canvas') setTarget('resize-canvas'); if (!sizeDiffers && target === 'resize-canvas') setTarget('layer'); }, [sizeDiffers]); // eslint-disable-line react-hooks/exhaustive-deps

  // a drawing without a 3D model, or with a skin's, gets the one that suits the image
  const fills = Math.max(size.width, canvas.width) === size.width && Math.max(size.height, canvas.height) === size.height;
  const skin = useMemo(() => (result && fills && (!template || isSkin(template)) ? detectSkin(result) : null), [result, fills, template]);
  const offerSkin = target !== 'reference' ? skin : null;

  return (
    <Modal
      title={`Import “${name}”`}
      wide
      onClose={onClose}
      footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={!result} onClick={() => result && onImport({ raster: result, target, name, skin: useSkin && offerSkin ? offerSkin : undefined })}>Import</button></>}
    >
      <div className="import-grid">
        <div className="import-previews">
          <figure><RasterPreview raster={source} max={200} /><figcaption>Original {source.width} × {source.height}</figcaption></figure>
          <figure><RasterPreview raster={result} max={200} /><figcaption>Result {size.width} × {size.height}</figcaption></figure>
        </div>
        <div className="import-options">
          <fieldset>
            <legend>Size</legend>
            <label className="radio"><input type="radio" checked={sizeMode === 'canvas'} onChange={() => setSizeMode('canvas')} /> Fit this canvas ({canvas.width} × {canvas.height})</label>
            <label className="radio"><input type="radio" checked={sizeMode === 'preset'} onChange={() => setSizeMode('preset')} /> Preset
              <select value={preset} onChange={(e) => { setPreset(e.target.value); setSizeMode('preset'); }}>
                {SIZE_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.group}: {p.name}</option>)}
              </select>
            </label>
            <label className="radio"><input type="radio" checked={sizeMode === 'custom'} onChange={() => setSizeMode('custom')} /> Custom
              <input type="number" min={1} max={MAX_CANVAS} value={cw} onChange={(e) => { setCw(+e.target.value); setSizeMode('custom'); }} /> ×
              <input type="number" min={1} max={MAX_CANVAS} value={ch} onChange={(e) => { setCh(+e.target.value); setSizeMode('custom'); }} />
            </label>
            <label className="radio"><input type="radio" checked={sizeMode === 'original'} onChange={() => setSizeMode('original')} /> Original size{source.width > MAX_CANVAS || source.height > MAX_CANVAS ? ` (clamped to ${MAX_CANVAS})` : ''}</label>
          </fieldset>
          <fieldset>
            <legend>Aspect ratio &amp; sampling</legend>
            <div className="seg">
              {(['fit', 'fill', 'stretch'] as FitMode[]).map((f) => (
                <button key={f} className={fit === f ? 'active' : ''} onClick={() => setFit(f)}>{f === 'fit' ? 'Fit (letterbox)' : f === 'fill' ? 'Fill (crop)' : 'Stretch'}</button>
              ))}
            </div>
            <label className="field">Downscale
              <select value={resample} onChange={(e) => setResample(e.target.value as Resample)}>
                <option value="box">Average (best for photos)</option>
                <option value="nearest">Nearest (best for pixel art)</option>
                <option value="bilinear">Bilinear</option>
              </select>
            </label>
            <label className="check"><input type="checkbox" checked={binaryAlpha} onChange={(e) => setBinaryAlpha(e.target.checked)} /> Hard edges (no semi-transparent pixels)</label>
          </fieldset>
          <fieldset>
            <legend>Colours</legend>
            <label className="radio"><input type="radio" checked={colorKind === 'keep'} onChange={() => setColorKind('keep')} /> Keep colours</label>
            <label className="radio"><input type="radio" checked={colorKind === 'quantize'} onChange={() => setColorKind('quantize')} /> Reduce to
              <input type="number" min={2} max={256} value={colors} onChange={(e) => { setColors(Math.max(2, Math.min(256, +e.target.value))); setColorKind('quantize'); }} /> colours
            </label>
            <label className="radio"><input type="radio" checked={colorKind === 'palette'} onChange={() => setColorKind('palette')} /> Map to palette
              <select value={paletteId} onChange={(e) => { setPaletteId(e.target.value); setColorKind('palette'); }}>
                {allPalettes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            {colorKind !== 'keep' && (
              <label className="field">Dithering
                <select value={dither} onChange={(e) => setDither(e.target.value as Dither)}>
                  <option value="none">None</option>
                  <option value="ordered">Ordered (Bayer)</option>
                  <option value="floyd-steinberg">Floyd–Steinberg</option>
                </select>
              </label>
            )}
          </fieldset>
          <fieldset>
            <legend>Place as</legend>
            {sizeDiffers ? (
              <label className="radio"><input type="radio" checked readOnly /> New layer, and resize the canvas to {size.width} × {size.height} (anchored top-left)</label>
            ) : (
              <>
                <label className="radio"><input type="radio" checked={target === 'layer'} onChange={() => setTarget('layer')} /> New layer</label>
                <label className="radio"><input type="radio" checked={target === 'reference'} onChange={() => setTarget('reference')} /> Reference layer (faded, never exported)</label>
              </>
            )}
            {offerSkin && <label className="check"><input type="checkbox" checked={useSkin} onChange={(e) => setUseSkin(e.target.checked)} /> This looks like a {offerSkin === 'skin-slim' ? 'slim' : 'classic'} player skin: use the 3D model “{templateById(offerSkin)!.name}”</label>}
          </fieldset>
        </div>
      </div>
    </Modal>
  );
}
