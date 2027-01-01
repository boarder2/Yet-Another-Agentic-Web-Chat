import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchYoutubeComments,
  parseCommentPage,
  parseLikeCount,
  parseWatchPage,
  type CommentSort,
} from './youtubeComments';

const VIDEO_ID = 'abcdefghijk';
const VIDEO_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;

const continuation = (token: string) => ({
  continuationItemRenderer: {
    continuationEndpoint: { continuationCommand: { token } },
  },
});

const section = (content: unknown) => ({
  itemSectionRenderer: {
    sectionIdentifier: 'comment-item-section',
    contents: [content],
  },
});

const LIVE = { status: 'OK', liveStreamability: {} };

const watchHtml = (
  contents: unknown[],
  playability: object = { status: 'OK' },
) =>
  `<script>{"INNERTUBE_CLIENT_VERSION":"2.test"}</script>
   <script>var ytInitialPlayerResponse = ${JSON.stringify({ playabilityStatus: playability })};</script>
   <script>var ytInitialData = ${JSON.stringify({ contents })};</script>`;

const WATCH = watchHtml([
  { itemSectionRenderer: { contents: [continuation('related-videos')] } },
  {
    videoPrimaryInfoRenderer: {
      title: { runs: [{ text: 'A test ' }, { text: 'video' }] },
    },
  },
  section(continuation('top-1')),
]);
const COMMENTS_OFF = watchHtml([
  section({
    messageRenderer: {
      text: {
        runs: [{ text: 'Comments are turned off. ' }, { text: 'Learn more' }],
      },
    },
  }),
]);

type Fixture = {
  id: string;
  likes?: string;
  replies?: string;
  pinned?: boolean;
  creator?: boolean;
};

/** One `next` response; payloads are listed in reverse of the displayed order. */
function commentPage(
  comments: Fixture[],
  { next, header }: { next?: string; header?: unknown } = {},
) {
  const threads = comments.map(({ id, pinned }) => ({
    commentThreadRenderer: {
      commentViewModel: {
        commentViewModel: {
          commentId: id,
          ...(pinned && { pinnedText: 'Pinned by the channel' }),
        },
      },
      replies: {
        commentRepliesRenderer: { contents: [continuation(`replies-${id}`)] },
      },
    },
  }));
  return {
    onResponseReceivedEndpoints: [
      ...(header
        ? [{ reloadContinuationItemsCommand: { continuationItems: [header] } }]
        : []),
      {
        appendContinuationItemsAction: {
          continuationItems: [
            ...threads,
            ...(next ? [continuation(next)] : []),
          ],
        },
      },
    ],
    frameworkUpdates: {
      mutations: comments
        .map(({ id, likes = '1', replies = '', creator = false }) => ({
          payload: {
            commentEntityPayload: {
              properties: {
                commentId: id,
                content: { content: `text ${id}` },
                publishedTime: '2 days ago',
              },
              author: { displayName: `@author-${id}`, isCreator: creator },
              toolbar: { likeCountNotliked: likes, replyCount: replies },
            },
          },
        }))
        .reverse(),
    },
  };
}

const headerOf = (total: string) => ({
  commentsHeaderRenderer: {
    countText: { runs: [{ text: total }, { text: ' Comments' }] },
    sortMenu: {
      sortFilterSubMenuRenderer: {
        subMenuItems: ['top-1', 'newest-1'].map((token) => ({
          serviceEndpoint: { continuationCommand: { token } },
        })),
      },
    },
  },
});

/** `count` comments with ids `<prefix>0`, `<prefix>1`, … */
const batch = (prefix: string, count: number, fields: Partial<Fixture> = {}) =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, ...fields }));

const ids = (comments: { id: string }[]) => comments.map(({ id }) => id);

const fetchMock = vi.fn<typeof fetch>();

/** Serve the watch page, then `pages` by the continuation token requested. */
function serve(pages: Record<string, unknown>, watch: string = WATCH) {
  fetchMock.mockImplementation(async (_url, init) => {
    if (init?.method !== 'POST') return new Response(watch);
    const page = pages[JSON.parse(String(init.body)).continuation];
    if (page instanceof Response) return page;
    return page ? Response.json(page) : new Response('', { status: 500 });
  });
}

const requestedTokens = () =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)).continuation);

const load = (sort: CommentSort = 'top', limit = 100, signal?: AbortSignal) =>
  fetchYoutubeComments(VIDEO_URL, sort, limit, signal);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('parseLikeCount', () => {
  it.each([
    ['', 0],
    [' ', 0],
    ['0', 0],
    ['17', 17],
    ['1,234', 1234],
    ['2.2K', 2200],
    ['1.1M', 1_100_000],
    ['1B', 1_000_000_000],
  ])('reads %j as %d', (text, expected) => {
    expect(parseLikeCount(text)).toBeCloseTo(expected);
  });
});

describe('parseWatchPage', () => {
  it('finds the title, client version, and the comment section token', () => {
    expect(parseWatchPage(WATCH)).toEqual({
      title: 'A test video',
      clientVersion: '2.test',
      token: 'top-1',
    });
  });

  it.each([{ status: 'UNPLAYABLE' }, { status: 'LOGIN_REQUIRED' }, LIVE])(
    'reads comments whenever the page offers them: %j',
    (playability) => {
      const html = watchHtml([section(continuation('top-1'))], playability);
      expect(parseWatchPage(html).token).toBe('top-1');
    },
  );

  it.each([
    ['comments off', COMMENTS_OFF, /turned off/],
    ['invalid video', watchHtml([], { status: 'ERROR' }), /unavailable/],
    [
      'sign-in required',
      watchHtml([], { status: 'LOGIN_REQUIRED' }),
      /signed-out.*private or age-restricted.*bot check/,
    ],
    ['live stream', watchHtml([], LIVE), /live stream.*live chat/],
    ['consent page', '<html>Before you continue</html>', /does not mean/],
    ['changed markup', watchHtml([]), /does not mean/],
  ])('explains a page without comments: %s', (_, html, message) => {
    expect(() => parseWatchPage(html)).toThrow(message);
  });
});

describe('parseCommentPage', () => {
  it('reads comments in displayed order with their flags and blank counts', () => {
    const { comments, total } = parseCommentPage(
      commentPage(
        [
          { id: 'a', likes: ' ', pinned: true },
          { id: 'b', likes: '2.2K', replies: '12', creator: true },
        ],
        { header: headerOf('1,240') },
      ),
    );
    expect(total).toBe('1,240');
    expect(comments).toEqual([
      {
        id: 'a',
        author: '@author-a',
        text: 'text a',
        likes: '0',
        replies: '0',
        published: '2 days ago',
        pinned: true,
        creator: false,
      },
      expect.objectContaining({
        id: 'b',
        likes: '2.2K',
        replies: '12',
        pinned: false,
        creator: true,
      }),
    ]);
  });

  it('takes only the list continuation, never a reply thread one', () => {
    expect(
      parseCommentPage(commentPage(batch('a', 2), { next: 'top-2' })).nextToken,
    ).toBe('top-2');
    expect(
      parseCommentPage(commentPage(batch('a', 2))).nextToken,
    ).toBeUndefined();
  });

  it.each([
    ['empty response', {}],
    [
      'threads without payloads',
      { ...commentPage(batch('a', 2)), frameworkUpdates: {} },
    ],
  ])('rejects an unrecognized shape: %s', (_, data) => {
    expect(() => parseCommentPage(data)).toThrow(/does not mean/);
  });
});

describe('fetchYoutubeComments', () => {
  it('pages until the limit, dropping repeated comments', async () => {
    serve({
      'top-1': commentPage(batch('a', 3), {
        next: 'top-2',
        header: headerOf('90'),
      }),
      'top-2': commentPage([{ id: 'a2' }, ...batch('b', 3)], { next: 'top-3' }),
    });
    const result = await load('top', 5);
    expect(ids(result.comments)).toEqual(['a0', 'a1', 'a2', 'b0', 'b1']);
    expect(result).toMatchObject({
      videoId: VIDEO_ID,
      title: 'A test video',
      scanned: 6,
      total: '90',
      partial: undefined,
    });
    expect(requestedTokens()).toEqual(['top-1', 'top-2']);
  });

  it.each([
    ['an empty page with a fresh token', commentPage([], { next: 'top-3' })],
    ['a repeated page', commentPage(batch('a', 2), { next: 'top-2' })],
  ])('stops at %s', async (_, lastPage) => {
    serve({
      'top-1': commentPage(batch('a', 2), { next: 'top-2' }),
      'top-2': lastPage,
    });
    const result = await load();
    expect(ids(result.comments)).toEqual(['a0', 'a1']);
    expect(result.partial).toBeUndefined();
    expect(requestedTokens()).toEqual(['top-1', 'top-2']);
  });

  it('ranks 200 scanned comments by likes, keeping ties in order', async () => {
    serve({
      'top-1': commentPage(batch('a', 100, { likes: '900' }), {
        next: 'top-2',
      }),
      'top-2': commentPage(
        [
          ...batch('b', 98, { likes: '5' }),
          { id: 'big', likes: '1.1M' },
          { id: 'mid', likes: '2.2K' },
        ],
        { next: 'top-3' },
      ),
    });
    const result = await load('most_liked', 4);
    expect(ids(result.comments)).toEqual(['big', 'mid', 'a0', 'a1']);
    expect(result.scanned).toBe(200);
    expect(requestedTokens()).toEqual(['top-1', 'top-2']);
  });

  it('scans up to the limit when most_liked asks for more than 200', async () => {
    serve({
      'top-1': commentPage(batch('a', 200), { next: 'top-2' }),
      'top-2': commentPage(batch('b', 100), { next: 'top-3' }),
    });
    expect((await load('most_liked', 300)).comments).toHaveLength(300);
  });

  it('reads newest comments from the newest-first list', async () => {
    serve({
      'top-1': commentPage(batch('top', 2), { header: headerOf('2') }),
      'newest-1': commentPage(batch('new', 2)),
    });
    expect(ids((await load('newest')).comments)).toEqual(['new0', 'new1']);
    expect(requestedTokens()).toEqual(['top-1', 'newest-1']);
  });

  it.each(['top', 'most_liked', 'newest'] as const)(
    'returns an empty list for a video with zero comments (%s)',
    async (sort) => {
      serve({ 'top-1': commentPage([], { header: headerOf('0') }) });
      expect(await load(sort)).toMatchObject({ comments: [], total: '0' });
    },
  );

  it('does not report an unexpectedly empty first page as no comments', async () => {
    serve({ 'top-1': commentPage([], { header: headerOf('90') }) });
    await expect(load()).rejects.toThrow(/does not mean/);
  });

  it('requests only www.youtube.com, without following redirects', async () => {
    serve({
      'top-1': commentPage(batch('a', 1), { next: 'top-2' }),
      'top-2': commentPage(batch('b', 1)),
    });
    await fetchYoutubeComments(
      `https://youtu.be/${VIDEO_ID}?si=tracking`,
      'top',
      100,
    );
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      VIDEO_URL,
      'https://www.youtube.com/youtubei/v1/next?prettyPrint=false',
      'https://www.youtube.com/youtubei/v1/next?prettyPrint=false',
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.redirect).toBe('manual');
    }
  });

  it.each([
    `https://youtube.com.evil.test/watch?v=${VIDEO_ID}`,
    `https://evil.test/?u=youtube.com/watch?v=${VIDEO_ID}`,
    `https://notyoutube.com/watch?v=${VIDEO_ID}`,
    `https://www.youtube.com@evil.test/watch?v=${VIDEO_ID}`,
    `file://www.youtube.com/watch?v=${VIDEO_ID}`,
    'https://www.youtube.com/@somechannel',
    'not a url',
  ])('refuses %s without any request', async (url) => {
    await expect(fetchYoutubeComments(url, 'top', 20)).rejects.toThrow(
      /Not a supported YouTube video URL/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats a redirect as an unrecognized page', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'https://consent.youtube.com/' },
      }),
    );
    await expect(load()).rejects.toThrow(/redirected.*does not mean/);
  });

  it.each([
    ['HTTP error', new Response('', { status: 503 }), /503/],
    ['non-JSON body', new Response('<html>'), /does not mean/],
  ])('fails when the first page fails: %s', async (_, response, message) => {
    serve({ 'top-1': response });
    await expect(load()).rejects.toThrow(message);
  });

  it('keeps earlier comments when page three fails', async () => {
    serve({
      'top-1': commentPage(batch('a', 2), { next: 'top-2' }),
      'top-2': commentPage(batch('b', 2), { next: 'top-3' }),
      'top-3': new Response('', { status: 503 }),
    });
    const result = await load();
    expect(ids(result.comments)).toEqual(['a0', 'a1', 'b0', 'b1']);
    expect(result.partial).toContain('503');
  });

  it('rejects, rather than returning a partial result, when aborted on a later page', async () => {
    const controller = new AbortController();
    serve({ 'top-1': commentPage(batch('a', 2), { next: 'top-2' }) });
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => {
      if (String(init?.body).includes('top-2')) {
        controller.abort();
        init?.signal?.throwIfAborted();
      }
      return respond(url, init);
    });
    await expect(load('top', 100, controller.signal)).rejects.toThrow(
      expect.objectContaining({ name: 'AbortError' }),
    );
  });

  it('gives each request its own timeout, and a late one is partial', async () => {
    const timers: AbortController[] = [];
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      timers.push(new AbortController());
      return timers.at(-1)!.signal;
    });
    serve({ 'top-1': commentPage(batch('a', 2), { next: 'top-2' }) });
    const respond = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => {
      if (String(init?.body).includes('top-2')) {
        timers.at(-1)!.abort(new DOMException('timed out', 'TimeoutError'));
        init?.signal?.throwIfAborted();
      }
      return respond(url, init);
    });
    const result = await load('top', 100, new AbortController().signal);
    expect(ids(result.comments)).toEqual(['a0', 'a1']);
    expect(result.partial).toContain('timed out');
    expect(timeout).toHaveBeenCalledTimes(3);
    for (const [ms] of timeout.mock.calls) expect(ms).toBeGreaterThan(0);
  });
});
