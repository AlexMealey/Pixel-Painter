import { Page, expect } from '@playwright/test';

export async function startGuestDrawing(page: Page, size?: [number, number]) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await page.getByRole('button', { name: '+ New drawing' }).click();
  if (size) {
    await page.getByLabel('Width').fill(String(size[0]));
    await page.getByLabel('Height').fill(String(size[1]));
  }
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/d\//);
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await page.keyboard.press('b'); // drawings open with the Hand
  await page.waitForTimeout(100);
}

/** Screen position of the centre of art pixel (x, y). */
export async function px(page: Page, x: number, y: number): Promise<[number, number]> {
  return page.evaluate(([x, y]) => {
    const s = (window as any).__pp.editor.getState();
    const r = document.querySelector('canvas.canvas')!.getBoundingClientRect();
    return [r.left + s.panX + (x + 0.5) * s.zoom, r.top + s.panY + (y + 0.5) * s.zoom] as [number, number];
  }, [x, y]);
}

export async function pixel(page: Page, x: number, y: number, layer?: string): Promise<number> {
  return page.evaluate(([x, y, layer]) => {
    const pp = (window as any).__pp;
    const s = pp.editor.getState();
    return pp.drawing.getPixel(layer ?? s.layerId, s.frameId, x, y);
  }, [x, y, layer] as const);
}

export async function drag(page: Page, from: [number, number], to: [number, number], opts: { button?: 'left' | 'right'; steps?: number } = {}) {
  const a = await px(page, ...from), b = await px(page, ...to);
  await page.mouse.move(...a);
  await page.mouse.down({ button: opts.button ?? 'left' });
  await page.mouse.move(...b, { steps: opts.steps ?? 8 });
  await page.mouse.up({ button: opts.button ?? 'left' });
}

export async function click(page: Page, x: number, y: number, button: 'left' | 'right' = 'left') {
  const p = await px(page, x, y);
  await page.mouse.click(...p, { button });
}

export const setColor = (page: Page, which: 'primary' | 'secondary', c: number) =>
  page.evaluate(([w, c]) => (window as any).__pp.editor.getState().setColor(w, c), [which, c] as const);

export const BLACK = 0x14151bff;
export const RED = 0xff0000ff;
