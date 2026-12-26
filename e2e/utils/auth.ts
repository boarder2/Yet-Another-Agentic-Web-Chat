import {
  expect,
  type APIRequestContext,
  type FrameLocator,
  type Page,
} from '@playwright/test';

/** What the test servers run with; proves the operator to `/api/auth/password`. */
export const PASSPHRASE = 'e2e-test-passphrase-not-a-secret';
export const PASSWORD = 'correct horse battery';
/** Resolves to the auth server in the `auth` project's browser only. */
export const INSECURE_HOST = 'yaawc.test';

/**
 * Sets (or resets) the instance's password and signs `request` in. Also clears
 * both throttles, so each spec can start with it.
 */
export async function setPassword(
  request: APIRequestContext,
  password = PASSWORD,
) {
  const res = await request.post('/api/auth/password', {
    data: { passphrase: PASSPHRASE, password },
  });
  expect(res.status()).toBe(204);
}

/** Leaves the instance open, whatever the previous spec did. */
export async function removePassword(request: APIRequestContext) {
  await setPassword(request);
  const res = await request.delete('/api/auth/password', {
    data: { currentPassword: PASSWORD },
  });
  expect(res.status()).toBe(204);
}

export const isSignedIn = async (request: APIRequestContext) =>
  (await request.get('/api/settings')).ok();

export async function readSettings(
  request: APIRequestContext,
): Promise<Record<string, string>> {
  const res = await request.get('/api/settings');
  expect(res.status()).toBe(200);
  return res.json();
}

/** Fills the sign-in form, on `/login` and in the modal alike. */
export async function signIn(scope: Page | FrameLocator, password = PASSWORD) {
  await scope.getByLabel('Password', { exact: true }).fill(password);
  await scope.getByRole('button', { name: 'Sign in', exact: true }).click();
}
