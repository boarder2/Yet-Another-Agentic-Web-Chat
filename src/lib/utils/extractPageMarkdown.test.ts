import { describe, expect, it } from 'vitest';
import { extractPageMarkdown } from './extractPageMarkdown';

const URL_ = 'https://example.com/blog/post';

const paragraph = (n: number) =>
  `<p>Paragraph ${n} explains the topic in enough detail that Readability treats this block as real article content worth keeping.</p>`;

const articlePage = `<!doctype html><html><head><title>Site | A Long Article</title>
<script>window.tracking = true;</script><style>p { color: red }</style></head>
<body>
<header><a href="/">Home</a></header>
<nav><a href="/about">About</a></nav>
<article><h1>A Long Article</h1>
${Array.from({ length: 25 }, (_, i) => paragraph(i)).join('\n')}
<p>See <a href="../related">the related post</a> and <img src="img/figure.png" alt="figure"></p>
</article>
<footer>Copyright footer text</footer>
</body></html>`;

const spaShell = `<!doctype html><html><head><title>Dashboard</title></head>
<body><div id="root" class="app" data-reactroot>
<a href="/inbox">Inbox</a> <a href="settings">Settings</a>
<button aria-hidden="true">hidden control</button>
</div></body></html>`;

describe('extractPageMarkdown', () => {
  it('extracts the article body as markdown and drops page chrome', () => {
    const result = extractPageMarkdown(articlePage, URL_)!;
    expect(result.title).toContain('A Long Article');
    expect(result.markdown).toContain('Paragraph 24 explains');
    expect(result.markdown).not.toContain('window.tracking');
    expect(result.markdown).not.toContain('color: red');
    expect(result.markdown).not.toContain('Copyright footer');
    expect(result.markdown).not.toContain('[About]');
  });

  it('absolutizes relative links and images against the page URL', () => {
    const { markdown } = extractPageMarkdown(articlePage, URL_)!;
    expect(markdown).toContain('(https://example.com/related)');
    expect(markdown).toContain('(https://example.com/blog/img/figure.png)');
  });

  it('falls back to the sanitized body when the article is thin', () => {
    const result = extractPageMarkdown(spaShell, URL_)!;
    expect(result.title).toBe('Dashboard');
    expect(result.markdown).toContain('[Inbox](https://example.com/inbox)');
    expect(result.markdown).toContain(
      '[Settings](https://example.com/blog/settings)',
    );
    expect(result.markdown).not.toContain('hidden control');
  });

  it('rejects thin pages under aggressive validation', () => {
    expect(extractPageMarkdown(spaShell, URL_, { aggressive: true })).toBe(
      null,
    );
    expect(
      extractPageMarkdown(articlePage, URL_, { aggressive: true }),
    ).not.toBe(null);
  });
});
