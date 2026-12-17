import { test, expect, Page } from '@playwright/test';
import { makeUser, signedInPage, newDrawing, waitForEditor, syncStatus, admin, signIn, PASSWORD } from './serverHelpers';
import { click, drag, pixel, px, setColor, RED } from '../helpers';

const GREEN = 0x00ff00ff;

async function addMember(page: Page, username: string, role: 'Can edit' | 'Can view and comment') {
  await page.getByRole('button', { name: 'Share' }).click();
  await page.getByLabel('Username').fill(username);
  await page.getByRole('dialog').getByLabel(/^Role/).selectOption({ label: role });
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('dialog').getByText(username, { exact: true })).toBeVisible();
}

test('owner shares a project; both see each other live; a demoted viewer can still comment', async ({ browser }) => {
  const ownerName = await makeUser('own');
  const bobName = await makeUser('bob');
  const o = await signedInPage(browser, ownerName);
  await newDrawing(o.page, 'team sprite');
  await expect(syncStatus(o.page)).toHaveText('Saved');
  await addMember(o.page, bobName, 'Can edit');
  await o.page.getByRole('button', { name: 'Close' }).click();

  // bob gets the shared project and opens the drawing
  const b = await signedInPage(browser, bobName);
  await b.page.getByRole('complementary').getByRole('button', { name: 'My first project' }).first().click();
  await expect(b.page.getByText(`editor · shared by ${ownerName}`)).toBeVisible();
  await b.page.getByRole('button', { name: /team sprite/ }).click();
  await waitForEditor(b.page);
  await expect(syncStatus(b.page)).toHaveText('Saved');

  // presence: each sees the other, and bob's cursor shows on the owner's canvas
  await expect(o.page.getByTestId('presence')).toContainText(bobName.slice(0, 2).toUpperCase());
  await b.page.mouse.move(...(await px(b.page, 4, 4)));
  await expect(o.page.getByTestId('peer-cursor')).toContainText(bobName);

  await setColor(b.page, 'primary', GREEN);
  await click(b.page, 2, 2);
  await expect.poll(() => pixel(o.page, 2, 2)).toBe(GREEN);

  // the owner makes bob a viewer while he has the drawing open
  await o.page.getByRole('button', { name: 'Share' }).click();
  await o.page.getByLabel(`Role for ${bobName}`).selectOption({ label: 'Can view and comment' });
  await o.page.getByRole('button', { name: 'Close' }).click();
  await expect(b.page.getByText('View only')).toBeVisible();
  await setColor(b.page, 'primary', RED);
  await click(b.page, 3, 3);
  await expect(b.page.getByText('You can view this drawing but not edit it')).toBeVisible();
  expect(await pixel(b.page, 3, 3)).toBe(0);

  // ...but can comment on an area
  await b.page.keyboard.press('c');
  await drag(b.page, [5, 5], [6, 6]);
  await b.page.getByLabel('Comment', { exact: true }).fill('Should this corner be darker?');
  await b.page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(o.page.getByTestId('comment-pin')).toHaveText('1');
  const thread = o.page.getByTestId('comments-panel');
  await expect(thread).toContainText('Should this corner be darker?');
  await thread.getByLabel('Reply').fill('Yes, done');
  await thread.getByLabel('Reply').press('Enter');
  await expect(b.page.getByTestId('comments-panel')).toContainText('Yes, done');
  await thread.getByRole('button', { name: 'Resolve' }).click();
  await expect(o.page.getByTestId('comment-pin')).toHaveCount(0);
  // bob still has the thread selected, so he sees who resolved it
  await expect(b.page.getByTestId('comments-panel')).toContainText(`resolved by ${ownerName}`);
  await o.context.close(); await b.context.close();
});

test('heatmap, timelapse and public share links', async ({ browser }) => {
  const ownerName = await makeUser('heat');
  const o = await signedInPage(browser, ownerName);
  await newDrawing(o.page, 'public sprite');
  await setColor(o.page, 'primary', RED);
  await click(o.page, 1, 1);
  await click(o.page, 1, 1);
  await drag(o.page, [0, 3], [5, 3]);
  await expect(syncStatus(o.page)).toHaveText('Saved');

  await o.page.getByRole('button', { name: 'View', exact: true }).click();
  await o.page.getByRole('menuitem', { name: 'Edit heatmap' }).click();
  await expect(o.page.getByTestId('heatmap')).toBeVisible();
  await o.page.getByLabel('Heatmap colours').selectOption('people');
  await expect(o.page.getByTestId('heat-legend')).toContainText(ownerName);
  await o.page.getByRole('button', { name: 'Close heatmap' }).click();

  await o.page.getByRole('button', { name: 'File', exact: true }).click();
  await o.page.getByRole('menuitem', { name: 'Timelapse…' }).click();
  await expect(o.page.getByTestId('timelapse-step')).toContainText(/Step \d+ of \d+/);
  await o.page.getByLabel('Step').fill('0');
  await expect(o.page.getByTestId('timelapse-step')).toContainText('Step 1 of');
  await o.page.getByRole('button', { name: 'Close' }).click();

  await o.page.getByRole('button', { name: 'Share' }).click();
  await o.page.getByRole('button', { name: 'Create a public link' }).click();
  const link = (await o.page.getByTestId('share-link').textContent())!;
  const anon = await browser.newContext();
  const p = await anon.newPage();
  await p.goto(link);
  await expect(p.getByTestId('public-name')).toHaveText('public sprite');
  await expect.poll(() => p.locator('img.public-art').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(8);
  await o.page.getByRole('button', { name: 'Done' }).click();
  await o.page.getByRole('button', { name: 'Turn off' }).click();
  await p.reload();
  await expect(p.getByText('This link doesn’t work any more.')).toBeVisible();
  await anon.close(); await o.context.close();
});

test('admin: password reset link, backups and the activity log', async ({ page, browser }) => {
  await admin();
  const victim = await makeUser('forgot');
  await signIn(page, 'admin');
  await page.getByRole('button', { name: 'Admin', exact: true }).click();
  await page.getByRole('tab', { name: 'Users' }).click();
  await page.getByLabel(`Manage ${victim}`).selectOption('reset');
  const code = (await page.getByTestId('one-time-code').textContent())!;

  const u = await browser.newContext();
  const up = await u.newPage();
  await up.goto(`/reset#${code}`);
  await up.getByLabel('New password').fill(PASSWORD + ' new');
  await up.getByLabel('Confirm password').fill(PASSWORD + ' new');
  await up.getByRole('button', { name: 'Set password' }).click();
  await expect(up.getByText('Password changed')).toBeVisible();
  await signIn(up, victim, PASSWORD + ' new');
  await u.close();

  await page.getByRole('tab', { name: 'Storage & backups' }).click();
  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect(page.getByTestId('backups')).toContainText(/pixel-painter-\d{8}-\d{6}\.db\.gz/);
  const download = page.waitForEvent('download');
  await page.getByTestId('backups').getByRole('link', { name: 'Download' }).first().click();
  expect((await download).suggestedFilename()).toMatch(/\.db\.gz$/);

  await page.getByRole('tab', { name: 'Activity log' }).click();
  await page.getByLabel('Username').fill(victim);
  await expect(page.getByTestId('audit-log')).toContainText('Password reset');
});
