import { RGBA, blendOver } from './color';

/** A plain in-memory image of packed RGBA pixels (0xRRGGBBAA), row-major. */
export class Raster {
  readonly data: Uint32Array;
  constructor(readonly width: number, readonly height: number, data?: Uint32Array) {
    this.data = data ?? new Uint32Array(width * height);
    if (this.data.length !== width * height) throw new Error('Raster size mismatch');
  }
  inBounds(x: number, y: number) {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }
  get(x: number, y: number): RGBA {
    return this.inBounds(x, y) ? this.data[y * this.width + x] : 0;
  }
  set(x: number, y: number, c: RGBA) {
    if (this.inBounds(x, y)) this.data[y * this.width + x] = c >>> 0;
  }
  clone() {
    return new Raster(this.width, this.height, this.data.slice());
  }
  fill(c: RGBA) {
    this.data.fill(c >>> 0);
    return this;
  }
  /** Draw `src` over this raster at (dx, dy) with opacity. */
  drawOver(src: Raster, dx = 0, dy = 0, opacity = 1) {
    for (let y = 0; y < src.height; y++) {
      const ty = y + dy;
      if (ty < 0 || ty >= this.height) continue;
      for (let x = 0; x < src.width; x++) {
        const tx = x + dx;
        if (tx < 0 || tx >= this.width) continue;
        const c = src.data[y * src.width + x];
        if ((c & 255) === 0) continue;
        const i = ty * this.width + tx;
        this.data[i] = blendOver(this.data[i], c, opacity);
      }
    }
    return this;
  }
  /** Bounding box of non-transparent pixels, or null if empty. */
  contentBounds(): { x: number; y: number; w: number; h: number } | null {
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
    for (let y = 0; y < this.height; y++)
      for (let x = 0; x < this.width; x++)
        if ((this.data[y * this.width + x] & 255) !== 0) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
    return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }
  /** Convert to bytes in RGBA order (what ImageData and PNG encoders use). */
  toRGBABytes(): Uint8ClampedArray {
    const out = new Uint8ClampedArray(this.width * this.height * 4);
    for (let i = 0; i < this.data.length; i++) {
      const c = this.data[i];
      out[i * 4] = c >>> 24;
      out[i * 4 + 1] = (c >>> 16) & 255;
      out[i * 4 + 2] = (c >>> 8) & 255;
      out[i * 4 + 3] = c & 255;
    }
    return out;
  }
  static fromRGBABytes(width: number, height: number, bytes: ArrayLike<number>): Raster {
    const r = new Raster(width, height);
    for (let i = 0; i < r.data.length; i++)
      r.data[i] = ((bytes[i * 4] << 24) | (bytes[i * 4 + 1] << 16) | (bytes[i * 4 + 2] << 8) | bytes[i * 4 + 3]) >>> 0;
    return r;
  }
}

/** Composite a stack of rasters (bottom first). */
export function composite(width: number, height: number, layers: { raster: Raster; opacity: number; visible: boolean }[]): Raster {
  const out = new Raster(width, height);
  for (const l of layers) if (l.visible && l.opacity > 0) out.drawOver(l.raster, 0, 0, l.opacity);
  return out;
}
