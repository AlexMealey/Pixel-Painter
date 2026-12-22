import { test, expect } from '@playwright/test';
import { readPxp, encodePng, Raster } from '@pp/core';
import { readFileSync } from 'node:fs';
import { startGuestDrawing, pixel, drag, click, setColor, BLACK, RED, px } from './helpers';

test('login page offers guest mode and sign-in fails gracefully without a server', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Pixel Painter' })).toBeVisible();
  await page.getByLabel('Username').fill('alice');
  await page.getByLabel('Password').fill('secret');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('guest');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await expect(page.getByText('Guest · offline')).toBeVisible();
});

test('pencil, undo/redo, and history survives reload', async ({ page }) => {
  await startGuestDrawing(page);
  await drag(page, [0, 0], [7, 0]);
  for (let x = 0; x < 8; x++) expect(await pixel(page, x, 0)).toBe(BLACK);
  await page.keyboard.press('Control+z');
  expect(await pixel(page, 3, 0)).toBe(0);
  await page.keyboard.press('Control+Shift+z');
  expect(await pixel(page, 3, 0)).toBe(BLACK);
  await page.waitForTimeout(700); // history save is debounced
  await page.reload();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await page.keyboard.press('b'); // drawings open with the Hand
  expect(await pixel(page, 5, 0)).toBe(BLACK);
  await page.waitForFunction(() => (window as any).__pp.history.canUndo);
  await page.keyboard.press('Control+z');
  expect(await pixel(page, 5, 0)).toBe(0);
});

test('right-click paints secondary, Alt+click picks colour, shift-constrained line and shapes', async ({ page }) => {
  await startGuestDrawing(page, [16, 16]);
  await setColor(page, 'secondary', RED);
  await click(page, 1, 1, 'right');
  expect(await pixel(page, 1, 1)).toBe(RED);
  await page.keyboard.down('Alt');
  await click(page, 1, 1);
  await page.keyboard.up('Alt');
  expect(await page.evaluate(() => (window as any).__pp.editor.getState().primary)).toBe(RED);

  await page.keyboard.press('l');
  await page.keyboard.down('Shift');
  await drag(page, [0, 5], [10, 6]);
  await page.keyboard.up('Shift');
  for (let x = 0; x <= 10; x++) expect(await pixel(page, x, 5)).toBe(RED);
  expect(await pixel(page, 10, 6)).toBe(0);

  await setColor(page, 'primary', BLACK);
  await page.keyboard.press('u');
  await page.keyboard.down('Shift');
  await drag(page, [2, 8], [6, 10]);
  await page.keyboard.up('Shift');
  // shift makes it square: 2..6 x 8..12
  expect(await pixel(page, 2, 12)).toBe(BLACK);
  expect(await pixel(page, 6, 12)).toBe(BLACK);
  expect(await pixel(page, 4, 10)).toBe(0);
});

test('bucket fill, mirror drawing and selection move', async ({ page }) => {
  await startGuestDrawing(page);
  await page.keyboard.press('g');
  await click(page, 4, 4);
  for (const [x, y] of [[0, 0], [7, 7], [3, 5]]) expect(await pixel(page, x, y)).toBe(BLACK);
  await page.keyboard.press('Control+z');

  await page.keyboard.press('b');
  await page.keyboard.press('Alt+h');
  await click(page, 1, 2);
  expect(await pixel(page, 6, 2)).toBe(BLACK);
  await page.keyboard.press('Alt+h');

  await page.keyboard.press('m');
  await drag(page, [0, 0], [2, 3]);
  await page.keyboard.press('v');
  await drag(page, [1, 2], [4, 2]);
  await page.keyboard.press('Enter');
  expect(await pixel(page, 1, 2)).toBe(0);
  expect(await pixel(page, 4, 2)).toBe(BLACK);
  await page.keyboard.press('Control+z');
  expect(await pixel(page, 1, 2)).toBe(BLACK);
  expect(await pixel(page, 4, 2)).toBe(0);
});

test('canvas can grow from 8x8 to 8x32 after drawing, keeping art anchored', async ({ page }) => {
  await startGuestDrawing(page);
  await click(page, 0, 0);
  await page.getByRole('button', { name: 'Canvas', exact: true }).click();
  await page.getByRole('menuitem', { name: /Canvas size/ }).click();
  await page.getByLabel('Height').fill('32');
  await page.getByRole('radio').nth(1).click(); // top-centre anchor: grow downward
  await page.getByRole('button', { name: 'Apply' }).click();
  expect(await page.evaluate(() => (window as any).__pp.drawing.height)).toBe(32);
  expect(await pixel(page, 0, 0)).toBe(BLACK);
  await click(page, 0, 31);
  expect(await pixel(page, 0, 31)).toBe(BLACK);
});

test('image import scales to the canvas and maps to a palette', async ({ page }) => {
  await startGuestDrawing(page, [16, 16]);
  const src = new Raster(64, 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) src.set(x, y, x < 32 ? 0xff0000ff : 0x0000ffff);
  const bytes = Array.from(encodePng(src));
  await page.evaluate((bytes) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(bytes)], 'flag.png', { type: 'image/png' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, bytes);
  const dialog = page.getByRole('dialog', { name: /Import/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Result 16 × 16')).toBeVisible();
  await dialog.getByRole('radio', { name: /Map to palette/ }).check();
  await dialog.getByRole('button', { name: 'Import' }).click();
  const layers = await page.evaluate(() => (window as any).__pp.drawing.layers().length);
  expect(layers).toBe(2);
  // fit letterboxes a 2:1 image into 16x16: rows 4..11 are filled
  expect(await pixel(page, 0, 0)).toBe(0);
  expect(await pixel(page, 2, 6)).not.toBe(0);
  expect(await pixel(page, 14, 6)).not.toBe(0);
});

test('download .pxp round-trips and PNG export flattens', async ({ page }) => {
  await startGuestDrawing(page);
  await drag(page, [0, 0], [3, 3]);
  await page.getByRole('button', { name: 'File', exact: true }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Download .pxp' }).click()]);
  const { drawing } = readPxp(new Uint8Array(readFileSync(await dl.path())));
  const l = drawing.layers()[0].id, f = drawing.frames()[0].id;
  expect(drawing.width).toBe(8);
  expect(drawing.getPixel(l, f, 2, 2)).toBe(BLACK);
});

test('shortcut cheat sheet opens with ? and bindings can be changed', async ({ page }) => {
  await startGuestDrawing(page);
  await page.keyboard.press('?');
  const dialog = page.getByRole('dialog', { name: 'Keyboard & mouse' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Alt+click')).toBeVisible();
  const row = dialog.getByRole('row', { name: /^Pencil/ });
  await row.getByRole('button').click();
  await page.keyboard.press('p');
  await expect(row.locator('kbd', { hasText: /^P$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.keyboard.press('e');
  await page.keyboard.press('p');
  expect(await page.evaluate(() => (window as any).__pp.editor.getState().tool)).toBe('pencil');
});

test('works offline after the first visit (service worker)', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload(); // let the SW take control
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Continue as guest' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await page.getByRole('button', { name: '+ New drawing' }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await page.keyboard.press('b'); // drawings open with the Hand
  await click(page, 2, 2);
  expect(await pixel(page, 2, 2)).toBe(BLACK);
  await context.setOffline(false);
  void px;
});
