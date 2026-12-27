import { test, expect } from '../fixtures';
import { HomePage } from '../pages/HomePage';
import { DashboardPage } from '../pages/DashboardPage';
import { WorkspacesPage } from '../pages/WorkspacesPage';
import { HistoryPage } from '../pages/HistoryPage';
import { SettingsPage } from '../pages/SettingsPage';

const DESTINATIONS = [
  { label: 'Chat', url: '/', POM: HomePage, landmark: '#message-input' },
  {
    label: 'Dashboard',
    url: '/dashboard',
    POM: DashboardPage,
    heading: 'Dashboard',
  },
  {
    label: 'Workspaces',
    url: '/workspaces',
    POM: WorkspacesPage,
    heading: 'Workspaces',
  },
  { label: 'Automations', url: '/automations', heading: 'Workflows' },
  { label: 'History', url: '/history', POM: HistoryPage, heading: 'History' },
] as const;

test.describe('navigation: sidebar links', () => {
  for (const d of DESTINATIONS) {
    test(`navigate to ${d.label} via sidebar link`, async ({ page }) => {
      await page.goto('/');
      await page.waitForLoadState('networkidle');

      // Click the sidebar nav link (desktop layout: fixed sidebar). The
      // new-chat button also links to "/", so target the nav link (last match).
      const link = page.locator(`.hidden.lg\\:fixed a[href="${d.url}"]`).last();
      await link.click();

      await page.waitForURL((u) => u.pathname === d.url);

      // Assert the destination's landmark is visible.
      if ('heading' in d && d.heading) {
        await expect(
          page.getByRole('heading', { name: d.heading, exact: true }),
        ).toBeVisible({ timeout: 15_000 });
      } else if ('landmark' in d && d.landmark) {
        await expect(page.locator(d.landmark)).toBeVisible({ timeout: 15_000 });
      }

      await test.step(`sidebar active state for ${d.label}`, async () => {
        // The active link has bg-surface-2 and text-accent classes, both
        // after client-side navigation...
        const activeLink = page
          .locator(`.hidden.lg\\:fixed a[href="${d.url}"]`)
          .last();
        await expect(activeLink).toBeVisible();
        const classes = (await activeLink.getAttribute('class')) ?? '';
        expect(classes).toContain('bg-surface-2');
        expect(classes).toContain('text-accent');

        // ...and after a direct load (SSR/usePathname on first paint).
        await page.goto(d.url);
        await page.waitForLoadState('networkidle');

        const activeLinkDirect = page
          .locator(`.hidden.lg\\:fixed a[href="${d.url}"]`)
          .last();
        await expect(activeLinkDirect).toBeVisible();
        const directClasses =
          (await activeLinkDirect.getAttribute('class')) ?? '';
        expect(directClasses).toContain('bg-surface-2');
        expect(directClasses).toContain('text-accent');
      });
    });
  }

  test('sidebar has no Monitors link', async ({ page }) => {
    // Monitors moved under /automations and is reached from its tab bar.
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await expect(
      page.locator('.hidden.lg\\:fixed a[href="/monitors"]'),
    ).toHaveCount(0);
  });
});

test.describe('navigation: Settings', () => {
  test('opens the settings modal via the sidebar button', async ({ page }) => {
    const settings = new SettingsPage(page);
    await settings.goto();
    await expect(settings.isOpen()).resolves.toBe(true);

    // The settings dialog heading should be visible.
    await expect(page.getByText('Settings').first()).toBeVisible();

    await settings.close();
    await expect(settings.isOpen()).resolves.toBe(false);
  });
});
