import path from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';

/**
 * Not `../fixtures`: its overlay check reads the dev server's own indicator as
 * an error toast. This one still fails on page errors and the error dialog.
 */
export const test = base.extend({
  page: async ({ page }, use, testInfo) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    await page.addInitScript(
      (theme) => localStorage.setItem('appTheme', theme),
      testInfo.project.name,
    );

    await use(page);

    await expect(page.locator('[data-nextjs-dialog]')).not.toBeVisible();
    expect(pageErrors).toHaveLength(0);
  },
});

export { expect };

const HIDE_DEV_CHROME =
  '[data-nextjs-toast], .tsqd-parent-container { display: none !important; }';

/**
 * Save `<run>/<name>-<theme>.png` once the theme is applied and every image in
 * frame has decoded. Assert the state you came for before calling this.
 */
export async function capture(
  page: Page,
  name: string,
  { fullPage = false } = {},
): Promise<void> {
  const theme = test.info().project.name;
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect
    .poll(
      () =>
        page.evaluate(
          (all) =>
            [...document.images]
              .filter((image) => {
                // Not by size: a pending or broken image can collapse to zero.
                const box = image.getBoundingClientRect();
                return (
                  image.checkVisibility() &&
                  (all || (box.bottom >= 0 && box.top < innerHeight))
                );
              })
              .filter((image) => !image.complete || !image.naturalWidth)
              .map((image) => image.currentSrc || image.src),
          fullPage,
        ),
      { message: 'images that never decoded' },
    )
    .toEqual([]);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({
    path: path.join(process.env.EVIDENCE_OUT!, `${name}-${theme}.png`),
    animations: 'disabled',
    style: HIDE_DEV_CHROME,
    fullPage,
  });
}
