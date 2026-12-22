import { test, expect, Page } from '@playwright/test';
import { startGuestDrawing, pixel, drag, click, setColor, RED } from './helpers';

const guide = (page: Page) => page.evaluate(() => (window as any).__pp.drawing.meta.get('iso'));

async function startIso(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await page.getByRole('button', { name: '+ New drawing' }).click();
  await page.getByRole('button', { name: 'Object 64 × 64' }).click();
  await expect(page.getByRole('checkbox', { name: 'Isometric grid' })).toBeChecked();
  await page.getByRole('button', { name: '16 × 8', exact: true }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await page.keyboard.press('b'); // drawings open with the Hand
  await page.waitForTimeout(100);
  await setColor(page, 'primary', RED);
}

test('a new isometric drawing: snapped line, box in one undo step, kept on reload', async ({ page }) => {
  await startIso(page);
  expect(await guide(page)).toBe('iso:16:31:0');

  await page.keyboard.press('l');
  await page.keyboard.down('Shift');
  await drag(page, [4, 4], [23, 13]); // the grid's pairs begin on odd pixels, so this starts on 3
  await page.keyboard.up('Shift');
  for (let k = 0; k < 8; k++) for (const [dx, on] of [[-1, 0], [0, RED], [1, RED], [2, 0]]) expect(await pixel(page, 3 + 2 * k + dx, 4 + k)).toBe(on);

  await page.keyboard.press('Shift+B');
  await page.getByRole('checkbox', { name: /Filled/ }).check();
  await click(page, 31, 52); // the tile with its top tip at 31,48
  expect(await pixel(page, 31, 40)).toBe(RED); // 8 px up: the top face's tip
  const left = await pixel(page, 28, 52), right = await pixel(page, 35, 52);
  expect(left).not.toBe(0); expect(left).not.toBe(RED);
  expect(right).not.toBe(0); expect(right).not.toBe(left);
  expect(await pixel(page, 31, 56)).toBe(0);
  await page.keyboard.press('Control+z');
  expect(await pixel(page, 31, 40)).toBe(0);
  expect(await pixel(page, 5, 5)).toBe(RED);

  await page.waitForTimeout(300);
  await page.reload();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await page.keyboard.press('b'); // drawings open with the Hand
  expect(await guide(page)).toBe('iso:16:31:0');
});

test('toggling keeps the selection, the tile size and the undo history; the box tool follows the mode', async ({ page }) => {
  await startGuestDrawing(page, [32, 32]);
  const tool = page.getByRole('button', { name: /^Isometric box/ });
  await expect(tool).toHaveCount(0);
  await page.keyboard.press('m');
  await drag(page, [2, 2], [6, 6]);
  await page.keyboard.press('Shift+I');
  expect(await guide(page)).toBe('iso:32:15:0');
  expect(await page.evaluate(() => [!!(window as any).__pp.editor.getState().selection, (window as any).__pp.history.canUndo])).toEqual([true, false]);
  await tool.click();

  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Tile size').fill('19');
  await page.getByLabel('Tile size').press('Enter');
  await expect(page.getByLabel('Tile size')).toHaveValue('20');
  await page.getByLabel('Grid offset X').fill('3');
  await page.getByRole('button', { name: '16 × 8', exact: true }).click();
  expect(await guide(page)).toMatch(/^iso:16:3:/);
  await page.getByRole('button', { name: 'Done' }).click();

  await page.keyboard.press('Shift+I');
  expect(await guide(page)).toMatch(/^iso-off:16:3:/);
  await expect(tool).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__pp.editor.getState().tool)).toBe('pencil');
  await page.keyboard.press('Shift+I');
  expect(await guide(page)).toMatch(/^iso:16:3:/);
});
