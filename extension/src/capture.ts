import {
  parseCapturePayload,
  type CapturePayload,
} from '../../src/lib/browserExtension/protocol.ts';

// Injected into the bound tab with scripting.executeScript, so it must be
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

/** Capture a tab by id; throws when Firefox refuses the page or access is missing. */
export async function captureTab(
  tabId: number,
  mode: 'page' | 'selection',
): Promise<CapturePayload> {
  const [injection] = await browser.scripting
    .executeScript({ target: { tabId }, func: capturePage, args: [mode] })
    .catch(() => []);
  const capture = parseCapturePayload(injection?.result);
  if (!capture) throw new Error('This page cannot be captured.');
  return capture;
}
