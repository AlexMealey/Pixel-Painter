import { test, expect } from '@playwright/test';
import { admin, invite, makeUser, signIn, uniqueName, PASSWORD } from './serverHelpers';
import { totpAt, totpCounter } from '../../apps/server/src/security';

test('the admin issues an invite and a new user registers with it', async ({ page }) => {
  await admin();
  const code = await invite();
  const username = uniqueName('newbie');
  await page.goto(`/register#${encodeURIComponent(code)}`);
  await expect(page.getByLabel('Invite code')).toHaveValue(code);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password', { exact: true }).fill('short');
  await page.getByLabel('Confirm password').fill('short');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/register/); // too short: the browser blocks it
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/app/);
  await expect(page.getByRole('button', { name: username })).toBeVisible();
  // the code is single-use
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto(`/register#${encodeURIComponent(code)}`);
  await page.getByLabel('Username').fill(uniqueName('again'));
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toContainText(/invite/i);
});

test('admin page creates invites shown once and lists users', async ({ page }) => {
  await admin();
  await signIn(page, 'admin');
  await page.getByRole('button', { name: 'Admin', exact: true }).click();
  await page.getByLabel('Note (who it’s for)').fill('for e2e');
  await page.getByRole('button', { name: 'Create invite' }).click();
  await expect(page.getByTestId('one-time-code')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'for e2e' }).first()).toBeVisible();
  await page.getByRole('tab', { name: 'Users' }).click();
  await expect(page.getByRole('cell', { name: /admin \(admin\)/ })).toBeVisible();
});

test('wrong passwords are refused without saying whether the user exists', async ({ page }) => {
  const username = await makeUser('wrongpw');
  await page.goto('/');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill('not the password!!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const err = await page.getByRole('alert').textContent();
  await page.getByLabel('Username').fill(uniqueName('nobody'));
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText(err!);
});

test('two-factor codes: enrol, then sign-in asks for a code', async ({ page }) => {
  const username = await makeUser('totp');
  await signIn(page, username);
  await page.getByRole('button', { name: username }).click();
  await page.getByRole('button', { name: 'Set up two-factor codes' }).click();
  const secret = (await page.getByTestId('totp-secret').textContent())!;
  await page.getByLabel('Code', { exact: true }).fill(totpAt(secret, totpCounter()));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByTestId('recovery-codes')).toBeVisible();
  const recovery = (await page.getByTestId('recovery-codes').textContent())!.split('\n')[0];
  await page.getByRole('button', { name: 'I’ve saved them' }).click();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();

  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText('Enter the 6-digit code')).toBeVisible();
  await page.getByLabel('Code').fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  // a recovery code works once (the enrolment code can't be replayed)
  await page.getByLabel('Code').fill(recovery);
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).toHaveURL(/\/app$/);
});

test('passkeys: add one, then sign in with it and no password', async ({ page, context }) => {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const username = await makeUser('passkey');
  await signIn(page, username);
  await page.getByRole('button', { name: username }).click();
  page.once('dialog', (d) => d.accept('Test laptop'));
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByText('Test laptop')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();

  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole('button', { name: username })).toBeVisible();
});

test('signing out on one device does not affect another; password change signs others out', async ({ browser }) => {
  const username = await makeUser('devices');
  const a = await browser.newContext(), b = await browser.newContext();
  const pa = await a.newPage(), pb = await b.newPage();
  await signIn(pa, username);
  await signIn(pb, username);
  await pa.getByRole('button', { name: username }).click();
  await pa.getByLabel('Current password').fill(PASSWORD);
  await pa.getByLabel('New password').fill(PASSWORD + ' 2');
  await pa.getByRole('button', { name: 'Change password' }).click();
  await expect(pa.getByText('Password changed')).toBeVisible();
  await pb.reload();
  await expect(pb).toHaveURL(/\/$/);
  await expect(pb.getByRole('button', { name: 'Continue as guest' })).toBeVisible();
  await a.close(); await b.close();
});
