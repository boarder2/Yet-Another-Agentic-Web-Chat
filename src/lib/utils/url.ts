/**
 * The normalized href of an http(s) URL; throws for any other scheme or
 * unparseable input. Fetch the returned href, not the raw input.
 */
export function requireHttpUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported URL scheme "${url.protocol}"`);
  }
  return url.href;
}

/** Extract the 11-char video ID from a watch/youtu.be/shorts/embed URL. */
export const extractYoutubeVideoId = (url: string): string | null => {
  const m = url.match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/,
  );
  return m ? m[1] : null;
};
