import crypto from 'crypto';
import { Document } from '@langchain/core/documents';
import { extractPageMarkdown } from '@/lib/utils/extractPageMarkdown';
import type { CapturePayload } from './protocol';

export const CAPTURE_MAX_BYTES = 10 * 1024 * 1024;
export const CAPTURE_TTL_MS = 10 * 60 * 1000;
/** Matches `getWebContent`'s default truncation. */
const CAPTURE_MAX_CHARS = 30_000;

export type PageCapture = {
  id: string;
  url: string;
  title: string;
  markdown: string;
  /** A screenshot's data URL; such a capture has no markdown. */
  screenshot?: string;
  /** Markdown cut at the cap, or a full-page screenshot cut short. */
  truncated: boolean;
  expiresAt: number;
};

// Process-local like the run hub: a capture only bridges an upload to the
// turn or resume that consumes it, which persists the content itself.
const captures = new Map<string, PageCapture>();

function sweep(now: number) {
  for (const [id, c] of captures) if (c.expiresAt <= now) captures.delete(id);
}

export function isCapturableUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** Extract and store a capture; the caller validates the URL first. */
export function createPageCapture(
  payload: CapturePayload,
  now = Date.now(),
): PageCapture {
  sweep(now);
  const extracted =
    payload.html !== undefined
      ? extractPageMarkdown(payload.html, payload.url)
      : null;
  const markdown = extracted?.markdown ?? payload.selection ?? '';
  const capture: PageCapture = {
    id: crypto.randomUUID(),
    url: payload.url,
    title: payload.title || extracted?.title || payload.url,
    markdown: markdown.slice(0, CAPTURE_MAX_CHARS),
    truncated: payload.cropped ?? markdown.length > CAPTURE_MAX_CHARS,
    expiresAt: now + CAPTURE_TTL_MS,
    ...(payload.screenshot !== undefined && {
      screenshot: payload.screenshot,
    }),
  };
  captures.set(capture.id, capture);
  return capture;
}

export function getPageCapture(
  id: string,
  now = Date.now(),
): PageCapture | undefined {
  const capture = captures.get(id);
  if (!capture || capture.expiresAt <= now) {
    captures.delete(id);
    return undefined;
  }
  return capture;
}

/** The text a capture contributes to a turn and its persisted context row. */
export function formatPageCapture(
  capture: PageCapture,
  invoker: 'user' | 'agent',
  sourceId?: number,
): string {
  const who =
    invoker === 'user'
      ? 'attached by the user'
      : 'read from the user’s browser';
  const note = capture.truncated ? ' (truncated)' : '';
  const cite = sourceId === undefined ? '' : `, sourceId ${sourceId}`;
  return `[Page ${who}${cite}: ${capture.title} (${capture.url})${note}]\n${capture.markdown}`;
}

/** A citable source for a capture. */
export function pageCaptureDocument(capture: PageCapture): Document {
  return new Document({
    pageContent: capture.markdown,
    metadata: { title: capture.title, url: capture.url },
  });
}
