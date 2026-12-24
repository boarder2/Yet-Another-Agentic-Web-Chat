/**
 * Plain scan of markdown inline-image syntax for callers that need the images a
 * message shows — thumbnails, zoom paging — without rendering it. Order and
 * duplicates are preserved so callers can address an image by position.
 */

export interface MarkdownImage {
  src: string;
  alt: string;
  title?: string;
}

// Inline images only: the `!` is what separates an image from a link, and a
// reference image (`![alt][ref]`) carries no destination to page by. The
// destination is either angle-bracketed (spaces allowed inside) or a run of
// non-space characters with balanced parentheses; the title is optional.
const IMAGE_RE =
  /!\[([^\]\n]*)\]\(\s*(?:<([^<>\n]*)>|([^\s()]+(?:\([^\s()]*\)[^\s()]*)*))(?:[ \t]+(?:"([^"\n]*)"|'([^'\n]*)'|\(([^()\n]*)\)))?\s*\)/g;

// A src a browser can display on its own. `//host/...` is protocol-relative and
// `/\host` normalizes to the same thing, so neither counts as root-relative.
const DISPLAYABLE_SRC = /^(?:https?:|data:image\/|\/(?![/\\]))/i;

export function extractMarkdownImages(content: string): MarkdownImage[] {
  const images: MarkdownImage[] = [];

  for (const match of content.matchAll(IMAGE_RE)) {
    const [, alt, angleSrc, bareSrc, doubleTitle, singleTitle, parenTitle] =
      match;

    const src = (angleSrc ?? bareSrc ?? '').trim();
    if (!DISPLAYABLE_SRC.test(src)) continue;

    const title = doubleTitle ?? singleTitle ?? parenTitle;
    images.push(title === undefined ? { src, alt } : { src, alt, title });
  }

  return images;
}
