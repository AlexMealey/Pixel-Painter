import { test, expect, Page } from '@playwright/test';
import { startGuestDrawing, pixel, px, BLACK } from './helpers';

/** Dispatch a synthetic pointer sequence on the canvas. */
async function pen(page: Page, pts: [number, number][], o: { type?: string; button?: number; buttons?: number; pressure?: number; id?: number }) {
  const screen = await Promise.all(pts.map(([x, y]) => px(page, x, y)));
  await page.evaluate(({ screen, o }) => {
    const c = document.querySelector('canvas.canvas')!;
    const base = { pointerId: o.id ?? 7, pointerType: o.type ?? 'pen', isPrimary: true, bubbles: true, pressure: o.pressure ?? 0.5 };
    const [first, ...rest] = screen;
    c.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: first[0], clientY: first[1], button: o.button ?? 0, buttons: o.buttons ?? 1 }));
    for (const [x, y] of rest) c.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: x, clientY: y, button: -1, buttons: o.buttons ?? 1 }));
    const last = screen[screen.length - 1];
    c.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: last[0], clientY: last[1], button: o.button ?? 0, buttons: 0 }));
  }, { screen, o });
}

const enableTablet = (page: Page, extra: object = {}) => page.evaluate((extra) => {
  const raw = JSON.parse(localStorage.getItem('pp-settings') ?? '{"state":{}}');
  raw.state = { ...raw.state, tablet: true, ...extra };
  localStorage.setItem('pp-settings', JSON.stringify(raw));
}, extra);

test('pen eraser end erases, pressure scales brush size, palm touches are ignored', async ({ page }) => {
  await startGuestDrawing(page, [16, 16]);
  await enableTablet(page, { pressure: 'size' });
  await page.reload();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await page.keyboard.press('b'); // drawings open with the Hand
  await page.evaluate(() => (window as any).__pp.editor.getState().set({ brushSize: 4 }));

  // light pressure -> 1px, full pressure -> 4px brush
  await pen(page, [[2, 2]], { pressure: 0.2 });
  expect(await pixel(page, 2, 2)).toBe(BLACK);
  expect(await pixel(page, 3, 2)).toBe(0);
  await pen(page, [[9, 9]], { pressure: 1 });
  expect(await pixel(page, 8, 8)).toBe(BLACK);
  expect(await pixel(page, 10, 10)).toBe(BLACK);

  // eraser end (button 5) erases even though the pencil is selected
  await pen(page, [[9, 9]], { button: 5, buttons: 32, pressure: 1 });
  expect(await pixel(page, 9, 9)).toBe(0);
  expect(await page.evaluate(() => (window as any).__pp.editor.getState().tool)).toBe('pencil');

  // a touch right after pen use is treated as a palm and ignored
  await pen(page, [[14, 14]], { type: 'touch', id: 9 });
  await page.waitForTimeout(150);
  expect(await pixel(page, 14, 14)).toBe(0);
});

test('without tablet support the pen behaves like a mouse', async ({ page }) => {
  await startGuestDrawing(page);
  await pen(page, [[1, 1]], { button: 5, buttons: 32 });
  // with tablet support off the eraser end is just another pointer, so it draws
  expect(await pixel(page, 1, 1)).toBe(BLACK);
  await pen(page, [[3, 3]], {});
  expect(await pixel(page, 3, 3)).toBe(BLACK);
});
