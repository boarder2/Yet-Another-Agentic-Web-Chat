import { test, expect } from '../fixtures';
import { seedNotifications } from '../utils/seed';

/**
 * The mobile bottom bar's notification bell — the same shared notification
 * center as the desktop sidebar's, triggered from the `lg:hidden` bar item
 * (`NotificationBellMobile`).
 *
 * This spec lives in the serial project (single worker) because the
 * notification inbox is one global key that the sibling UI spec
 * (`notifications-desktop.spec.ts`) and the pipeline spec
 * (`notifications.spec.ts`) also mutate. Serial ordering plus
 * restore-to-empty cleanup keeps every spec's inbox clean: the desktop spec
 * runs first and clears in a `finally`, this spec's seeded fit test seeds
 * and restores in a `finally`, and the pipeline spec resets to defaults
 * before it starts. Seeding is safe here precisely because of the single
 * worker — no other spec can observe a seed mid-test.
 */

test.describe('phone viewport', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the bar bell shows its Notifs label and opens the shared panel on the empty state; no badge at zero unread', async ({
    page,
  }) => {
    await page.goto('/');
    // Exactly one bell resolves at phone widths: the desktop rail is
    // display:none, so its bell is out of the a11y tree. The locator
    // substring-matches the mobile bell's accessible name (now "Notifs
    // notification center" — the label leads it for voice control).
    const bell = page.getByRole('button', { name: 'Notification center' });
    await expect(bell).toBeVisible();
    await expect(bell).toContainText('Notifs');

    // Zero unread: no SplitPill badge in the trigger.
    await expect(bell).not.toContainText(/\d/);

    // Hydration-tolerant open — the `openBell` pattern from
    // notifications-desktop.spec.ts: a click before React attaches handlers
    // does nothing, so retry until the panel shows, and skip the click when
    // the panel is already open (a second click would toggle it closed).
    const empty = page.getByText('No notifications');
    await expect(async () => {
      if (!(await empty.isVisible())) {
        await bell.click();
      }
      await expect(empty).toBeVisible();
    }).toPass({ timeout: 15_000 });
  });
});

test.describe('tightest viewport', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('the six-item bar has no horizontal overflow and the bell is visible', async ({
    page,
  }) => {
    await page.goto('/');
    const bell = page.getByRole('button', { name: 'Notification center' });
    await expect(bell).toBeVisible();

    // The six items size to their labels' min-content; at 375px the bar must
    // fit them without clipping (the pre-fix gap-x-6 pushed History and the
    // bell off-screen). Measured on the bar itself: a fixed-position
    // element's overflow never reaches documentElement.scrollWidth in
    // Chromium (verified by probe — a 105px bar overflow left the document
    // at 375), so a document-level check is blind to this regression.
    const bar = page.locator('div.fixed.bottom-0', { hasText: 'Notifs' });
    const barFit = await bar.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(barFit.scrollWidth).toBeLessThanOrEqual(barFit.clientWidth);

    // The right-most item (the bell) is fully on-screen — the clipping a
    // user would actually see.
    const box = await bell.boundingBox();
    if (!box) throw new Error('bell has no bounding box');
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
  });

  test('unread seeded at 375px: the bar and badge cause no horizontal overflow', async ({
    page,
    request,
  }) => {
    // Seed unread notifications so the bell carries its SplitPill badge.
    // Safe here: the serial project runs on a single worker, so no other
    // spec observes this seed mid-test. Restored to empty in the `finally`.
    seedNotifications([
      {
        kind: 'run_finished',
        title: 'Fit regression seed A',
        body: 'Open the chat to read it.',
        read: false,
      },
      {
        kind: 'run_finished',
        title: 'Fit regression seed B',
        body: 'Open the chat to read it.',
        read: false,
      },
    ]);

    try {
      await page.goto('/');
      const bell = page.getByRole('button', { name: 'Notification center' });
      // Wait for the polled inbox to land the badge before measuring.
      await expect(bell).toContainText(/\d/);

      // Bar-surface fit — the same proven-sensitive checks as the
      // zero-unread test. This test originally asserted the document-level
      // overflow instead; that check is blind to the fixed bar (a
      // fixed-position element's overflow never reaches
      // documentElement.scrollWidth in Chromium) and red on the pre-existing
      // MessageInput composer-row overflow at 375px (384px, badge-
      // independent — measured with an empty inbox; MessageInput is
      // untouched this round). That composer overflow is surfaced for a
      // ticket, not asserted here.
      const bar = page.locator('div.fixed.bottom-0', { hasText: 'Notifs' });
      const barFit = await bar.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(barFit.scrollWidth).toBeLessThanOrEqual(barFit.clientWidth);

      const box = await bell.boundingBox();
      if (!box) throw new Error('bell has no bounding box');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    } finally {
      const res = await request.delete('/api/notifications');
      expect(res.ok()).toBe(true);
    }
  });
});

test.describe('desktop viewport', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the mobile bar and its bell are not visible; the desktop rail bell is the only one', async ({
    page,
  }) => {
    await page.goto('/');
    // Exactly one "Notification center" button resolves at desktop widths:
    // the mobile bar is display:none, so its bell is out of the a11y tree.
    const bell = page.getByRole('button', { name: 'Notification center' });
    await expect(bell).toBeVisible();

    // The mobile bar is display:none at this width — its trimmed label and
    // bell never show.
    const mobileBar = page.locator('div.fixed.bottom-0', {
      hasText: 'Notifs',
    });
    await expect(mobileBar).toBeHidden();
  });
});
