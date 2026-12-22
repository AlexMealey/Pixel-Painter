import { test, expect, Page } from '@playwright/test';
import { boxFaces, modelById } from '@pp/mc';
import { pixel, click, px, setColor, startGuestDrawing, RED } from './helpers';

const BLUE = 0x0000ffff;
const skin = modelById('skin-classic')!;
/** Where a face starts on the texture. */
const area = (id: string) => {
  const [box, face] = id.split('/');
  return boxFaces(skin.boxes.find((b) => b.name === box)!).find((f) => f.face === face)!;
};

async function newSkin(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await page.getByRole('button', { name: '+ New drawing' }).click();
  await page.getByRole('tab', { name: 'Minecraft' }).click();
  await page.getByRole('button', { name: /Player skin \(classic\)/ }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await page.keyboard.press('b'); // drawings open with the Hand
  await setColor(page, 'primary', RED);
}

/** Two painted frames, so React has rendered and the browser has laid the 3D view out. */
const settle = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const look = async (page: Page, side: string) => {
  await page.getByRole('group', { name: 'Look from' }).getByRole('button', { name: side, exact: true }).click();
  await settle(page);
};
const open3d = async (page: Page, key = '3') => {
  await page.keyboard.press(key);
  await expect(page.getByTestId('model-scene').locator('.face3d').first()).toBeAttached();
  await look(page, 'Front');
};

/** Screen position of pixel (u, v) of a face, as the browser lays it out. */
const spot = (page: Page, face: string, u: number, v: number) => page.evaluate(([face, u, v]) => {
  const el = document.querySelector<HTMLElement>(`[data-testid=model-scene] [data-face="${face}"]`)!;
  const dot = document.createElement('i');
  dot.style.cssText = `position:absolute;left:calc(var(--cell-x) * ${u + 0.5});top:calc(var(--cell-y) * ${v + 0.5});width:0;height:0`;
  el.append(dot);
  const r = dot.getBoundingClientRect();
  dot.remove();
  return [r.x, r.y] as [number, number];
}, [face, u, v] as const);
const paint = async (page: Page, face: string, u: number, v: number) => page.mouse.click(...await spot(page, face, u, v));
/** Painted pixels of the active layer, as "x,y". */
const painted = (page: Page) => page.evaluate(() => {
  const pp = (window as any).__pp, s = pp.editor.getState();
  return [...pp.drawing.pixels(s.layerId, s.frameId).keys()].sort() as string[];
});
const transform = (page: Page) => page.getByTestId('model-scene').locator('.stage3d').evaluate((e) => (e as HTMLElement).style.transform);

test('the pixel found under the pointer is the one the browser draws there', async ({ page }) => {
  await newSkin(page);
  await open3d(page);
  await page.getByLabel('Show outer layer').uncheck();
  const scene = (await page.getByTestId('model-scene').boundingBox())!;
  let checked = 0;
  for (const turn of [null, [70, 30], [-310, 50], [160, -190]]) {
    if (turn) { // drag beside the model
      await page.mouse.move(scene.x + 20, scene.y + 400);
      await page.mouse.down();
      await page.mouse.move(scene.x + 20 + turn[0], scene.y + 400 + turn[1], { steps: 3 });
      await page.mouse.up();
      await settle(page);
    }
    const spots = await page.evaluate(() => {
      const out: { face: string; u: number; v: number; x: number; y: number }[] = [];
      for (const el of document.querySelectorAll<HTMLElement>('[data-testid=model-scene] .face3d')) {
        const c = el.querySelector('canvas')!;
        for (const [u, v] of [[0, 0], [c.width - 1, 0], [c.width >> 1, c.height >> 1], [0, c.height - 1], [c.width - 1, c.height - 1], [1, c.height >> 2]]) {
          const dot = document.createElement('i');
          dot.style.cssText = `position:absolute;left:calc(var(--cell-x) * ${u + 0.5});top:calc(var(--cell-y) * ${v + 0.5});width:0;height:0`;
          el.append(dot);
          const { x, y } = dot.getBoundingClientRect();
          dot.remove();
          // skip spots within 1.5 px of another face, where rounding decides which one the browser reports
          const clear = [[0, 0], [-1.5, 0], [1.5, 0], [0, -1.5], [0, 1.5]].every(([dx, dy]) => document.elementFromPoint(x + dx, y + dy)?.closest('.face3d') === el);
          if (clear) out.push({ face: el.dataset.face!, u, v, x, y });
        }
      }
      return out;
    });
    for (const s of spots) {
      await page.mouse.move(s.x, s.y);
      const a = area(s.face);
      expect(await page.evaluate(() => (window as any).__pp.hover.getState().pts), `${s.face} ${s.u},${s.v}`).toEqual([[a.x + s.u, a.y + s.v]]);
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(80);
});

test('every face is filled by its own picture, also while zooming', async ({ page }) => {
  await newSkin(page);
  await open3d(page);
  const misfits = () => page.locator('[data-testid=model-scene] .face3d').evaluateAll((faces) => faces.filter((f) => {
    const c = f.querySelector('canvas')!, s = (f as HTMLElement).style;
    return Math.abs(c.offsetWidth - parseFloat(s.width)) > 1 || Math.abs(c.offsetHeight - parseFloat(s.height)) > 1;
  }).map((f) => (f as HTMLElement).dataset.face));
  expect(await misfits()).toEqual([]);
  // grid lines only on the layer being painted
  const gridded = () => page.locator('[data-testid=model-scene] .face3d.gridded').evaluateAll((f) => [...new Set(f.map((e) => e.classList.contains('base')))]);
  expect(await gridded()).toEqual([true]);
  await page.getByRole('button', { name: 'Outer', exact: true }).click();
  expect(await gridded()).toEqual([false]);
  await page.mouse.move(...await spot(page, 'Body/front', 4, 4));
  await page.mouse.wheel(0, -300);
  await settle(page);
  expect(await misfits()).toEqual([]);
});

test('on a narrow screen both halves of Split keep a usable height', async ({ page }) => {
  await newSkin(page);
  await page.setViewportSize({ width: 400, height: 850 });
  await open3d(page, '2');
  for (const part of [page.locator('.canvas-wrap'), page.getByTestId('model-scene')]) expect((await part.boundingBox())!.height).toBeGreaterThan(120);
});

test('a stroke runs over an edge of the model and is one undo step', async ({ page }) => {
  await newSkin(page);
  await open3d(page);
  const scene = (await page.getByTestId('model-scene').boundingBox())!;
  await page.mouse.move(scene.x + 20, scene.y + 300);
  await page.mouse.down();
  await page.mouse.move(scene.x - 70, scene.y + 300); // see the front and the model's left side
  await page.mouse.up();
  await settle(page);
  await page.mouse.move(...await spot(page, 'Head/front', 4, 3));
  await page.mouse.down();
  await page.mouse.move(...await spot(page, 'Head/left', 3, 3), { steps: 3 }); // fast: far fewer events than pixels
  await page.mouse.up();
  const front = area('Head/front'), left = area('Head/left');
  const want = [...[4, 5, 6, 7].map((u) => `${front.x + u},${front.y + 3}`), ...[0, 1, 2, 3].map((u) => `${left.x + u},${left.y + 3}`)].sort();
  expect(await painted(page)).toEqual(want);
  await page.keyboard.press('Control+z');
  expect(await painted(page)).toEqual([]);
});

test('brush and bucket stay on their face; outer layer, hidden parts and mirroring', async ({ page }) => {
  await newSkin(page);
  await open3d(page);
  const inside = (id: string, p: string) => { const a = area(id), [x, y] = p.split(',').map(Number); return x >= a.x && y >= a.y && x < a.x + a.w && y < a.y + a.h; };

  await page.evaluate(() => (window as any).__pp.editor.getState().set({ brushSize: 5 }));
  await paint(page, 'Head/front', 0, 0);
  let p = await painted(page);
  expect(p).toHaveLength(9); // a quarter of the brush; the rest would be on other faces
  expect(p.every((k) => inside('Head/front', k))).toBe(true);
  await page.evaluate(() => (window as any).__pp.editor.getState().set({ brushSize: 1 }));
  await page.keyboard.press('Control+z');

  await page.keyboard.press('g');
  await paint(page, 'Body/front', 3, 5);
  p = await painted(page);
  expect(p).toHaveLength(8 * 12);
  expect(p.every((k) => inside('Body/front', k))).toBe(true);
  await page.keyboard.press('Control+z');

  await page.keyboard.press('b');
  await page.getByRole('button', { name: 'Outer', exact: true }).click();
  await paint(page, 'Hat/front', 2, 2);
  const hat = area('Hat/front');
  expect(await painted(page)).toEqual([`${hat.x + 2},${hat.y + 2}`]);
  await page.keyboard.press('Control+z');
  await page.getByRole('button', { name: 'Body', exact: true }).first().click();

  // the inside of a leg can only be reached with the other leg away
  await page.getByRole('button', { name: 'Right leg' }).click();
  await look(page, 'Right');
  await paint(page, 'Left leg/right', 1, 6);
  const leg = area('Left leg/right');
  expect(await painted(page)).toEqual([`${leg.x + 1},${leg.y + 6}`]);
  await page.keyboard.press('Control+z');

  await look(page, 'Front');
  await page.getByLabel('Mirror on model').check();
  await paint(page, 'Right arm/front', 0, 2);
  const ra = area('Right arm/front'), la = area('Left arm/front');
  expect(await painted(page)).toEqual([`${ra.x},${ra.y + 2}`, `${la.x + 3},${la.y + 2}`].sort());
});

test('split view: both sides edit the same drawing; other tools only turn the model; read-only', async ({ page }) => {
  await newSkin(page);
  await open3d(page, '2');
  const front = area('Head/front');
  await paint(page, 'Head/front', 1, 1);
  expect(await pixel(page, front.x + 1, front.y + 1)).toBe(RED);
  await setColor(page, 'primary', BLUE);
  await click(page, front.x + 3, front.y + 2);
  const shown = () => page.locator('[data-testid=model-scene] [data-face="Head/front"] canvas').evaluate((c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(3, 2, 1, 1).data]);
  await expect.poll(shown).toEqual([0, 0, 255, 255]);

  const before = await painted(page), view = await transform(page);
  await page.keyboard.press('u'); // rectangle: a map tool
  const at = await spot(page, 'Body/front', 4, 4);
  await page.mouse.move(...at); await page.mouse.down(); await page.mouse.move(at[0] + 60, at[1] + 10); await page.mouse.up();
  await expect.poll(() => transform(page)).not.toBe(view);

  await page.keyboard.press('b');
  await look(page, 'Front');
  await page.evaluate(() => { (window as any).__pp.engine.readOnly = true; });
  await paint(page, 'Body/front', 4, 4);
  expect(await painted(page)).toEqual(before);
});

test('full screen keeps the tools and colours, and Escape leaves it', async ({ page }) => {
  await newSkin(page);
  await open3d(page);
  await page.getByRole('button', { name: 'Full screen' }).click();
  await expect(page.locator('.sidebar')).toHaveCount(0);
  await expect(page.locator('.editor-header')).toHaveCount(0);
  await expect(page.getByTestId('color-strip')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pencil/ })).toBeVisible();
  await settle(page);
  await paint(page, 'Head/front', 2, 2);
  expect(await painted(page)).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.sidebar')).toBeVisible();
  expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(false);
});

test('any drawing of the right size can get a model, and copies keep it', async ({ page }) => {
  await startGuestDrawing(page, [64, 64]);
  await page.keyboard.press('3');
  await expect(page.getByText('This drawing has no 3D model')).toBeVisible();
  await page.getByRole('button', { name: /Minecraft/ }).click();
  await page.getByLabel('3D model').selectOption({ label: 'Player skin (slim)' });
  await page.getByRole('button', { name: 'Open 3D view' }).click();
  await expect(page.getByTestId('model-view')).toBeVisible();
  await page.getByRole('button', { name: 'Back to projects' }).click();
  await page.locator('.card').getByRole('button', { name: 'Use as template' }).click();
  await page.getByRole('button', { name: '+ New drawing' }).click();
  await page.getByRole('tab', { name: /My templates/ }).click();
  await page.getByRole('listbox', { name: 'Your templates' }).getByRole('option').click();
  await page.getByLabel('Name').fill('copy');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('button', { name: 'copy', exact: true })).toBeVisible();
  await expect(page.getByLabel('3D model')).toHaveValue('skin-slim');
});

test('a block shows and edits the same texture on every face', async ({ page }) => {
  await startGuestDrawing(page, [16, 16]);
  await page.getByRole('button', { name: /Minecraft/ }).click();
  await page.getByLabel('3D model').selectOption('block');
  await open3d(page, '2');
  await setColor(page, 'primary', RED);
  await paint(page, 'Block/front', 3, 12);
  expect(await painted(page)).toEqual(['3,12']);
  await page.mouse.move(...await px(page, 5, 5)); // the map's pointer shows on the model too
  await expect(page.locator('[data-testid=model-scene] .face3d svg')).toHaveCount(6);
});

test('touch: one finger paints, two fingers turn and zoom', async ({ page }) => {
  await newSkin(page);
  await open3d(page);
  const at = await spot(page, 'Body/front', 3, 3);
  const fire = (type: string, id: number, x: number, y: number) => page.evaluate(([type, id, x, y]) => {
    document.querySelector('[data-testid=model-scene]')!.dispatchEvent(new PointerEvent(type as string, {
      pointerId: id as number, pointerType: 'touch', bubbles: true, clientX: x as number, clientY: y as number, button: type === 'pointermove' ? -1 : 0, buttons: 1,
    }));
  }, [type, id, x, y] as const);
  await fire('pointerdown', 5, ...at); await fire('pointerup', 5, ...at);
  expect(await painted(page)).toHaveLength(1);
  const before = await transform(page), size = () => page.locator('[data-testid=model-scene] [data-face="Body/front"]').evaluate((e) => parseFloat((e as HTMLElement).style.width));
  const w = await size();
  await fire('pointerdown', 5, at[0] - 40, at[1]); await fire('pointerdown', 6, at[0] + 40, at[1]);
  await fire('pointermove', 5, at[0] - 60, at[1] + 10); await fire('pointermove', 6, at[0] + 100, at[1] + 10);
  await fire('pointerup', 5, at[0] - 60, at[1] + 10); await fire('pointerup', 6, at[0] + 100, at[1] + 10);
  await expect.poll(size).toBeGreaterThan(w * 1.5);
  expect(await transform(page)).not.toBe(before);
  expect(await painted(page)).toHaveLength(1);
});
