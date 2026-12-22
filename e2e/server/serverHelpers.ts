import { APIRequestContext, Browser, BrowserContext, Page, expect, request as pwRequest } from '@playwright/test';

export const SERVER = 'http://localhost:8090';
export const PASSWORD = 'e2e correct horse battery';
const HEADERS = { origin: SERVER, 'x-pp': '1' };

let adminApi: Promise<APIRequestContext> | null = null;

/** API client signed in as the admin (created through first-run setup if needed). */
export function admin(): Promise<APIRequestContext> {
  adminApi ??= (async () => {
    const api = await pwRequest.newContext({ baseURL: SERVER, extraHTTPHeaders: HEADERS });
    const setup = await api.post('/api/setup', { data: { token: 'e2e-setup-token', username: 'admin', password: PASSWORD } });
    if (setup.status() !== 200) {
      const login = await api.post('/api/auth/login', { data: { username: 'admin', password: PASSWORD } });
      expect(login.status()).toBe(200);
    }
    return api;
  })();
  return adminApi;
}

export async function invite(): Promise<string> {
  const r = await (await admin()).post('/api/admin/invites', { data: { days: 1 } });
  expect(r.status()).toBe(200);
  return (await r.json()).code;
}

export const uniqueName = (base: string) => `${base}${Date.now().toString(36).slice(-5)}${Math.floor(Math.random() * 1000)}`;

/** Create a user via an invite (API only). */
export async function makeUser(base = 'user'): Promise<string> {
  const username = uniqueName(base);
  const api = await pwRequest.newContext({ baseURL: SERVER, extraHTTPHeaders: HEADERS });
  const r = await api.post('/api/auth/register', { data: { invite: await invite(), username, password: PASSWORD } });
  expect(r.status(), await r.text()).toBe(200);
  await api.dispose();
  return username;
}

export async function signIn(page: Page, username: string, password = PASSWORD) {
  await page.goto('/');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/app$/);
}

export async function signedInPage(browser: Browser, username: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  await signIn(page, username);
  return { context, page };
}

/** From the project browser: create a drawing in the current (synced) project and open it. */
export async function newDrawing(page: Page, name = 'sprite', size = 8) {
  await page.getByRole('button', { name: '+ New drawing' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Width').fill(String(size));
  await page.getByLabel('Height').fill(String(size));
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/d\//);
  await waitForEditor(page);
}

export async function waitForEditor(page: Page) {
  await page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId && document.querySelector('canvas.canvas'));
  await page.keyboard.press('b'); // drawings open with the Hand
  await page.waitForTimeout(150);
}

export const syncStatus = (page: Page) => page.getByTestId('sync-status');
