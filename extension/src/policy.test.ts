import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DENYLIST,
  captureMatches,
  decideExplicitCapture,
  decidePageRead,
  isReadable,
  normalizeBaseUrl,
  parseDenylist,
} from './policy.ts';

const settings = { askBeforeRead: true, denylist: DEFAULT_DENYLIST };
const PAGE = 'https://news.example.com/story';

describe('decidePageRead', () => {
  const decide = (
    url: string,
    opts: Partial<{
      private: boolean;
      askBeforeRead: boolean;
      grants: readonly string[];
    }> = {},
  ) =>
    decidePageRead(url, {
      private: opts.private ?? false,
      settings: { ...settings, askBeforeRead: opts.askBeforeRead ?? true },
      siteGrants: [...(opts.grants ?? [])],
    }).action;

  it.each([
    // [case, url, options, normal window, private window]
    ['unknown site, default settings', PAGE, {}, 'ask', 'ask'],
    [
      'unknown site, asking turned off',
      PAGE,
      { askBeforeRead: false },
      'allow',
      'ask',
    ],
    [
      'granted site',
      PAGE,
      { grants: ['https://news.example.com'] },
      'allow',
      'ask',
    ],
    ['denylisted host', 'https://mail.google.com/mail/u/0', {}, 'deny', 'deny'],
    [
      'denylisted subdomain',
      'https://secure.chase.com/x',
      { askBeforeRead: false },
      'deny',
      'deny',
    ],
    [
      'restricted scheme',
      'about:config',
      { askBeforeRead: false },
      'deny',
      'deny',
    ],
    ['view-source', 'view-source:https://a.test/', {}, 'deny', 'deny'],
    [
      'Firefox-protected host',
      'https://addons.mozilla.org/en-US/',
      { askBeforeRead: false },
      'deny',
      'deny',
    ],
    ['PDF viewer', 'https://a.test/paper.PDF', {}, 'deny', 'deny'],
  ] as const)('%s', (_case, url, opts, normal, priv) => {
    expect(decide(url, opts)).toBe(normal);
    expect(decide(url, { ...opts, private: true })).toBe(priv);
  });

  it('a grant for one origin does not cover another', () => {
    expect(
      decide('http://news.example.com/', {
        grants: ['https://news.example.com'],
      }),
    ).toBe('ask');
  });
});

describe('captureMatches', () => {
  it.each([
    ['same page', PAGE, true],
    ['same site, another path', 'https://news.example.com/other', true],
    ['another site', 'https://other.example.com/', false],
    ['a denylisted site', 'https://mail.google.com/mail/u/0/', false],
    ['a restricted page', 'about:addons', false],
  ])('%s', (_, captured, expected) => {
    expect(captureMatches(PAGE, captured, settings)).toBe(expected);
  });
});

describe('explicit captures', () => {
  it('ignore the denylist and fail only on restricted pages', () => {
    expect(decideExplicitCapture('https://mail.google.com/').action).toBe(
      'allow',
    );
    expect(decideExplicitCapture('about:addons').action).toBe('deny');
  });
});

describe('isReadable', () => {
  it('hides denylisted and restricted tabs from the agent', () => {
    expect(isReadable(PAGE, settings)).toBe(true);
    expect(isReadable('https://www.paypal.com/myaccount', settings)).toBe(
      false,
    );
    expect(isReadable('about:newtab', settings)).toBe(false);
  });
});

describe('options parsing', () => {
  it('parses a denylist of hosts, URLs, and blanks', () => {
    expect(
      parseDenylist(
        ' Bank.example \nhttps://mail.example.com/inbox\n\nbank.example',
      ),
    ).toEqual(['bank.example', 'mail.example.com']);
  });

  it('normalizes a base URL', () => {
    expect(normalizeBaseUrl(' http://192.168.1.5:3000/ ')).toBe(
      'http://192.168.1.5:3000',
    );
    expect(normalizeBaseUrl('https://yaawc.lan/app//?x=1#y')).toBe(
      'https://yaawc.lan/app',
    );
    expect(normalizeBaseUrl('ftp://a.test')).toBe(null);
    expect(normalizeBaseUrl('yaawc.lan')).toBe(null);
  });
});
