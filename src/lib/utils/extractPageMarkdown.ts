import { Readability } from '@mozilla/readability';
import { JSDOM } from 'jsdom';
import TurndownService from 'turndown';

function htmlToMarkdown(html: string): string {
  const turndown = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
  });

  // Remove inline SVGs (noisy markup, not useful content)
  turndown.addRule('removeSvg', {
    filter: (node) => node.nodeName.toLowerCase() === 'svg',
    replacement: () => '',
  });

  // Convert video/audio/iframe to links so the URLs are preserved as context
  turndown.addRule('mediaToLink', {
    filter: ['video', 'audio', 'iframe'],
    replacement: (_content, node) => {
      const el = node as HTMLElement;
      const src =
        el.getAttribute('src') ||
        el.querySelector('source')?.getAttribute('src') ||
        '';
      if (!src || src.startsWith('data:')) return '';
      const tag = el.nodeName.toLowerCase();
      const title =
        el.getAttribute('title') || el.getAttribute('alt') || `${tag} content`;
      return `[${title}](${src})`;
    },
  });

  // Flatten block-level elements (headings, divs, paragraphs) inside links
  // so we get clean `[Title](url)` instead of `[\n\n### Title\n\n](url)`
  turndown.addRule('flattenLinksWithBlocks', {
    filter: (node) => {
      if (node.nodeName.toLowerCase() !== 'a') return false;
      const href = node.getAttribute('href');
      if (!href) return false;
      // Only apply when the link contains block-level children
      return !!node.querySelector('h1, h2, h3, h4, h5, h6, p, div, section');
    },
    replacement: (_content, node) => {
      const el = node as HTMLElement;
      const href = el.getAttribute('href') || '';
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) return '';
      return `[${text}](${href})`;
    },
  });

  return turndown.turndown(html);
}

const REMOVE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'svg',
  'link[rel="stylesheet"]',
  'nav',
  'header',
  'footer',
  'iframe',
  'video',
  'audio',
  'picture',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[aria-hidden="true"]',
].join(',');

const NOISY_ATTRS =
  /^(js|data-|aria-|class|style|id|onclick|onload|srcset|loading|tabindex|role|ve-|jslog|jsname|jsdata|jsaction|jscontroller|jsrenderer|jsmodel|jsshadow)/i;

/** Below this many characters of article text, convert the whole body instead (homepages, SPAs). */
const MIN_ARTICLE_CHARS = 2000;

export type ExtractedPage = { title: string; markdown: string };

/**
 * Rendered or fetched HTML → clean markdown: strip non-content elements and
 * noisy attributes, absolutize links against `url`, run Readability, and fall
 * back to the sanitized body when the article is thin. Scripts never run.
 * With `aggressive`, returns null unless Readability found a real article.
 */
export function extractPageMarkdown(
  html: string,
  url: string,
  opts: { aggressive?: boolean } = {},
): ExtractedPage | null {
  const dom = new JSDOM(html, { url });
  const doc = dom.window.document;

  doc.querySelectorAll(REMOVE_SELECTORS).forEach((el) => el.remove());
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of [...el.attributes]) {
      if (NOISY_ATTRS.test(attr.name)) el.removeAttribute(attr.name);
    }
  });
  for (const [selector, attr] of [
    ['a[href]', 'href'],
    ['img[src], source[src]', 'src'],
  ] as const) {
    doc.querySelectorAll(selector).forEach((el) => {
      try {
        el.setAttribute(
          attr,
          new URL(el.getAttribute(attr)!, doc.baseURI).href,
        );
      } catch {}
    });
  }

  const title = doc.title;
  const bodyHtml = doc.body?.innerHTML ?? '';
  const article = new Readability(doc).parse();
  if (
    opts.aggressive &&
    (!article?.title ||
      !article.textContent ||
      article.textContent.length < 200 ||
      article.title.length < 5)
  ) {
    return null;
  }

  const articleChars = article?.textContent?.length ?? 0;
  return {
    title: article?.title || title,
    markdown: htmlToMarkdown(
      articleChars < MIN_ARTICLE_CHARS ? bodyHtml : article?.content || '',
    ),
  };
}
