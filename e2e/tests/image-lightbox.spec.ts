import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { MAX_ZOOM_PIXEL_RATIO } from '@/lib/lightbox/zoom';
import { test, expect } from '../fixtures';
import { seedChat, seedZoomableImage, setAnswerContent } from '../utils/seed';

/** The zoom readout, e.g. `57%` or `100%`. It is a percentage of the image's
 *  OWN pixels, so 100% is actual size and the fitted rect reads below it on any
 *  image larger than its slide. */
function readout(viewer: Locator): Locator {
  return viewer.getByText(/^\d+%$/);
}

/** The readout as a number, so `100%` reads 100. */
async function readoutPercent(viewer: Locator): Promise<number> {
  return Number.parseInt(
    (await readout(viewer).innerText()).replace('%', ''),
    10,
  );
}

/**
 * Asserts the readout reads exactly `percent`, with no slack. Reserved for the
 * two levels this change makes exact — actual size (100%) and the ceiling
 * (ratio × 100%) — neither of which depends on the fixture's geometry, so a
 * derived value with rounding slack would throw away the precision being pinned.
 * Everything geometry-dependent goes through `expectReadoutPercent`.
 */
async function expectReadoutExact(viewer: Locator, percent: number) {
  await expect(readout(viewer)).toHaveText(`${percent}%`);
}

/**
 * Compares the readout against a derived percentage, allowing a point of slack:
 * the readout rounds to whole percent and the fitted box is measured in CSS
 * pixels, so the derivation can miss the library's own rounding by a fraction.
 */
async function expectReadoutPercent(viewer: Locator, expected: number) {
  await expect
    .poll(async () => Math.abs((await readoutPercent(viewer)) - expected))
    .toBeLessThanOrEqual(1);
}

/** The fixture's natural width — what "actual size" means for it. */
async function naturalWidth(viewer: Locator): Promise<number> {
  const width = await slideImage(viewer).evaluate(
    (element) => (element as HTMLImageElement).naturalWidth,
  );
  if (!width) throw new Error('fixture image has no natural width');
  return width;
}

/**
 * The readout's level at fit, derived from the fixture's real geometry rather
 * than assumed from a viewport. The viewer letterboxes the image into the slide
 * and the plugin works from that box, so at fit the image occupies
 * `fitted ÷ natural` of its own pixels — under 100% whenever the image is larger
 * than its slide. Both numbers are measured off the DOM, and only at fit: once
 * zoomed, `boundingBox()` reports the scaled box.
 *
 * On `Desktop Chrome`'s 1280x720 the slide rect is the viewport less the
 * carousel's 16px padding (1248x688), which letterboxes the 1600px-wide fixture
 * to 917px — so the viewer opens at 917/1600 = 57%, not the 100% the plugin's
 * raw zoom factor used to print there.
 */
async function fitPercent(viewer: Locator): Promise<number> {
  const image = slideImage(viewer);
  const fittedPx = (await image.boundingBox())?.width;
  if (!fittedPx) throw new Error('fixture image has no box');
  return Math.round((fittedPx / (await naturalWidth(viewer))) * 100);
}

/**
 * Clicks Zoom in until the control disables itself — the plugin turning off its
 * own button at `zoom >= maxZoom`, i.e. the ceiling — reporting each level it
 * reaches. Bounded, so a ceiling that never arrives fails the test rather than
 * the timeout.
 */
async function climbToCeiling(
  viewer: Locator,
  onLevel?: (percent: number) => Promise<void>,
) {
  const zoomIn = viewer.getByRole('button', { name: 'Zoom in' });
  for (let clicks = 0; clicks < 12; clicks++) {
    if (await zoomIn.isDisabled()) break;
    // The plugin publishes its zoom through a passive effect, so the DOM lags the
    // click. The readout and the button's `disabled` come out of one committed
    // render, though, so waiting for the readout to move is what makes the next
    // `isDisabled()` read trustworthy.
    const before = await readoutPercent(viewer);
    await zoomIn.click();
    await expect.poll(() => readoutPercent(viewer)).not.toBe(before);
    await onLevel?.(await readoutPercent(viewer));
  }
  await expect(zoomIn).toBeDisabled();
}

/** Drives the `1:1` toggle, which lands the image on its actual-size zoom —
 *  the level a deliberate click leaves alone, and the anchor a click from past
 *  it returns to. */
async function zoomToActualSize(viewer: Locator) {
  await viewer.getByRole('button', { name: '1:1', exact: true }).click();
  // Two proofs that the toggle really landed on the image's own pixels, because
  // the readout on its own would only ever prove the readout. The rendered box
  // is the natural width in CSS pixels — polled through the plugin's 500ms zoom
  // animation, which is why it can lag the readout — and the readout, a
  // percentage of actual size as of this change, says exactly 100%.
  await expect
    .poll(async () => {
      const box = await slideImage(viewer).boundingBox();
      if (!box) return Number.POSITIVE_INFINITY;
      return Math.abs(box.width - (await naturalWidth(viewer)));
    })
    .toBeLessThanOrEqual(1);
  await expectReadoutExact(viewer, 100);
}

// The library's exit fade (`animation.fade`, which the viewer leaves at its
// 250ms default) keeps a closing viewer's box alive, so "still open" only means
// something once that window has gone by.
const EXIT_FADE_MS = 250;

// Longer than the plugin's 500ms zoom transition, so a zoom that a second
// control had started has landed by the time a spec calls it a no-op.
const ZOOM_SETTLE_MS = 500;

async function expectStillOpen(page: Page, viewer: Locator) {
  await expect(viewer).toBeVisible();
  await page.waitForTimeout(EXIT_FADE_MS * 2);
  await expect(viewer).toBeVisible();
}

/** A chat whose single answer is one wide fixture image, with the viewer open on it. */
async function openViewer(
  page: Page,
  request: APIRequestContext,
): Promise<Locator> {
  const chatId = await seedChat(request, {
    content: 'Show me the fixture image',
  });
  const fixture = await seedZoomableImage(request);

  setAnswerContent(chatId, `![First fixture](${fixture.imageUrl})`);

  await page.goto(`/c/${chatId}`);
  await page
    .locator('[data-answer]')
    .last()
    .getByRole('button', { name: 'First fixture' })
    .click();

  const viewer = page.getByRole('dialog', { name: 'Lightbox' });
  await expect(viewer).toBeVisible();
  await expect(readout(viewer)).toBeVisible();
  return viewer;
}

type Point = { x: number; y: number };

/**
 * A point on the image that is inside the viewport: at actual size the image is
 * larger than the viewport, so its own centre can be off-screen.
 */
async function pointOnImage(page: Page, image: Locator): Promise<Point> {
  const viewport = page.viewportSize();
  const box = await image.boundingBox();
  if (!viewport || !box) throw new Error('fixture image has no box');
  const clamp = (value: number, max: number) =>
    Math.min(Math.max(value, 0), max);
  return {
    x: clamp(box.x + box.width / 2, viewport.width - 1),
    y: clamp(box.y + box.height / 2, viewport.height - 1),
  };
}

/**
 * A point on the empty viewer around the image, in the band above it: the
 * portrait viewport of the backdrop specs letterboxes the 4:3 fixture, so that
 * band is real area rather than image.
 */
async function pointAroundImage(
  viewer: Locator,
  image: Locator,
): Promise<Point> {
  const imageBox = await image.boundingBox();
  const viewerBox = await viewer.boundingBox();
  if (!imageBox || !viewerBox) throw new Error('viewer has no box');
  return {
    x: imageBox.x + imageBox.width / 2,
    y: (viewerBox.y + imageBox.y) / 2,
  };
}

/** Press, travel, release — what a drag looks like to the DOM. */
async function drag(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

async function panImage(page: Page, image: Locator, travelPx: number) {
  const { x, y } = await pointOnImage(page, image);
  await drag(page, { x, y }, { x: x + travelPx, y });
}

/**
 * The image of the slide on show. The carousel keeps preloaded neighbours in
 * the DOM as inert copies of the same image, so the visible slide is the one
 * group that is not inert.
 */
function slideImage(viewer: Locator): Locator {
  return viewer.locator('[role="group"]:not([inert]) img');
}

test.describe('image lightbox', () => {
  test('zooms to actual size, pages between the images of a message, and closes on Escape', async ({
    page,
    request,
  }) => {
    const chatId = await seedChat(request, {
      content: 'Show me the fixture images',
    });
    const first = await seedZoomableImage(request);
    const second = await seedZoomableImage(request);

    setAnswerContent(
      chatId,
      [
        'Two fixture images:',
        '',
        `![First fixture](${first.imageUrl})`,
        '',
        `![Second fixture](${second.imageUrl})`,
      ].join('\n'),
    );

    await page.goto(`/c/${chatId}`);
    const answer = page.locator('[data-answer]').last();

    // The whole image is the trigger, and its alt is the accessible name.
    await answer.getByRole('button', { name: 'First fixture' }).click();

    const viewer = page.getByRole('dialog', { name: 'Lightbox' });
    await expect(viewer).toBeVisible();
    // Two markdown images page as one deck in document order.
    await expect(viewer.getByText('1 / 2', { exact: true })).toBeVisible();

    // The fixture is wider than its slide, so it opens BELOW 100%: the readout
    // is a percentage of the image's own pixels, and at fit those pixels are
    // shrunk into the letterboxed rect. Derived, not assumed — see
    // `fitPercent`. (This used to read 100%, because the plugin's raw factor is
    // relative to the fitted rect.)
    await expectReadoutPercent(viewer, await fitPercent(viewer));

    // Lands on the image's own pixels, which the readout calls exactly 100%.
    await zoomToActualSize(viewer);

    // At actual size the toggle offers the way back down to fit.
    await expect(
      viewer.getByRole('button', { name: 'Fit', exact: true }),
    ).toBeVisible();

    await viewer.getByRole('button', { name: 'Next' }).click();
    await expect(viewer.getByText('2 / 2', { exact: true })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
  });

  // A slide click acts only when it was a deliberate click: no travel, and not
  // part of a multi-click burst the Zoom plugin answers itself.
  test('panning a zoomed image leaves the viewer open and still zoomed', async ({
    page,
    request,
  }) => {
    const viewer = await openViewer(page, request);
    await zoomToActualSize(viewer);

    // The bug's mechanism: releasing a pan still emits a click on the slide, so
    // the test is only meaningful while that click really arrives.
    await slideImage(viewer).evaluate((image) => {
      image.dataset.clicks = '0';
      image.addEventListener('click', () => {
        image.dataset.clicks = String(Number(image.dataset.clicks) + 1);
      });
    });

    await panImage(page, slideImage(viewer), 200);

    await expect(slideImage(viewer)).toHaveAttribute('data-clicks', '1');
    await expectStillOpen(page, viewer);
    // Still zoomed: the pan moved the image, it did not reset it. Actual size
    // IS 100% now, so the proof that the zoom survived is that the number is
    // still 100% rather than fallen back to the level it opened at.
    await expectReadoutExact(viewer, 100);
  });

  // The old rule closed here. A deliberate click at actual size is now a no-op:
  // the viewer stays open and the readout does not move — closing belongs to
  // the close button, Escape and a backdrop click alone.
  test('a deliberate click at actual size leaves the viewer open and unchanged', async ({
    page,
    request,
  }) => {
    const viewer = await openViewer(page, request);
    await zoomToActualSize(viewer);
    // What this change is about, stated directly: the 1:1 state reads exactly
    // 100%. The click below must leave that string untouched.
    await expectReadoutExact(viewer, 100);
    const readoutAtActual = await readout(viewer).innerText();

    // The no-op is only meaningful while the click really arrives: a viewer
    // that never saw the click would also stay open and unchanged.
    await slideImage(viewer).evaluate((image) => {
      image.dataset.clicks = '0';
      image.addEventListener('click', () => {
        image.dataset.clicks = String(Number(image.dataset.clicks) + 1);
      });
    });

    const { x, y } = await pointOnImage(page, slideImage(viewer));
    await page.mouse.click(x, y);

    await expect(slideImage(viewer)).toHaveAttribute('data-clicks', '1');
    await expectStillOpen(page, viewer);
    await expect(readout(viewer)).toHaveText(readoutAtActual);
  });

  // The point of the change: past actual size a deliberate click no longer
  // closes the viewer — it takes the image back down to actual size. Driven up
  // from the 1:1 state with the zoom-in control, so the overshoot is real
  // rather than assumed.
  test('a click past actual size returns the image to actual size and leaves the viewer open', async ({
    page,
    request,
  }) => {
    const viewer = await openViewer(page, request);

    await zoomToActualSize(viewer);
    // One press of Zoom in doubles the zoom (the plugin's zoomInMultiplier), and
    // the readout is that zoom over the anchor — so doubling from the anchor
    // reads exactly 200% of actual size at any geometry: past 1:1, well under
    // the 400% ceiling.
    await viewer.getByRole('button', { name: 'Zoom in' }).click();
    await expectReadoutPercent(viewer, 200);

    const { x, y } = await pointOnImage(page, slideImage(viewer));
    await page.mouse.click(x, y);

    // The readout's move is the proof the click arrived and was answered:
    // nothing else in the viewer changes the zoom on its own.
    await expectReadoutExact(viewer, 100);
    await expectStillOpen(page, viewer);
  });

  test('a double-click leaves the viewer open for the Zoom plugin', async ({
    page,
    request,
  }) => {
    const viewer = await openViewer(page, request);

    const { x, y } = await pointOnImage(page, slideImage(viewer));
    await page.mouse.dblclick(x, y);

    await expectStillOpen(page, viewer);
  });

  // The viewer closes on a click outside the image like every other overlay
  // here does. Portrait viewport: the 4:3 fixture letterboxes to a middle band,
  // leaving empty viewer above it to click.
  test('clicking the area around the image closes the viewer', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 800, height: 1200 });
    const viewer = await openViewer(page, request);

    const point = await pointAroundImage(viewer, slideImage(viewer));
    await page.mouse.click(point.x, point.y);

    await expect(viewer).toBeHidden();
  });

  // Below actual size the viewer's own rule owns a slide click: it zooms rather
  // than closing, so backdrop close did not take the click first.
  test('clicking the image below actual size zooms instead of closing', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 800, height: 1200 });
    const viewer = await openViewer(page, request);
    // Below 100% on opening, and lower than the landscape viewport reaches: the
    // portrait slide letterboxes the fixture narrower still.
    await expectReadoutPercent(viewer, await fitPercent(viewer));

    const { x, y } = await pointOnImage(page, slideImage(viewer));
    await page.mouse.click(x, y);

    await expectStillOpen(page, viewer);
    // The click took the image to actual size, which the readout calls 100%.
    await expectReadoutExact(viewer, 100);
  });

  // The change itself: actual size is no longer the top, so zoom-in keeps going
  // — and the top is now the same number everywhere. The plugin's ceiling is
  // natural × ratio ÷ fitted and the anchor is that same ceiling over the ratio,
  // so the anchor cancels out of the readout and the ceiling is ratio × 100%
  // whatever the geometry. Two viewports on purpose: the fit level differs
  // between them (57% against 48%) while the ceiling does not, which is exactly
  // the invariance a raw-factor readout got wrong — it printed a different top
  // per viewport, 698% here against 833%.
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 800, height: 1200 },
  ]) {
    test(`zooming in past actual size climbs to a ${
      MAX_ZOOM_PIXEL_RATIO * 100
    }% ceiling at ${viewport.width}x${viewport.height}`, async ({
      page,
      request,
    }) => {
      await page.setViewportSize(viewport);
      const viewer = await openViewer(page, request);
      // The geometry-dependent half: opens below 100%, at this viewport's fit.
      await expectReadoutPercent(viewer, await fitPercent(viewer));

      await zoomToActualSize(viewer);
      await climbToCeiling(viewer);
      // The geometry-independent half: exactly the ratio × 100%, no slack.
      await expectReadoutExact(viewer, MAX_ZOOM_PIXEL_RATIO * 100);

      // Stopping is the ceiling, not the button running out of clicks: the
      // plugin's own wheel zoom-in — a different control over the same clamp —
      // cannot push past it either. A slide click would take the image back down
      // to actual size at this zoom, so the pointer only hovers.
      const { x, y } = await pointOnImage(page, slideImage(viewer));
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, -600);
      await page.waitForTimeout(ZOOM_SETTLE_MS);

      await expectReadoutExact(viewer, MAX_ZOOM_PIXEL_RATIO * 100);
      await expect(viewer).toBeVisible();
    });
  }

  // Past actual size the toggle offers the way back down to fit — `1:1` would
  // mean shrinking to a level the user is already past — and from there the
  // `1:1` preset still lands on the image's own pixels rather than the ceiling.
  test('the toggle offers Fit past actual size, and 1:1 still lands on actual size', async ({
    page,
    request,
  }) => {
    const viewer = await openViewer(page, request);
    // Read at fit, before anything moves the image: this is the level the
    // readout returns to when the toggle sends it back down.
    const fit = await fitPercent(viewer);

    await zoomToActualSize(viewer);
    // Checked at every level on the way up, not only at the top: the stretch
    // between actual size and the ceiling is new ground, and a toggle anchored
    // on the ceiling would still be offering 1:1 halfway through it.
    await climbToCeiling(viewer, async (percent) => {
      // Past actual size the readout is above 100% by definition — that is what
      // the anchor means now.
      expect(percent).toBeGreaterThan(100);
      await expect(
        viewer.getByRole('button', { name: 'Fit', exact: true }),
      ).toBeVisible();
      await expect(
        viewer.getByRole('button', { name: '1:1', exact: true }),
      ).toHaveCount(0);
    });

    await expect(
      viewer.getByRole('button', { name: 'Fit', exact: true }),
    ).toBeVisible();
    await expect(
      viewer.getByRole('button', { name: '1:1', exact: true }),
    ).toHaveCount(0);

    await viewer.getByRole('button', { name: 'Fit', exact: true }).click();
    // Fit is the letterboxed rect again, so the readout falls back to the
    // derived below-100% level it opened at — not to 100%, which would mean the
    // readout had quietly gone back to being relative to the fitted rect.
    await expectReadoutPercent(viewer, fit);

    const oneToOne = viewer.getByRole('button', { name: '1:1', exact: true });
    await expect(oneToOne).toBeVisible();
    await oneToOne.click();
    await expectReadoutExact(viewer, 100);
  });

  // Straight up, so no swipe gesture starts and the only thing that can keep the
  // viewer open is the library refusing a release that landed somewhere other
  // than where the press started.
  test('dragging from the image onto the area around it leaves it open', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 800, height: 1200 });
    const viewer = await openViewer(page, request);
    const image = slideImage(viewer);

    await drag(
      page,
      await pointOnImage(page, image),
      await pointAroundImage(viewer, image),
    );

    await expectStillOpen(page, viewer);
  });
});
