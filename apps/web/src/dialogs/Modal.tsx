import { ReactNode, useEffect, useRef } from 'react';
import { Raster } from '@pp/core';
import { Icon } from '../components/Icon';

export function Modal({ title, onClose, children, footer, wide }: {
  title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={16} /></button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

/** Pixel-crisp preview of a raster on a checkerboard. */
export function RasterPreview({ raster, max = 256 }: { raster: Raster | null; max?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !raster) return;
    c.width = raster.width; c.height = raster.height;
    c.getContext('2d')!.putImageData(new ImageData(raster.toRGBABytes() as Uint8ClampedArray<ArrayBuffer>, raster.width, raster.height), 0, 0);
  }, [raster]);
  if (!raster) return <div className="raster-preview empty" style={{ width: max, height: max }} />;
  const scale = Math.max(1, Math.floor(max / Math.max(raster.width, raster.height)));
  const s = Math.min(scale * raster.width, max) / raster.width;
  return <canvas ref={ref} className="raster-preview" style={{ width: raster.width * s, height: raster.height * s }} />;
}
