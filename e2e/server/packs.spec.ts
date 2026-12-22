import { test, expect } from '@playwright/test';
import { unzipSync, strFromU8 } from 'fflate';
import { decodePng } from '@pp/core';
import { makeUser, signedInPage, syncStatus } from './serverHelpers';
import { click, setColor, RED } from '../helpers';

const stubSave = () => {
  const w = window as any;
  w.__saved = [];
  w.showSaveFilePicker = async ({ suggestedName }: { suggestedName: string }) => ({
    name: suggestedName,
    createWritable: async () => ({ write: async (b: Blob) => { w.__saved.push(Array.from(new Uint8Array(await b.arrayBuffer()))); }, close: async () => {} }),
  });
};

test('pack settings sync, and another device builds the pack without opening the drawings', async ({ browser }) => {
  const name = await makeUser('packer');
  const a = await signedInPage(browser, name);
  await a.page.getByRole('button', { name: '+ New drawing' }).click();
  await a.page.getByRole('tab', { name: 'Minecraft' }).click();
  await a.page.getByRole('button', { name: /^Block 16×16/ }).click();
  await a.page.getByRole('button', { name: 'Create', exact: true }).click();
  await a.page.waitForFunction(() => (window as any).__pp?.editor.getState().layerId);
  await a.page.keyboard.press('b'); // drawings open with the Hand
  await setColor(a.page, 'primary', RED);
  await click(a.page, 3, 4);
  await a.page.getByLabel('Texture path in the resource pack').fill('block/redstone_block');
  await a.page.getByLabel('Texture path in the resource pack').press('Enter');
  await expect(a.page.getByTestId('preview-3d').locator('.face3d')).toHaveCount(6);
  await expect(syncStatus(a.page)).toHaveText('Saved');
  await a.page.waitForTimeout(500); // let the settings change reach the server

  // a fresh device: has the project list but has never opened the drawing
  const b = await browser.newContext();
  await b.addInitScript(stubSave);
  const page = await b.newPage();
  await page.goto('/');
  await page.getByLabel('Username').fill(name);
  await page.getByLabel('Password').fill('e2e correct horse battery');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Resource pack' }).click();
  const dialog = page.getByRole('dialog', { name: /Resource pack/ });
  await expect(dialog.getByLabel('Texture path for Block')).toHaveValue('block/redstone_block');
  await dialog.getByRole('button', { name: /Build pack/ }).click();
  await expect(dialog.getByText(/Pack saved with 2 files/)).toBeVisible();
  const zip = unzipSync(new Uint8Array(await page.evaluate(() => (window as any).__saved.at(-1))));
  expect(JSON.parse(strFromU8(zip['pack.mcmeta'])).pack).toMatchObject({ min_format: 75, max_format: 75 });
  expect(decodePng(zip['assets/minecraft/textures/block/redstone_block.png']).get(3, 4)).toBe(RED);
  await a.context.close(); await b.close();
});
