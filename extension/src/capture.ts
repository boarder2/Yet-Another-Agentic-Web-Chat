import {
  parseCapturePayload,
  type CapturePayload,
} from '../../src/lib/browserExtension/protocol.ts';

/** Screenshots are at most this wide, in image pixels. */
export const SCREENSHOT_MAX_WIDTH = 1280;
/** A full-page screenshot stops this far down the page, in CSS pixels. */
export const FULL_PAGE_MAX_HEIGHT = 8000;

export type PageMetrics = {
  url: string;
  title: string;
  viewportWidth: number;
  scrollWidth: number;
  scrollHeight: number;
};

// Injected into the bound tab with scripting.executeScript, so they must be
// self-contained: no imports, no closure over module scope.
function capturePage(mode: 'page' | 'selection') {
  const base = {
    url: location.href,
    title: document.title,
    capturedAt: Date.now(),
  };
  if (mode === 'selection') {
    return { ...base, selection: window.getSelection()?.toString() ?? '' };
  }
  return { ...base, html: document.documentElement.outerHTML };
}

function measurePage(): PageMetrics {
  const root = document.documentElement;
  return {
    url: location.href,
    title: document.title,
    viewportWidth: root.clientWidth,
    scrollWidth: root.scrollWidth,
    scrollHeight: Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0),
  };
}

const CANNOT_CAPTURE = 'This page cannot be captured.';

async function inject<Args extends unknown[], Result>(
  tabId: number,
  func: (...args: Args) => Result,
  args: Args,
): Promise<Result | undefined> {
  const [injection] = await browser.scripting
    .executeScript({ target: { tabId }, func, args })
    .catch(() => []);
  return injection?.result;
}

/** Capture a tab by id; throws when Firefox refuses the page or access is missing. */
export async function captureTab(
  tabId: number,
  mode: 'page' | 'selection',
): Promise<CapturePayload> {
  const capture = parseCapturePayload(await inject(tabId, capturePage, [mode]));
  if (!capture) throw new Error(CANNOT_CAPTURE);
  return capture;
}

/** JPEG at CSS-pixel size or smaller; a full page is cut at the height cap. */
export function screenshotOptions(metrics: PageMetrics, fullPage: boolean) {
  const width = fullPage ? metrics.scrollWidth : metrics.viewportWidth;
  const scale = Math.min(1, SCREENSHOT_MAX_WIDTH / width);
  const options = { format: 'jpeg' as const, quality: 80, scale };
  if (!fullPage) return { options, cropped: false };
  const height = Math.min(metrics.scrollHeight, FULL_PAGE_MAX_HEIGHT);
  return {
    options: { ...options, rect: { x: 0, y: 0, width, height } },
    cropped: metrics.scrollHeight > height,
  };
}

/** Screenshot a tab's viewport or whole page; throws like `captureTab`. */
export async function screenshotTab(
  tabId: number,
  fullPage: boolean,
): Promise<CapturePayload> {
  const metrics = await inject(tabId, measurePage, []);
  if (!metrics) throw new Error(CANNOT_CAPTURE);
  const { options, cropped } = screenshotOptions(metrics, fullPage);
  const screenshot = await browser.tabs
    .captureTab(tabId, options)
    .catch(() => null);
  const capture = parseCapturePayload({
    url: metrics.url,
    title: metrics.title,
    capturedAt: Date.now(),
    screenshot,
    cropped,
  });
  if (!capture) throw new Error(CANNOT_CAPTURE);
  return capture;
}
