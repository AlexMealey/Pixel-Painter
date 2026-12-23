import { test, expect, Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { Raster, encodePng } from '@pp/core';
import { SkinId, boxFaces, modelById } from '@pp/mc';
import { pixel, startGuestDrawing, RED } from './helpers';

const BLUE = 0x0000ffff, SKIN = 0xd98a4aff;

/** A skin whose arms have a red first and a blue last column at the front. */
function skinPng(id: SkinId) {
  const r = new Raster(64, 64);
  for (const b of modelById(id)!.boxes) if (!b.overlay) for (const f of boxFaces(b)) for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++) {
    const arm = b.name.endsWith(' arm') && f.face === 'front';
    r.set(x, y, arm && x === f.x ? RED : arm && x === f.x + f.w - 1 ? BLUE : (SKIN + ((x % 3) << 8)) >>> 0);
  }
  return Array.from(encodePng(r));
}
const drop = (page: Page, bytes: number[], name = 'skin.png') => page.evaluate(([bytes, name]) => {
  const dt = new DataTransfer();
  dt.items.add(new File([new Uint8Array(bytes as number[])], name as string, { type: 'image/png' }));
  window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
}, [bytes, name] as const);
const model = (page: Page) => page.evaluate(() => (window as any).__pp.drawing.meta.get('guide') ?? null);
const importDialog = (page: Page) => page.getByRole('dialog', { name: /Import/ });

async function newTemplate(page: Page, name: RegExp, called?: string) {
  await page.getByRole('button', { name: '+ New drawing' }).click();
  await page.getByRole('tab', { name: 'Minecraft' }).click();
  await page.getByRole('button', { name }).click();
  if (called) await page.getByLabel('Name').fill(called);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/d\//);
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
}
const guest = async (page: Page) => { await page.goto('/'); await page.getByRole('button', { name: 'Continue as guest' }).click(); };
const back = async (page: Page) => { await page.getByRole('button', { name: 'Back to projects' }).click(); await expect(page).toHaveURL(/\/app$/); };

test('importing a slim skin gives any drawing the slim model at the right size', async ({ page }) => {
  await startGuestDrawing(page, [16, 16]);
  await drop(page, skinPng('skin-slim'));
  await expect(importDialog(page).getByText('Result 64 × 64')).toBeVisible();
  await expect(importDialog(page).getByLabel(/slim player skin/)).toBeChecked();
  await importDialog(page).getByRole('button', { name: 'Import' }).click();
  await expect.poll(() => model(page)).toBe('skin-slim');
  expect(await page.evaluate(() => (window as any).__pp.drawing.width)).toBe(64);
  expect([await pixel(page, 44, 25), await pixel(page, 46, 25)]).toEqual([RED, BLUE]);
  await page.keyboard.press('Control+z'); // one step: the picture, the size and the model
  await expect.poll(() => model(page)).toBeNull();
  expect(await page.evaluate(() => (window as any).__pp.drawing.width)).toBe(16);
});

test('the model from an imported skin can be declined, and other images leave it alone', async ({ page }) => {
  await guest(page);
  await newTemplate(page, /^Player skin \(classic\)/);
  await drop(page, skinPng('skin-slim'));
  await importDialog(page).getByLabel(/slim player skin/).uncheck();
  await importDialog(page).getByRole('button', { name: 'Import' }).click();
  await expect(importDialog(page)).toHaveCount(0);
  expect(await model(page)).toBe('skin-classic');
  await drop(page, Array.from(encodePng(new Raster(64, 64).fill(RED))), 'red.png');
  await expect(importDialog(page).getByText('Result 64 × 64')).toBeVisible();
  await page.waitForTimeout(200); // the result is made a moment later
  await expect(importDialog(page).getByLabel(/player skin/)).toHaveCount(0);
});

test('a classic skin converts to slim arms and back with undo', async ({ page }) => {
  await guest(page);
  await newTemplate(page, /^Player skin \(classic\)/);
  await drop(page, skinPng('skin-classic'));
  await importDialog(page).getByRole('button', { name: 'Import' }).click();
  await expect(importDialog(page)).toHaveCount(0);
  const zoom = () => page.evaluate(() => { const s = (window as any).__pp.editor.getState(); return [s.zoom, s.panX, s.panY]; });
  await page.evaluate(() => (window as any).__pp.editor.getState().set({ zoom: 16, panX: -300, panY: -100 }));
  await page.getByRole('button', { name: 'Convert to slim arms' }).click();
  await expect.poll(() => model(page)).toBe('skin-slim');
  expect([await pixel(page, 44, 25), await pixel(page, 46, 25), await pixel(page, 54, 25)]).toEqual([RED, BLUE, 0]);
  expect(await zoom()).toEqual([16, -300, -100]); // the view stays put
  await expect(page.getByRole('button', { name: 'Convert to classic arms' })).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect.poll(() => model(page)).toBe('skin-classic');
  expect(await pixel(page, 47, 25)).toBe(BLUE);
});

test('a drawing renamed in the project list keeps its name after editing', async ({ page }) => {
  await startGuestDrawing(page, [16, 16]);
  await back(page);
  const answer = (name: string) => page.once('dialog', (d) => d.accept(name));
  const card = page.locator('.card').first();
  answer('  Dragon cape ');
  await card.getByRole('button', { name: 'Rename' }).click();
  await expect(card.getByRole('button', { name: 'Dragon cape' })).toBeVisible();
  await card.getByRole('button', { name: 'Dragon cape' }).click();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await expect(page.locator('.title-btn')).toHaveText('Dragon cape');
  await back(page);
  await page.waitForTimeout(400); // closing the editor saves in the background
  await page.reload();
  await expect(card.getByRole('button', { name: 'Dragon cape' })).toBeVisible();

  // renamed in the editor, and that rename undone
  await card.getByRole('button', { name: 'Dragon cape' }).click();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  answer('Phoenix');
  await page.locator('.title-btn').click();
  await expect(page.locator('.title-btn')).toHaveText('Phoenix');
  await page.waitForTimeout(600); // the undo history is saved a moment later
  await back(page);
  await expect(card.getByRole('button', { name: 'Phoenix' })).toBeVisible();
  await card.getByRole('button', { name: 'Phoenix' }).click();
  await expect(page.locator('.title-btn')).toHaveText('Phoenix');
  await page.reload(); // so the test sees this editor's undo history, not the last one's
  await page.waitForFunction(() => (window as any).__pp?.history?.canUndo);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.title-btn')).toHaveText('Dragon cape');
  await back(page);
  await expect(card.getByRole('button', { name: 'Dragon cape' })).toBeVisible();
});

test('a resource pack holds the ticked drawings, with a cape as elytra and mod cape', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__saved = [];
    (window as any).showSaveFilePicker = async () => ({ createWritable: async () => ({ write: async (b: Blob) => { (window as any).__saved.push([...new Uint8Array(await b.arrayBuffer())]); }, close: async () => {} }) });
  });
  await guest(page);
  await newTemplate(page, /^Cape \+ elytra/, 'My cape');
  await page.getByLabel('Use in the resource pack as').selectOption('Elytra');
  await expect(page.getByLabel('Texture path in the resource pack')).toHaveValue('entity/equipment/wings/elytra');
  await back(page);
  await newTemplate(page, /^Block 16/, 'Stone');
  await page.getByLabel('Texture path in the resource pack').fill('block/stone block/andesite');
  await page.getByLabel('Texture path in the resource pack').press('Enter');
  await page.getByRole('button', { name: 'Resource pack…' }).click();
  const dialog = page.getByRole('dialog', { name: /Resource pack/ });
  const build = async () => {
    await dialog.getByRole('button', { name: /Build pack/ }).click();
    await expect(dialog.getByText(/Pack saved/)).toBeVisible();
    return Object.keys(unzipSync(new Uint8Array(await page.evaluate(() => (window as any).__saved.at(-1))))).filter((f) => f !== 'pack.mcmeta').map((f) => f.replace('assets/minecraft/textures/', '')).sort();
  };
  await expect(dialog.getByText('2 of 2 drawings in the pack')).toBeVisible();
  await dialog.getByLabel('Use My cape as').selectOption('Cape and elytra');
  await expect(dialog.getByText(/shows only with the CapeChanger mod/)).toBeVisible();
  expect(await build()).toEqual(['assets/capechanger/cape.png', 'block/andesite.png', 'block/stone.png', 'entity/equipment/wings/elytra.png']);

  await dialog.getByLabel('Include Stone').uncheck();
  await dialog.getByLabel('Minecraft version').selectOption({ label: 'Java 1.21 – 1.21.1 (format 34)' });
  await expect(dialog.getByText('1 of 2 drawings in the pack')).toBeVisible();
  expect(await build()).toEqual(['assets/capechanger/cape.png', 'entity/elytra.png']);

  // the choice and the paths are kept
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await page.getByRole('button', { name: 'Resource pack…' }).click();
  await expect(dialog.getByLabel('Include Stone')).not.toBeChecked();
  await expect(dialog.getByLabel('Texture path for Stone')).toHaveValue('block/stone block/andesite');
  await dialog.getByLabel(/Include all drawings/).check();
  await expect(dialog.getByLabel('Include Stone')).toBeChecked();
  await dialog.getByLabel(/Include all drawings/).uncheck();
  await expect(dialog.getByRole('button', { name: /Build pack/ })).toBeDisabled();
});
