import { test, expect } from '../fixtures';
import { SettingsPage } from '../pages/SettingsPage';
import { EXTENSION_RELEASE, seedExtensionReleases } from '../utils/seed';

test('Settings links the newest signed extension build', async ({ page }) => {
  seedExtensionReleases();
  const settings = new SettingsPage(page);
  await settings.goto();
  await settings.openSection('Browser Extension');

  const install = page.getByRole('link', {
    name: `Install for Firefox (v${EXTENSION_RELEASE.version})`,
  });
  await expect(install).toHaveAttribute(
    'href',
    `/api/browser-extension/releases/yaawc-${EXTENSION_RELEASE.version}.xpi`,
  );
});
