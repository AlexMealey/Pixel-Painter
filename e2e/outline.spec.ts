import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { decodePng } from '@pp/core';
import { pixel, click, drag, px, setColor, startGuestDrawing, RED } from './helpers';

const ready = (page: Page) => page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);

async function newTemplate(page: Page, name: RegExp, size?: string) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await page.getByRole('button', { name: '+ New drawing' }).click();
  await page.getByRole('tab', { name: 'Minecraft' }).click();
  await page.getByRole('button', { name }).click();
  if (size) await page.getByRole('group', { name: 'Resolution' }).getByRole('button', { name: size }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await ready(page);
  await setColor(page, 'primary', RED);
  await settle(page);
}
const settle = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/** Painted pixels of the active layer, as "x,y". */
const painted = (page: Page) => page.evaluate(() => {
  const pp = (window as any).__pp, s = pp.editor.getState();
  return [...pp.drawing.pixels(s.layerId, s.frameId).keys()].sort() as string[];
});
const view = (page: Page) => page.evaluate(() => { const s = (window as any).__pp.editor.getState(); return { tool: s.tool, zoom: s.zoom, panX: s.panX, panY: s.panY }; });
/** Pixels used by a cape at 64 × 32. */
const onCape = (p: string) => { const [x, y] = p.split(',').map(Number); return (y === 0 && x >= 1 && x < 21) || (y >= 1 && y < 17 && x < 22); };
const spot = (page: Page, face: string, u: number, v: number) => page.evaluate(([face, u, v]) => {
  const el = document.querySelector<HTMLElement>(`[data-testid=model-scene] [data-face="${face}"]`)!;
  const dot = document.createElement('i');
  dot.style.cssText = `position:absolute;left:calc(var(--cell-x) * ${u + 0.5});top:calc(var(--cell-y) * ${v + 0.5});width:0;height:0`;
  el.append(dot);
  const r = dot.getBoundingClientRect();
  dot.remove();
  return [r.x, r.y] as [number, number];
}, [face, u, v] as const);
const lookFront = async (page: Page) => {
  await page.getByRole('group', { name: 'Look from' }).getByRole('button', { name: 'Front', exact: true }).click();
  await settle(page);
};

test('a drawing opens with the Hand, which moves the view and paints nothing', async ({ page }) => {
  await startGuestDrawing(page, [16, 16]);
  await page.reload(); // the helper picked the pencil; opening again goes back to the Hand
  await ready(page);
  await settle(page);
  const before = await view(page);
  expect(before.tool).toBe('hand');
  await expect(page.locator('.toolbar button').first()).toHaveAttribute('title', 'Hand (H)');
  await drag(page, [4, 4], [8, 6]);
  const after = await view(page);
  expect([after.panX - before.panX, after.panY - before.panY]).toEqual([4 * before.zoom, 2 * before.zoom]);
  expect(await painted(page)).toEqual([]);
  // no outline follows the pointer with the Hand; there is one with the pencil
  const outlined = () => page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('.brush-outline')!;
    return new Uint32Array(c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.buffer).some((v) => v !== 0);
  });
  await page.mouse.move(...await px(page, 5, 5));
  await settle(page);
  expect(await outlined()).toBe(false);
  await page.keyboard.press('b');
  await page.mouse.move(...await px(page, 6, 5));
  await expect.poll(outlined).toBe(true);
  await click(page, 6, 5);
  expect(await painted(page)).toEqual(['6,5']);
  await page.keyboard.press('h');
  await expect.poll(outlined).toBe(false);
});

test('the Hand with one finger moves the map, and a second finger still zooms', async ({ page }) => {
  await startGuestDrawing(page, [16, 16]);
  await page.keyboard.press('h');
  await settle(page);
  const fire = (type: string, id: number, x: number, y: number) => page.evaluate(([type, id, x, y]) => {
    document.querySelector('canvas.canvas')!.dispatchEvent(new PointerEvent(type as string, {
      pointerId: id as number, pointerType: 'touch', bubbles: true, clientX: x as number, clientY: y as number, button: type === 'pointermove' ? -1 : 0, buttons: 1,
    }));
  }, [type, id, x, y] as const);
  const before = await view(page), [x, y] = await px(page, 8, 8);
  await fire('pointerdown', 5, x, y); await fire('pointermove', 5, x + 20, y); await fire('pointermove', 5, x + 50, y + 10);
  expect(await view(page)).toMatchObject({ panX: before.panX + 50, panY: before.panY + 10 });
  await fire('pointerdown', 6, x + 150, y + 10); await fire('pointermove', 6, x + 250, y + 10);
  expect((await view(page)).zoom).toBeCloseTo(before.zoom * 2);
  await fire('pointerup', 5, x + 50, y + 10); await fire('pointerup', 6, x + 250, y + 10);
  // and the next finger starts a fresh drag
  const later = await view(page);
  await fire('pointerdown', 7, x, y); await fire('pointermove', 7, x + 5, y); await fire('pointermove', 7, x + 10, y); await fire('pointerup', 7, x + 10, y);
  expect((await view(page)).panX).toBe(later.panX + 10);
  expect(await painted(page)).toEqual([]);
});

test('only the used areas of a cape can be changed, and the file keeps its size', async ({ page }) => {
  await newTemplate(page, /^Cape 64/);
  const zoomed = (await view(page)).zoom;
  // something painted outside before the outline was on
  await page.evaluate(() => { const pp = (window as any).__pp, s = pp.editor.getState(); pp.drawing.change({ tool: 'x' }).setPixel(s.layerId, s.frameId, 60, 30, 0x00ff00ff); });
  await expect(page.getByText('1 painted pixel outside the used areas is hidden')).toBeVisible();
  const own = async () => (await painted(page)).filter((p) => p !== '60,30');

  await page.keyboard.press('b');
  await drag(page, [18, 5], [26, 5]);
  expect(await own()).toEqual(['18,5', '19,5', '20,5', '21,5']);
  await page.keyboard.press('Control+z');
  await click(page, 0, 0); // the empty corner beside the top
  expect(await own()).toEqual([]);

  await page.keyboard.press('g');
  await click(page, 23, 5); // beside the cape
  expect(await own()).toEqual([]);
  await click(page, 5, 5);
  let p = await own();
  expect([p.length, p.every(onCape)]).toEqual([372, true]);

  // select all and delete leaves the hidden pixel alone
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  expect(await painted(page)).toEqual(['60,30']);
  await page.keyboard.press('Control+z');

  // moving everything right: what leaves the outline is lost, the hidden pixel stays
  await page.keyboard.press('v');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  p = await own();
  expect(p.every(onCape)).toBe(true);
  expect(p.length).toBeLessThan(372);
  expect(await painted(page)).toContain('60,30');

  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+d');
  await page.keyboard.press('Shift+G'); // gradient
  await drag(page, [2, 2], [20, 14]);
  p = await own();
  expect([p.length, p.every(onCape)]).toEqual([372, true]);

  // the exported file is the full 64 × 32
  const size = await page.evaluate(() => [(window as any).__pp.drawing.width, (window as any).__pp.drawing.height]);
  expect(size).toEqual([64, 32]);

  // off: the whole canvas again, and the choice is remembered
  await page.keyboard.press('Shift+O');
  await expect.poll(async () => (await view(page)).zoom).toBeLessThan(zoomed);
  await page.keyboard.press('b');
  await click(page, 40, 20);
  expect(await pixel(page, 40, 20)).toBe(RED);
  await page.reload();
  await ready(page);
  await expect(page.getByLabel('Show only the used areas')).not.toBeChecked();
});

test('hidden areas are not drawn', async ({ page }) => {
  await newTemplate(page, /^Cape 64/);
  const colourAt = async (x: number, y: number) => {
    const [cx, cy] = await px(page, x, y);
    return page.evaluate(([cx, cy]) => {
      const c = document.querySelector<HTMLCanvasElement>('canvas.canvas')!, r = c.getBoundingClientRect(), k = c.width / r.width;
      return [...c.getContext('2d')!.getImageData((cx - r.left) * k, (cy - r.top) * k, 1, 1).data].join();
    }, [cx, cy]);
  };
  const empty = await page.evaluate(() => { const c = document.querySelector<HTMLCanvasElement>('canvas.canvas')!; return [...c.getContext('2d')!.getImageData(2, 2, 1, 1).data].join(); });
  expect(await colourAt(24, 5)).toBe(empty);
  expect(await colourAt(0, 0)).toBe(empty);
  expect(await colourAt(5, 5)).not.toBe(empty);
  await page.keyboard.press('Shift+O');
  await settle(page); await settle(page);
  expect(await colourAt(24, 5)).not.toBe(empty);
});

test('a 128 × 64 cape is painted on the map and on the model', async ({ page }) => {
  await newTemplate(page, /^Cape 64/, '128 × 64');
  expect(await page.evaluate(() => [(window as any).__pp.drawing.width, (window as any).__pp.drawing.height])).toEqual([128, 64]);
  await page.keyboard.press('2');
  await page.keyboard.press('b');
  await lookFront(page);
  await page.mouse.click(...await spot(page, 'Cape/front', 19, 31)); // the last pixel of a 20 × 32 face
  expect(await painted(page)).toEqual(['21,33']);
  await click(page, 2, 2);
  const shown = () => page.locator('[data-testid=model-scene] [data-face="Cape/front"] canvas').evaluate((c: HTMLCanvasElement) => [c.width, c.height, ...c.getContext('2d')!.getImageData(0, 0, 1, 1).data]);
  await expect.poll(shown).toEqual([20, 32, 255, 0, 0, 255]);
});

test('scaling a cape up takes its model and outline along', async ({ page }) => {
  await newTemplate(page, /^Cape 64/);
  await page.keyboard.press('b');
  await click(page, 5, 5);
  await page.keyboard.press('Control+Alt+c');
  await page.getByRole('button', { name: 'Scale artwork' }).click();
  await page.getByRole('button', { name: '×2', exact: true }).click();
  await page.getByRole('button', { name: 'Apply' }).click();
  expect(await painted(page)).toEqual(['10,10', '10,11', '11,10', '11,11']);
  await settle(page);
  await click(page, 50, 10); // outside the outline of the larger cape
  await click(page, 43, 33); // its last pixel
  expect(await painted(page)).toHaveLength(5);
  expect(await pixel(page, 43, 33)).toBe(RED);
  await page.keyboard.press('3');
  await lookFront(page);
  await page.mouse.click(...await spot(page, 'Cape/front', 0, 0));
  expect(await pixel(page, 2, 2)).toBe(RED);
});

test('both elytra wings show and paint the same pixels, flipped', async ({ page }) => {
  await newTemplate(page, /^Cape \+ elytra/);
  await page.keyboard.press('3');
  await page.keyboard.press('b');
  await lookFront(page);
  // the browser lays the right wing's cells out unflipped: its 9th column shows the first texture column
  await page.mouse.click(...await spot(page, 'Right wing/front', 9, 4));
  expect(await painted(page)).toEqual(['36,6']);
  await page.mouse.click(...await spot(page, 'Left wing/front', 0, 5));
  expect(await painted(page)).toEqual(['36,6', '36,7']);
  await expect(page.getByRole('group', { name: 'Parts' }).getByRole('button')).toHaveText(['Cape', 'Wings']);
  // what the browser draws agrees: both outer top corners light up
  const [rx, ry] = await spot(page, 'Right wing/front', 9, 4);
  await page.mouse.move(5, 5);
  const shot = await page.screenshot({ clip: { x: Math.round(rx), y: Math.round(ry), width: 1, height: 1 } });
  expect(decodePng(new Uint8Array(shot)).get(0, 0)).toBe(RED);
});

test('the Hand turns the model instead of painting on it', async ({ page }) => {
  await newTemplate(page, /^Creeper/, '128 × 64');
  await page.keyboard.press('3');
  await lookFront(page);
  const stage = page.getByTestId('model-scene').locator('.stage3d'), turned = () => stage.evaluate((e) => (e as HTMLElement).style.transform);
  const before = await turned(), at = await spot(page, 'Head/front', 8, 8);
  await page.mouse.move(...at);
  await expect(page.locator('[data-testid=model-scene] .face3d svg')).toHaveCount(0);
  await page.mouse.down(); await page.mouse.move(at[0] + 60, at[1] + 10); await page.mouse.up();
  await expect.poll(turned).not.toBe(before);
  expect(await painted(page)).toEqual([]);
});

test('a pasted piece stays inside the outline, and the exported PNG is full size with the hidden pixels', async ({ page }) => {
  await newTemplate(page, /^Cape 64/);
  await page.evaluate(() => { const pp = (window as any).__pp, s = pp.editor.getState(); pp.drawing.change({ tool: 'x' }).setPixel(s.layerId, s.frameId, 60, 30, 0x00ff00ff); });
  await page.keyboard.press('g');
  await click(page, 5, 5);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => (window as any).__pp.editor.getState().floating);
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !(window as any).__pp.editor.getState().floating);
  const p = await painted(page);
  expect(p.filter((q) => !onCape(q))).toEqual(['60,30']);
  expect(p).toHaveLength(373);

  // without the browser's own save dialog the file is downloaded
  await page.evaluate(() => { (window as any).showSaveFilePicker = undefined; });
  await page.keyboard.press('Control+e');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: 'Export PNG' }).click()]);
  const png = decodePng(new Uint8Array(readFileSync((await dl.path())!)));
  expect([png.width, png.height, png.get(5, 5), png.get(60, 30), png.get(40, 20)]).toEqual([64, 32, RED, 0x00ff00ff, 0]);
});
