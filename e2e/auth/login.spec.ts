import { test, expect } from '../fixtures';
import {
  INSECURE_HOST,
  PASSPHRASE,
  PASSWORD,
  isSignedIn,
  setPassword,
  signIn,
} from '../utils/auth';

test.beforeEach(({ request }) => setPassword(request));

test('a deep link survives signing in, query included', async ({ page }) => {
  await page.goto('/?q=cats+%26+dogs');
  await expect(page).toHaveURL(/\/login\?next=/);
  await expect(page.getByRole('link', { name: 'History' })).toHaveCount(0);

  const chatRequest = page.waitForRequest(
    (r) => r.url().endsWith('/api/chat') && r.method() === 'POST',
  );
  await signIn(page);
  expect((await chatRequest).postDataJSON().message.content).toBe(
    'cats & dogs',
  );
  await expect(
    page.getByText('This is a deterministic test answer.'),
  ).toBeVisible();
});

test('signing in never leaves the site', async ({ page, baseURL }) => {
  await page.goto(`/login?next=${encodeURIComponent('//evil.example/x')}`);
  await signIn(page);
  await expect(page).toHaveURL(`${baseURL}/`);
  await expect(page.locator('#message-input')).toBeVisible();
});

test('plain HTTP works in a browser that also signed in over HTTPS', async ({
  page,
  context,
  request,
  baseURL,
}) => {
  const overHttps = await request.post('/api/auth/session', {
    headers: { 'x-forwarded-proto': 'https' },
    data: { password: PASSWORD },
  });
  const [, name, value] =
    /^(yaawc_session_[^=]+)=([^;]+);.*; Secure/.exec(
      overHttps.headers()['set-cookie'],
    ) ?? [];
  // Browsers refuse to let plain HTTP overwrite this one, and never send it.
  await context.addCookies([
    { name, value, domain: INSECURE_HOST, path: '/', secure: true },
  ]);

  await page.goto(`${baseURL!.replace('localhost', INSECURE_HOST)}/login`);
  await signIn(page);
  await expect(page.locator('#message-input')).toBeVisible();
});

test('a forgotten password is reset with the passphrase, ending other sessions', async ({
  page,
  request,
}) => {
  await page.goto('/login');
  await signIn(page, 'not the password');
  await expect(page.getByText('Wrong password')).toBeVisible();

  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await page.getByLabel('Encryption passphrase').fill(PASSPHRASE);
  await page.getByLabel('New password').fill('a brand new password');
  expect(await isSignedIn(request)).toBe(true);
  await page.getByRole('button', { name: 'Reset password' }).click();

  await expect(page.locator('#message-input')).toBeVisible();
  expect(await isSignedIn(page.request)).toBe(true);
  expect(await isSignedIn(request)).toBe(false);
});

test('too many wrong passwords say when to try again', async ({
  page,
  request,
}) => {
  for (let i = 0; i < 5; i++) {
    await request.post('/api/auth/session', { data: { password: 'a guess' } });
  }
  await page.goto('/login');
  await signIn(page, PASSWORD);
  await expect(
    page.getByText(/^Too many attempts\. Try again in \d+ seconds\.$/),
  ).toBeVisible();
  expect(await isSignedIn(page.request)).toBe(false);
});
