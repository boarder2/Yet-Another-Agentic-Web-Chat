/** Pure zoom maths for the image viewer's controls.
 *
 * The library's Zoom plugin only exposes its state through `render.buttonZoom`
 * inside the lightbox tree, so the readout and the toggle are driven by these
 * helpers instead of a hook. */

/** How far past actual size the user may zoom in. For an image slide the
 *  plugin's ceiling is natural × this ratio ÷ fitted and it ignores
 *  `zoom.maxZoom`, so this ratio is the only lever; 1 would put the ceiling
 *  back at actual size. */
export const MAX_ZOOM_PIXEL_RATIO = 4;

/** The zoom level showing the image at its natural pixel size: the plugin's
 *  ceiling divided by that ratio. */
export function actualSizeZoom(maxZoom: number): number {
  return maxZoom / MAX_ZOOM_PIXEL_RATIO;
}

/** The readout: the zoom level as a percentage of ACTUAL size, so 1:1 reads
 *  100% and an image shown smaller than its natural size reads below it.
 *  `zoom` is the plugin's factor relative to the fitted rect. */
export function formatZoomPercent(zoom: number, actualZoom: number): string {
  return `${Math.round((zoom / actualZoom) * 100)}%`;
}

/** The toggle's next action, anchored on actual size rather than on the
 *  ceiling: `1:1` while the image is below it, `Fit` at or past it. */
export function zoomToggleLabel(
  zoom: number,
  actualZoom: number,
): '1:1' | 'Fit' {
  return zoom >= actualZoom ? 'Fit' : '1:1';
}

/** The plugin rounds its ceiling and every zoom change to five decimals, so a
 *  zoom that _is_ actual size can sit a few millionths off it. This is a
 *  hundredth of a percent: well above that rounding, far below the readout's
 *  one-percent step. */
const ACTUAL_SIZE_EPSILON = 1e-4;

/** What a deliberate click on the slide does: take the image to actual size,
 *  from either side. Already there, it does nothing — the viewer is closed by
 *  the close button, Escape and the backdrop, never by a click on the image.
 *  The library has no rule for a click ON the image, so this is the viewer's
 *  own. */
export function clickAction(zoom: number, actualZoom: number): 'zoom' | 'none' {
  return Math.abs(zoom - actualZoom) < ACTUAL_SIZE_EPSILON ? 'none' : 'zoom';
}

/** How far the pointer may move between press and release and still count as a
 *  click: enough for hand jitter, far short of a pan. */
export const CLICK_SLOP_PX = 5;

/** A deliberate click: the pointer did not travel (that was a pan or a swipe) and this is not the second click of a double-click, which the Zoom plugin answers itself. `clickCount` is the DOM event's `detail`. */
export function isDeliberateClick(
  travelPx: number,
  clickCount: number,
): boolean {
  return travelPx <= CLICK_SLOP_PX && clickCount <= 1;
}
