import { test, expect, Page } from '@playwright/test';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { Raster, encodePng, decodePng, readAseprite, rgba } from '@pp/core';
import { startGuestDrawing, click, setColor, RED, px } from './helpers';

const BLUE = 0x0000ffff;

/** Capture files the app saves (instead of the native save dialog) and use plain file inputs for opening. */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.__saved = [];
    w.showSaveFilePicker = async ({ suggestedName }: { suggestedName: string }) => ({
      name: suggestedName,
      createWritable: async () => ({
        write: async (b: Blob) => { w.__saved.push({ name: suggestedName, bytes: Array.from(new Uint8Array(await b.arrayBuffer())) }); },
        close: async () => {},
      }),
      requestPermission: async () => 'granted',
    });
    delete w.showOpenFilePicker;
  });
});

async function lastSaved(page: Page, name: RegExp) {
  await expect.poll(() => page.evaluate(() => (window as any).__saved.map((s: any) => s.name))).toContainEqual(expect.stringMatching(name));
  const s = await page.evaluate(() => (window as any).__saved.at(-1));
  return { name: s.name as string, bytes: new Uint8Array(s.bytes as number[]) };
}
const state = (page: Page) => page.evaluate(() => {
  const pp = (window as any).__pp, s = pp.editor.getState();
  return { frameId: s.frameId, onion: s.onion, frames: pp.drawing.frames(), layers: pp.drawing.layers().map((l: any) => l.name), guide: pp.drawing.meta.get('guide') };
});
const pixelIn = (page: Page, frame: number, x: number, y: number) => page.evaluate(([frame, x, y]) => {
  const pp = (window as any).__pp, s = pp.editor.getState();
  return pp.drawing.getPixel(s.layerId, pp.drawing.frames()[frame].id, x, y);
}, [frame, x, y]);
/** Colour shown on screen at the centre of art pixel (x, y). */
const screenColor = async (page: Page, x: number, y: number) => {
  const [sx, sy] = await px(page, x, y);
  return page.evaluate(([sx, sy]) => {
    const c = document.querySelector('canvas.canvas') as HTMLCanvasElement;
    const r = c.getBoundingClientRect(), k = c.width / r.width;
    return Array.from(c.getContext('2d')!.getImageData(Math.round((sx - r.left) * k), Math.round((sy - r.top) * k), 1, 1).data);
  }, [sx, sy]);
};
async function twoFrames(page: Page) {
  await setColor(page, 'primary', RED);
  await click(page, 1, 1);
  await page.keyboard.press('Alt+d');
  await setColor(page, 'primary', BLUE);
  await click(page, 2, 2);
}

test('animation: frames, timing, onion skin, playback, and a GIF that Chromium decodes', async ({ page }) => {
  await startGuestDrawing(page);
  await twoFrames(page);
  let st = await state(page);
  expect(st.frames).toHaveLength(2);
  expect(st.frameId).toBe(st.frames[1].id);
  expect([await pixelIn(page, 1, 1, 1), await pixelIn(page, 1, 2, 2), await pixelIn(page, 0, 2, 2)]).toEqual([RED, BLUE, 0]);

  await page.getByLabel('Frame duration (ms)').fill('250');
  await page.getByLabel('Frame duration (ms)').press('Enter');
  await expect.poll(async () => (await state(page)).frames.map((f: any) => f.duration)).toEqual([100, 250]);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await state(page)).frames[1].duration).toBe(100);
  await page.keyboard.press('Control+Shift+z');

  // onion skin on frame 1 shows the next frame (blue tint) where frame 1 is empty
  await page.keyboard.press(',');
  const plain = await screenColor(page, 2, 2);
  await page.keyboard.press('o');
  await expect.poll(async () => (await screenColor(page, 2, 2)).join()).not.toBe(plain.join());
  const tinted = await screenColor(page, 2, 2);
  expect(tinted[2]).toBeGreaterThan(tinted[0]);

  await page.keyboard.press('p');
  const seen = new Set<string>();
  await expect.poll(async () => { seen.add((await state(page)).frameId); return seen.size; }, { timeout: 3000 }).toBe(2);
  await page.keyboard.press('p');
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();

  await page.keyboard.press('Control+e');
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await expect(dialog.getByRole('radio', { name: 'GIF' })).toHaveAttribute('aria-checked', 'true');
  // decode our GIF with the browser's own decoder: frame count, timing and colours
  const decoded = await dialog.getByTestId('export-preview').evaluate(async (img: HTMLImageElement) => {
    const data = await (await fetch(img.src)).arrayBuffer();
    const dec = new (window as any).ImageDecoder({ data, type: 'image/gif' });
    await dec.tracks.ready;
    const out = [];
    for (let i = 0; i < dec.tracks.selectedTrack.frameCount; i++) {
      const { image } = await dec.decode({ frameIndex: i });
      const c = new OffscreenCanvas(image.displayWidth, image.displayHeight);
      const ctx = c.getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      const at = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data);
      out.push({ w: image.displayWidth, ms: image.duration / 1000, p11: at(1, 1), p22: at(2, 2), p00: at(0, 0) });
      image.close();
    }
    return out;
  });
  expect(decoded).toEqual([
    { w: 8, ms: 100, p11: [255, 0, 0, 255], p22: [0, 0, 0, 0], p00: [0, 0, 0, 0] },
    { w: 8, ms: 250, p11: [255, 0, 0, 255], p22: [0, 0, 255, 255], p00: [0, 0, 0, 0] },
  ]);
  await dialog.getByRole('button', { name: 'Export GIF' }).click();
  const gif = await lastSaved(page, /\.gif$/);
  expect(gif.name).toBe('Untitled.gif');
  expect(strFromU8(gif.bytes.subarray(0, 6))).toBe('GIF89a');
});

test('spritesheet, SVG and Aseprite exports; Aseprite files open as drawings', async ({ page }) => {
  await startGuestDrawing(page);
  await twoFrames(page);
  const dialog = page.getByRole('dialog', { name: 'Export' });
  const exportAs = async (format: string, file: RegExp) => {
    await page.keyboard.press('Control+e');
    await dialog.getByRole('radio', { name: format }).click();
    await dialog.getByRole('button', { name: `Export ${format}` }).click();
    return lastSaved(page, file);
  };

  const sheet = unzipSync((await exportAs('Spritesheet', /-sheet\.zip$/)).bytes);
  const img = decodePng(sheet['Untitled.png']);
  expect([img.width, img.height, img.get(9, 1), img.get(10, 2)]).toEqual([16, 8, RED, BLUE]);
  expect(JSON.parse(strFromU8(sheet['Untitled.json'])).frames[1].frame).toEqual({ x: 8, y: 0, w: 8, h: 8 });

  const svg = strFromU8((await exportAs('SVG', /\.svg$/)).bytes);
  expect(svg).toContain('<path fill="#0000ff" d="M2 2h1v1h-1z"/>');

  const ase = await exportAs('Aseprite', /\.aseprite$/);
  const back = readAseprite(ase.bytes);
  expect(back.frames()).toHaveLength(2);

  await page.getByRole('button', { name: 'File', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Open .pxp / Aseprite…' }).click();
  await (await chooser).setFiles({ name: 'walk cycle.aseprite', mimeType: 'application/octet-stream', buffer: Buffer.from(ase.bytes) });
  await expect(page.getByRole('button', { name: 'walk cycle', exact: true })).toBeVisible();
  const st = await state(page);
  expect(st.frames).toHaveLength(2);
  expect(await pixelIn(page, 1, 2, 2)).toBe(BLUE);
});

test('Minecraft skin: UV guide, labels, 3D preview, texture path and a resource pack', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await page.getByRole('button', { name: '+ New drawing' }).click();
  await page.getByRole('tab', { name: 'Minecraft' }).click();
  await page.getByRole('button', { name: /Player skin \(classic\)/ }).click();
  await expect(page.getByLabel('Name')).toHaveValue('Player skin (classic)');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await page.keyboard.press('b'); // drawings open with the Hand
  const st = await state(page);
  expect([st.layers, st.guide]).toEqual([['UV guide', 'Texture'], 'skin-classic']);

  await expect(page.locator('.uv-face', { hasText: 'Head · front' })).toBeVisible();
  const faces = page.getByTestId('preview-3d').locator('.face3d');
  await expect(faces).toHaveCount(72);
  await page.getByLabel('Outer layer').uncheck();
  await expect(faces).toHaveCount(36);
  await page.keyboard.press('Shift+L');
  await expect(page.locator('.uv-face')).toHaveCount(0);

  await setColor(page, 'primary', RED);
  await click(page, 9, 9); // head front
  await page.getByLabel('Texture path in the resource pack').fill('Bad Path');
  await expect(page.getByText('Use lowercase letters')).toBeVisible();
  await page.getByLabel('Texture path in the resource pack').fill('entity/player/wide/steve');
  await page.getByLabel('Texture path in the resource pack').press('Enter');

  await page.getByRole('button', { name: 'Resource pack…' }).click();
  const dialog = page.getByRole('dialog', { name: /Resource pack/ });
  await expect(dialog.getByLabel('Texture path for Player skin (classic)')).toHaveValue('entity/player/wide/steve');
  await dialog.getByLabel('Minecraft version').selectOption({ label: 'Java 1.20 – 1.20.1 (format 15)' });
  await dialog.getByLabel('Pack icon').selectOption({ label: 'Player skin (classic)' });
  await dialog.getByRole('button', { name: /Build pack/ }).click();
  const zip = unzipSync((await lastSaved(page, /\.zip$/)).bytes);
  await expect(dialog.getByText(/Pack saved with 3 files/)).toBeVisible();
  expect(JSON.parse(strFromU8(zip['pack.mcmeta'])).pack.pack_format).toBe(15);
  const skin = decodePng(zip['assets/minecraft/textures/entity/player/wide/steve.png']);
  expect([skin.width, skin.get(9, 9), skin.get(10, 10)]).toEqual([64, RED, 0]); // the guide layer is not exported
  expect(decodePng(zip['pack.png']).width).toBe(64);
});

test('import an animated texture from a pack, preview a block in 3D, and reuse a drawing as a template', async ({ page }) => {
  const strip = new Raster(16, 48);
  strip.drawOver(new Raster(16, 16).fill(RED), 0, 0);
  strip.drawOver(new Raster(16, 16).fill(BLUE), 0, 16);
  strip.drawOver(new Raster(16, 16).fill(rgba(0, 255, 0)), 0, 32);
  const pack = zipSync({
    'pack.mcmeta': strToU8('{"pack":{"pack_format":46,"description":"x"}}'),
    'assets/minecraft/textures/block/magma.png': encodePng(strip),
    'assets/minecraft/textures/block/magma.png.mcmeta': strToU8('{"animation":{"frametime":4}}'),
    'assets/minecraft/textures/block/stone.png': encodePng(new Raster(16, 16).fill(rgba(120, 120, 120))),
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await page.getByRole('button', { name: 'Resource pack' }).click();
  const dialog = page.getByRole('dialog', { name: /Resource pack/ });
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Import from a pack or .jar…' }).click();
  await (await chooser).setFiles({ name: 'vanilla.zip', mimeType: 'application/zip', buffer: Buffer.from(pack) });
  await expect(dialog.getByText('2 textures found')).toBeVisible();
  await dialog.getByLabel('Search textures').fill('block/');
  await dialog.getByRole('checkbox', { name: /block\/magma/ }).check();
  await dialog.getByRole('checkbox', { name: /block\/stone/ }).check();
  await dialog.getByRole('button', { name: 'Import 2 as drawings' }).click();
  await expect(dialog.getByLabel('Texture path for magma')).toHaveValue('block/magma');
  await expect(dialog.getByLabel('Texture path for stone')).toHaveValue('block/stone');
  await dialog.getByRole('button', { name: 'Close' }).last().click();

  await page.locator('.card', { hasText: 'magma' }).locator('.card-main').click();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await page.keyboard.press('b'); // drawings open with the Hand
  const st = await state(page);
  expect(st.frames.map((f: any) => f.duration)).toEqual([200, 200, 200]);
  expect(await pixelIn(page, 2, 0, 0)).toBe(rgba(0, 255, 0));
  await expect(page.getByTestId('preview-3d').locator('.face3d')).toHaveCount(6);
  await expect(page.getByText('3 frames: exported as an animated texture.')).toBeVisible();

  await page.getByRole('button', { name: 'Back to projects' }).click();
  await page.locator('.card', { hasText: 'stone' }).getByRole('button', { name: 'Use as template' }).click();
  await expect(page.locator('.card', { hasText: 'stone' })).toContainText('template');
  await page.getByRole('button', { name: '+ New drawing' }).click();
  await page.getByRole('tab', { name: /My templates/ }).click();
  await page.getByRole('option', { name: /stone/ }).click();
  await page.getByLabel('Name').fill('cracked stone');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('button', { name: 'cracked stone', exact: true })).toBeVisible();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await page.keyboard.press('b'); // drawings open with the Hand
  expect(await pixelIn(page, 0, 5, 5)).toBe(rgba(120, 120, 120));
});

test('reference image: kept per drawing, click to pick colours', async ({ page }) => {
  await startGuestDrawing(page);
  const ref = new Raster(2, 1);
  ref.set(0, 0, RED); ref.set(1, 0, BLUE);
  await page.getByRole('button', { name: '▸ Reference' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose an image…' }).click();
  await (await chooser).setFiles({ name: 'palette.png', mimeType: 'image/png', buffer: Buffer.from(encodePng(ref)) });
  const img = page.getByRole('img', { name: 'Reference: palette.png' });
  await expect(img).toBeVisible();
  const box = (await img.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height / 2);
  await page.keyboard.down('Shift');
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
  await page.keyboard.up('Shift');
  const colors = await page.evaluate(() => { const s = (window as any).__pp.editor.getState(); return [s.primary, s.secondary]; });
  expect(colors).toEqual([RED, BLUE]);
  await page.reload();
  await expect(page.getByRole('img', { name: 'Reference: palette.png' })).toBeVisible();
});
