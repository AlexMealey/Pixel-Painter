import { test, expect, Page } from '@playwright/test';
import { makeUser, signedInPage, newDrawing, waitForEditor, syncStatus, signIn } from './serverHelpers';
import { click, pixel, setColor, startGuestDrawing, RED, BLACK } from '../helpers';

const GREEN = 0x00ff00ff;

async function openSame(page: Page, url: string) {
  await page.goto(url);
  await waitForEditor(page);
  await expect(syncStatus(page)).toHaveText(/Saved/);
}

test('two devices edit the same drawing live and the server logs who did what', async ({ browser }) => {
  const username = await makeUser('live');
  const a = await signedInPage(browser, username);
  await newDrawing(a.page, 'live sprite');
  await expect(syncStatus(a.page)).toHaveText(/Saved/);
  await setColor(a.page, 'primary', RED);
  await click(a.page, 1, 1);
  await expect(syncStatus(a.page)).toHaveText('Saved');

  const b = await signedInPage(browser, username);
  await openSame(b.page, a.page.url());
  await expect.poll(() => pixel(b.page, 1, 1)).toBe(RED);

  await setColor(b.page, 'primary', GREEN);
  await click(b.page, 6, 6);
  await expect.poll(() => pixel(a.page, 6, 6)).toBe(GREEN);

  // the edit log names the user, tool and area
  await a.page.getByRole('button', { name: 'History' }).click();
  const log = a.page.getByTestId('edit-log');
  await expect(log.getByRole('row').filter({ hasText: 'pencil · 1 px' })).toHaveCount(2);
  await expect(log).toContainText(username);
  await expect(log).toContainText('(6,6)–(6,6)');
  await a.context.close(); await b.context.close();
});

test('the isometric grid is shared with other devices', async ({ browser }) => {
  const username = await makeUser('iso');
  const a = await signedInPage(browser, username);
  await newDrawing(a.page, 'iso tile');
  await a.page.keyboard.press('Shift+I');
  await expect(syncStatus(a.page)).toHaveText('Saved');
  const b = await signedInPage(browser, username);
  await openSame(b.page, a.page.url());
  const on = (p: Page) => p.evaluate(() => (window as any).__pp.drawing.iso?.tile ?? null);
  await expect.poll(() => on(b.page)).toBe(await on(a.page));
  expect(await on(a.page)).not.toBeNull();
  await b.page.keyboard.press('Shift+I');
  await expect.poll(() => on(a.page)).toBeNull();
  await a.context.close(); await b.context.close();
});

test('edits made offline are kept, survive a reload, and sync (marked offline) on reconnect', async ({ browser }) => {
  const username = await makeUser('offline');
  const a = await signedInPage(browser, username);
  await newDrawing(a.page, 'offline sprite');
  await expect(syncStatus(a.page)).toHaveText('Saved');
  const url = a.page.url();
  // let the service worker take control so the app loads offline
  await a.page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await a.page.evaluate(() => !!navigator.serviceWorker.controller))) { await a.page.reload(); await waitForEditor(a.page); }
  await expect(syncStatus(a.page)).toHaveText('Saved');

  await a.context.setOffline(true);
  await expect(syncStatus(a.page)).toHaveText(/Offline|Connecting/);
  await setColor(a.page, 'primary', RED);
  await click(a.page, 3, 4);
  await expect(syncStatus(a.page)).toContainText('1 to sync');

  await a.page.reload();
  await waitForEditor(a.page);
  expect(await pixel(a.page, 3, 4)).toBe(RED);
  await expect(syncStatus(a.page)).toContainText('1 to sync');

  // meanwhile another device edits a different pixel
  const b = await signedInPage(browser, username);
  await openSame(b.page, url);
  await setColor(b.page, 'primary', BLACK);
  await click(b.page, 0, 0);
  await expect(syncStatus(b.page)).toHaveText('Saved');

  await a.context.setOffline(false);
  await expect(syncStatus(a.page)).toHaveText('Saved', { timeout: 20_000 });
  await expect.poll(() => pixel(a.page, 0, 0)).toBe(BLACK);
  await expect.poll(() => pixel(b.page, 3, 4)).toBe(RED);

  await b.page.getByRole('button', { name: 'History' }).click();
  const log = b.page.getByTestId('edit-log');
  await expect(log.locator('.badge', { hasText: 'offline' })).toHaveCount(1);
  await expect(log.getByRole('row').filter({ has: b.page.locator('.badge') })).toContainText('(3,4)–(3,4)');
  await a.context.close(); await b.context.close();
});

test('projects and drawings sync to another device; local-only projects stay put', async ({ browser }) => {
  const username = await makeUser('library');
  const a = await signedInPage(browser, username);
  await a.page.getByRole('button', { name: '+ New', exact: true }).click();
  await a.page.getByLabel('Name').fill('Shared pack');
  await a.page.getByRole('button', { name: 'Create', exact: true }).click();
  await newDrawing(a.page, 'stone', 16);
  await click(a.page, 2, 2);
  await expect(syncStatus(a.page)).toHaveText('Saved');
  await a.page.getByRole('button', { name: 'Back to projects' }).click();

  await a.page.getByRole('button', { name: '+ New', exact: true }).click();
  await a.page.getByLabel('Name').fill('Private sketches');
  await a.page.getByLabel(/Keep on this device only/).check();
  await a.page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(a.page.getByRole('complementary').getByRole('button', { name: 'Private sketches' })).toBeVisible();

  const b = await signedInPage(browser, username);
  await b.page.getByRole('complementary').getByRole('button', { name: 'Shared pack' }).click();
  await expect(b.page.getByText('16 × 16')).toBeVisible();
  await expect(b.page.getByRole('button', { name: 'Private sketches' })).toHaveCount(0);
  await expect(b.page.getByRole('complementary').getByRole('button', { name: 'Private sketches' })).toHaveCount(0);
  await b.page.getByRole('button', { name: /stone/ }).click();
  await waitForEditor(b.page);
  await expect.poll(() => pixel(b.page, 2, 2)).toBe(BLACK);
  await a.context.close(); await b.context.close();
});

test('guest work stays separate after signing in and can be copied in', async ({ page }) => {
  await startGuestDrawing(page);
  await click(page, 1, 1);
  await page.getByRole('button', { name: 'Back to projects' }).click();
  const username = await makeUser('fromguest');
  await page.getByRole('button', { name: 'Sign in…' }).click();
  await signIn(page, username);
  await expect(page.getByText('Guest projects on this device')).toBeVisible();
  await page.getByRole('button', { name: 'Copy in' }).click();
  await expect(page.getByText(/Copied “My first project”/)).toBeVisible();
  await expect(page.getByRole('complementary').getByRole('list').first().getByRole('button', { name: 'My first project' })).toHaveCount(2);
});

test('a drawing renamed in the project list keeps its name on every device', async ({ browser }) => {
  const username = await makeUser('rename');
  const a = await signedInPage(browser, username);
  await newDrawing(a.page, 'old name');
  await expect(syncStatus(a.page)).toHaveText('Saved');
  const url = a.page.url();
  await a.page.getByRole('button', { name: 'Back to projects' }).click();
  a.page.once('dialog', (d) => d.accept('new name'));
  await a.page.locator('.card').getByRole('button', { name: 'Rename' }).click();
  await expect(a.page.locator('.card').getByRole('button', { name: 'new name' })).toBeVisible();
  await a.page.waitForTimeout(500); // the rename goes up in the background

  // another device sees it, inside the drawing too
  const b = await signedInPage(browser, username);
  await openSame(b.page, url);
  await expect(b.page.locator('.title-btn')).toHaveText('new name');
  await b.page.getByRole('button', { name: 'Back to projects' }).click();
  await expect(b.page.locator('.card').getByRole('button', { name: 'new name' })).toBeVisible();

  await openSame(a.page, url);
  await expect(a.page.locator('.title-btn')).toHaveText('new name');
  await a.page.getByRole('button', { name: 'Back to projects' }).click();
  await a.page.waitForTimeout(500);
  await a.page.reload();
  await expect(a.page.locator('.card').getByRole('button', { name: 'new name' })).toBeVisible();

  // renamed on a device that never downloaded the drawing
  const c = await signedInPage(browser, username);
  c.page.once('dialog', (d) => d.accept('third name'));
  await c.page.locator('.card').getByRole('button', { name: 'Rename' }).click();
  await expect(c.page.locator('.card').getByRole('button', { name: 'third name' })).toBeVisible();
  await c.page.waitForTimeout(500);
  await openSame(a.page, url);
  await expect(a.page.locator('.title-btn')).toHaveText('third name');
  await a.context.close(); await b.context.close(); await c.context.close();
});
