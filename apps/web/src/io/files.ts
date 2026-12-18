/**
 * Save/open real files. Chromium (and the installed PWA) uses the File System Access API so Ctrl+S
 * writes back to the same file; other browsers fall back to download / file picker.
 */

type PickerType = { description: string; accept: Record<string, string[]> };

export const PXP_TYPE: PickerType = { description: 'Pixel Painter project', accept: { 'application/x-pixel-painter': ['.pxp'] } };
export const PNG_TYPE: PickerType = { description: 'PNG image', accept: { 'image/png': ['.png'] } };
export const IMAGE_TYPES: PickerType = { description: 'Images', accept: { 'image/*': ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'] } };
export const GIF_TYPE: PickerType = { description: 'GIF animation', accept: { 'image/gif': ['.gif'] } };
export const SVG_TYPE: PickerType = { description: 'SVG image', accept: { 'image/svg+xml': ['.svg'] } };
export const ASE_TYPE: PickerType = { description: 'Aseprite file', accept: { 'application/x-aseprite': ['.aseprite', '.ase'] } };
export const ZIP_TYPE: PickerType = { description: 'Zip archive', accept: { 'application/zip': ['.zip'] } };
export const DRAWING_TYPES: PickerType = { description: 'Drawings', accept: { 'application/x-pixel-painter': ['.pxp'], 'application/x-aseprite': ['.aseprite', '.ase'] } };
export const PACK_TYPES: PickerType = { description: 'Resource pack or Minecraft .jar', accept: { 'application/zip': ['.zip', '.jar'] } };
export const PALETTE_TYPES: PickerType = { description: 'Palettes', accept: { 'text/plain': ['.gpl', '.pal', '.hex', '.txt'] } };

interface FsWindow {
  showSaveFilePicker?: (o: { suggestedName?: string; types?: PickerType[] }) => Promise<FileSystemFileHandle>;
  showOpenFilePicker?: (o: { types?: PickerType[]; multiple?: boolean }) => Promise<FileSystemFileHandle[]>;
}
const fsw = window as unknown as FsWindow;

export const hasFileSystemAccess = () => typeof fsw.showSaveFilePicker === 'function';

/** Write to an existing handle if we have permission, otherwise ask where to save. Returns the handle used. */
export async function saveFile(data: Blob, suggestedName: string, type: PickerType, handle?: FileSystemFileHandle | null): Promise<FileSystemFileHandle | null> {
  if (hasFileSystemAccess()) {
    try {
      let h = handle ?? null;
      if (h) {
        const perm = await (h as unknown as { requestPermission(o: object): Promise<string> }).requestPermission({ mode: 'readwrite' });
        if (perm !== 'granted') h = null;
      }
      if (!h) h = await fsw.showSaveFilePicker!({ suggestedName, types: [type] });
      const w = await h.createWritable();
      await w.write(data);
      await w.close();
      return h;
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return null;
      throw e;
    }
  }
  download(data, suggestedName);
  return null;
}

export function download(data: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export interface OpenedFile { name: string; file: File; handle: FileSystemFileHandle | null }

export async function openFile(type: PickerType): Promise<OpenedFile | null> {
  if (typeof fsw.showOpenFilePicker === 'function') {
    try {
      const [h] = await fsw.showOpenFilePicker({ types: [type] });
      const file = await h.getFile();
      return { name: file.name, file, handle: h };
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return null;
      throw e;
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = Object.values(type.accept).flat().join(',');
    input.onchange = () => {
      const file = input.files?.[0];
      resolve(file ? { name: file.name, file, handle: null } : null);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** Files the installed PWA was launched with (manifest file_handlers). */
export function onLaunchFiles(fn: (files: OpenedFile[]) => void) {
  const lq = (window as unknown as { launchQueue?: { setConsumer(cb: (p: { files: FileSystemFileHandle[] }) => void): void } }).launchQueue;
  lq?.setConsumer(async (params) => {
    if (!params.files?.length) return;
    const files = await Promise.all(params.files.map(async (h) => ({ name: h.name, file: await h.getFile(), handle: h })));
    fn(files);
  });
}

export async function decodeImageFile(file: Blob): Promise<ImageData> {
  const bmp = await createImageBitmap(file);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, bmp.width, bmp.height);
}

export const baseName = (name: string) => name.replace(/\.[^.]+$/, '');
