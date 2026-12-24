import { describe, expect, it } from 'vitest';
import {
  CLICK_SLOP_PX,
  MAX_ZOOM_PIXEL_RATIO,
  actualSizeZoom,
  clickAction,
  formatZoomPercent,
  isDeliberateClick,
  zoomToggleLabel,
} from './zoom';

// For an image slide the plugin's ceiling is `natural × maxZoomPixelRatio ÷
// fitted` (rounded to 5 places, with `minZoom` 1 at fit) and it ignores the
// `zoom.maxZoom` prop, so this ratio is the only lever between actual size and
// the top. Every anchor below is therefore actual size — the ceiling is that
// anchor times the ratio, and nothing in this module may confuse the two.
//
// Fixture-style geometry used throughout: a 1600px-wide image letterboxed into
// a 1000px slide fits at 160%, so actual size is 1.6 and the ceiling is
// 1.6 × MAX_ZOOM_PIXEL_RATIO = 6.4.
const CEILING = 6.4;
const ACTUAL = 1.6;
// A hair on either side of actual size for the boundary tests: small enough to
// read as "just past", yet two orders of magnitude past the plugin's
// five-decimal rounding (worst-case error 5e-6), so what is pinned is the
// rule's two-sidedness and not the implementation's float representation.
// Inside the plugin's own rounding the image is at actual size, and a click
// there is a no-op by contract.
const HAIR = 0.001;
// The band `clickAction` treats as already-at-actual-size. Private to the
// module, so it is restated here rather than imported: the point is the
// readout's agreement with the band, not its exact width.
const CLICK_NOOP_BAND = 1e-4;

describe('MAX_ZOOM_PIXEL_RATIO', () => {
  it('is the documented distance from actual size to the ceiling', () => {
    expect(MAX_ZOOM_PIXEL_RATIO).toBe(4);
  });

  it('leaves room past actual size, which is the point of the change', () => {
    // 1 would pin the ceiling back at actual size — the old behavior.
    expect(MAX_ZOOM_PIXEL_RATIO).toBeGreaterThan(1);
  });
});

describe('actualSizeZoom', () => {
  it('is the ceiling pulled back by the ratio, not the ceiling itself', () => {
    expect(actualSizeZoom(CEILING)).toBe(ACTUAL);
    expect(actualSizeZoom(4)).toBe(1);
    expect(actualSizeZoom(1)).toBe(0.25);
    expect(actualSizeZoom(12.34567)).toBeCloseTo(3.0864175, 7);
  });

  it('undoes itself exactly, so the ratio is the coupling and not an estimate', () => {
    for (const ceiling of [1, 2.5, CEILING, 12.34567]) {
      const actual = actualSizeZoom(ceiling);
      expect(actual * MAX_ZOOM_PIXEL_RATIO).toBeCloseTo(ceiling, 10);
      expect(actualSizeZoom(actual * MAX_ZOOM_PIXEL_RATIO)).toBeCloseTo(
        actual,
        10,
      );
    }
  });

  it('sits strictly below the ceiling it was derived from', () => {
    expect(actualSizeZoom(CEILING)).toBeLessThan(CEILING);
  });

  it('falls below fit when the image is smaller than the slide', () => {
    // Ceiling 2 means natural is twice the fitted box, so actual size is 0.5:
    // the image never reaches natural size on screen.
    expect(actualSizeZoom(2)).toBeLessThan(1);
  });
});

describe('formatZoomPercent', () => {
  // The readout is a percentage of the image's OWN pixels, which is why the
  // actual-size zoom is an argument and not something recoverable from the zoom
  // itself: 100% means 1:1. The plugin's raw factor is relative to the fitted
  // rect, so it read 100% at fit and put the ceiling wherever the viewport put
  // it — that reading is gone.

  it('reads actual size as exactly 100%, at any anchor', () => {
    expect(formatZoomPercent(ACTUAL, ACTUAL)).toBe('100%');
    // An image that already fits has an actual size of 1, the plugin's floor.
    expect(formatZoomPercent(1, 1)).toBe('100%');
    // Through the derivation the viewer actually feeds it.
    expect(formatZoomPercent(actualSizeZoom(CEILING), ACTUAL)).toBe('100%');
  });

  it('reads below actual size as under 100%, by the arithmetic it claims', () => {
    // 1 ÷ 1.152 is 86.8055…% of the image's own pixels, so it reads 87%.
    expect(formatZoomPercent(1, 1.152)).toBe('87%');
    expect(formatZoomPercent(1.2, 1.5)).toBe('80%');
    // The fixture's own fit: zoom 1 against an actual size of 1.6 is 62.5% of
    // actual size. The plugin caps the fitted rect at natural size, so actual
    // size is never below the fit zoom and this cannot reach 100% while the
    // image still fits.
    expect(formatZoomPercent(1, ACTUAL)).toBe('63%');
  });

  it('climbs past actual size up to the ceiling', () => {
    // A hair past actual size still reads 100%: the readout's one-percent step
    // is far coarser than a zoom moved by that much.
    expect(formatZoomPercent(ACTUAL + HAIR, ACTUAL)).toBe('100%');
    expect(formatZoomPercent(ACTUAL * 1.5, ACTUAL)).toBe('150%');
    expect(formatZoomPercent(ACTUAL * 3, ACTUAL)).toBe('300%');
    expect(formatZoomPercent(CEILING, ACTUAL)).toBe('400%');
  });

  it('reads the ceiling as 400% for every anchor, so the top is viewport-free', () => {
    // The ceiling is the anchor times MAX_ZOOM_PIXEL_RATIO by construction, so
    // the anchor cancels out of the ratio: however large the image and however
    // small the slide, the top of the range reads the same 400%. A readout
    // still keyed to the plugin's raw factor printed a different number per
    // viewport, because there the ceiling was wherever the geometry landed.
    for (const maxZoom of [4, 8, 27.9, 49.38291]) {
      const actual = actualSizeZoom(maxZoom);
      expect(formatZoomPercent(actual * MAX_ZOOM_PIXEL_RATIO, actual)).toBe(
        '400%',
      );
    }
  });

  it('rounds to whole percentages, and says where that rounding switches', () => {
    expect(formatZoomPercent(1.234, 1)).toBe('123%');
    expect(formatZoomPercent(1.235, 1)).toBe('124%');
    expect(formatZoomPercent(2.5, 1)).toBe('250%');
    // Pinned either side of 99.5%, with room to spare rather than on the
    // boundary itself: this is the only place the readout can print 100% for a
    // zoom that is not actual size, and it is the coarser of the two
    // tolerances in play (a 0.5% step here against the click rule's 0.006%),
    // so it is the one a user would notice first.
    expect(formatZoomPercent(ACTUAL * 0.9951, ACTUAL)).toBe('100%');
    expect(formatZoomPercent(ACTUAL * 0.9949, ACTUAL)).toBe('99%');
  });

  it('keeps reading 100% across the band a click ignores', () => {
    // `clickAction` no-ops within CLICK_NOOP_BAND of actual size. Were the
    // readout to drop to 99% inside that band, the user would watch a click do
    // nothing beside a number insisting the image is not at actual size — the
    // two controls have to agree on what "1:1" looks like.
    expect(formatZoomPercent(ACTUAL - CLICK_NOOP_BAND, ACTUAL)).toBe('100%');
    expect(formatZoomPercent(ACTUAL - HAIR, ACTUAL)).toBe('100%');
  });
});

describe('zoomToggleLabel', () => {
  it('offers 1:1 while the image is below actual size', () => {
    expect(zoomToggleLabel(1, ACTUAL)).toBe('1:1');
    expect(zoomToggleLabel(ACTUAL - 0.00001, ACTUAL)).toBe('1:1');
  });

  it('offers Fit at actual size, the boundary included', () => {
    expect(zoomToggleLabel(ACTUAL, ACTUAL)).toBe('Fit');
  });

  it('anchors on actual size, so a zoom far short of the ceiling already offers Fit', () => {
    // 1.7 is 6% past actual size but barely a quarter of the way to the 6.4
    // ceiling: an anchor on the ceiling would still be offering 1:1 here.
    expect(zoomToggleLabel(1.7, ACTUAL)).toBe('Fit');
    expect(zoomToggleLabel(CEILING, ACTUAL)).toBe('Fit');
  });

  it('offers Fit when the image already fits, where actual size is no zoom at all', () => {
    expect(zoomToggleLabel(1, actualSizeZoom(2))).toBe('Fit');
  });
});

// A deliberate click on the image never closes the viewer: it takes the image
// to actual size from either side, and is a no-op when it is already there.
// Closing belongs to the close button, Escape and a backdrop click alone.
describe('clickAction', () => {
  it('zooms up to actual size while the image is below it', () => {
    expect(clickAction(1, ACTUAL)).toBe('zoom');
    expect(clickAction(ACTUAL - HAIR, ACTUAL)).toBe('zoom');
  });

  it('is a no-op at actual size, the boundary included', () => {
    expect(clickAction(ACTUAL, ACTUAL)).toBe('none');
  });

  it('zooms back down to actual size everywhere past it, up to the ceiling', () => {
    expect(clickAction(ACTUAL + HAIR, ACTUAL)).toBe('zoom');
    expect(clickAction(1.7, ACTUAL)).toBe('zoom');
    expect(clickAction((ACTUAL + CEILING) / 2, ACTUAL)).toBe('zoom');
    expect(clickAction(CEILING, ACTUAL)).toBe('zoom');
  });

  it('answers zoom on a slide that already fits, where actual size is below the floor', () => {
    // Actual size 0.5 sits under the plugin's minZoom of 1, so the zoom the
    // click asks for is one the library clamps back to fit — the action is
    // still `zoom`, and never a close.
    expect(clickAction(1, actualSizeZoom(2))).toBe('zoom');
  });
});

// The gate in front of every slide click: panning a zoomed image, or the
// second click of a double-click, must not act on the slide.
describe('CLICK_SLOP_PX', () => {
  it('is a few pixels of pointer jitter, not a threshold a pan could hide inside', () => {
    expect(CLICK_SLOP_PX).toBeGreaterThan(0);
    expect(CLICK_SLOP_PX).toBeLessThan(20);
  });
});

// Travel is the distance the pointer covered between press and release; the
// slop is the travel a click may still get away with, so exactly the slop is
// deliberate and one pixel past it is not.
describe('isDeliberateClick', () => {
  it('admits a stationary single click', () => {
    expect(isDeliberateClick(0, 1)).toBe(true);
  });

  it('admits travel up to the slop itself, and nothing beyond it', () => {
    expect(isDeliberateClick(CLICK_SLOP_PX, 1)).toBe(true);
    expect(isDeliberateClick(CLICK_SLOP_PX + 1, 1)).toBe(false);
  });

  it('vetoes a pan however single the click is', () => {
    expect(isDeliberateClick(200, 1)).toBe(false);
  });

  it('hands the second click of a double-click to the Zoom plugin', () => {
    expect(isDeliberateClick(0, 2)).toBe(false);
  });

  it('vetoes every later click of a burst the same way', () => {
    // `detail` counts the click's place in the burst, so a triple-click's
    // third click is the same accident as a double-click's second: closing on
    // it would repeat the bug being fixed, not avoid it.
    expect(isDeliberateClick(0, 3)).toBe(false);
    expect(isDeliberateClick(CLICK_SLOP_PX, 9)).toBe(false);
  });

  it('lets travel only veto, never grant', () => {
    expect(isDeliberateClick(-10, 2)).toBe(false);
    expect(isDeliberateClick(200, 2)).toBe(false);
  });

  it('reads travel as a magnitude, so a negative distance is no travel at all', () => {
    expect(isDeliberateClick(-1, 1)).toBe(true);
  });
});

describe('zoom control agreement', () => {
  it('points the toggle and the click at actual size from either side', () => {
    // Below actual size the toggle offers the way up (`1:1`) and a click takes
    // it; at actual size a click is a no-op; past it a click takes the way
    // back down. Neither control ever answers a click with a close.
    for (const zoom of [
      1,
      1.5,
      ACTUAL - HAIR,
      ACTUAL,
      ACTUAL + HAIR,
      2,
      CEILING,
    ]) {
      expect(zoomToggleLabel(zoom, ACTUAL)).toBe(
        zoom >= ACTUAL ? 'Fit' : '1:1',
      );
      expect(clickAction(zoom, ACTUAL)).toBe(zoom === ACTUAL ? 'none' : 'zoom');
    }
  });

  it('keeps the overshoot range one click away from actual size', () => {
    // The whole stretch between actual size and the ceiling is new ground this
    // change opens: the toggle never offers 1:1 from inside it, and a click
    // there answers `zoom` — back down to actual size — so inspecting pixels
    // can never dismiss the viewer the way the old rule did.
    for (const zoom of [(ACTUAL + CEILING) / 2, CEILING]) {
      expect(zoomToggleLabel(zoom, ACTUAL)).toBe('Fit');
      expect(clickAction(zoom, ACTUAL)).toBe('zoom');
    }
    expect(clickAction(ACTUAL, ACTUAL)).toBe('none');
  });

  it('lands a click at actual size as a no-op, not a close and not a zoom', () => {
    const target = actualSizeZoom(CEILING);
    expect(clickAction(target, target)).toBe('none');
    expect(zoomToggleLabel(target, target)).toBe('Fit');
  });
});
