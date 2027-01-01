/**
 * Reads a video's top-level comments over YouTube's own web endpoints. The
 * responses are untyped JSON, so the parsers check every field and a shape they
 * do not recognize is an error, never an empty comment list.
 */
import { extractYoutubeVideoId, requireHttpUrl } from '@/lib/utils/url';

export const COMMENT_SORTS = ['top', 'most_liked', 'newest'] as const;
export type CommentSort = (typeof COMMENT_SORTS)[number];

export interface YoutubeComment {
  id: string;
  author: string;
  text: string;
  /** YouTube's rounded display string, such as "2.2K". */
  likes: string;
  replies: string;
  published: string;
  pinned: boolean;
  creator: boolean;
}

export interface WatchPage {
  title: string;
  clientVersion: string;
  token: string;
}

export interface CommentPage {
  comments: YoutubeComment[];
  nextToken?: string;
  /** Present on the first page only. */
  newestToken?: string;
  total?: string;
}

export interface YoutubeCommentsResult {
  videoId: string;
  title: string;
  comments: YoutubeComment[];
  scanned: number;
  total?: string;
  /** Why a later page failed, when the comments before it were kept. */
  partial?: string;
}

/** An expected outcome whose message already reads as the answer. */
export class YoutubeCommentsError extends Error {}

const ORIGIN = 'https://www.youtube.com';
const REQUEST_TIMEOUT_MS = 20_000;
const MOST_LIKED_SCAN = 200;
const HEADERS = {
  'user-agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
  // Skips the consent interstitial served in some regions.
  cookie: 'CONSENT=YES+; SOCS=CAI',
};

const unrecognized = (detail: string) =>
  new YoutubeCommentsError(
    `Could not read YouTube's response (${detail}). YouTube may have served a consent or bot-check page, or changed its format. This does not mean the video has no comments.`,
  );

/** Every value stored under `key`, at any depth, in document order. */
function* findAll(value: unknown, key: string): Generator<unknown> {
  if (value === null || typeof value !== 'object') return;
  for (const [k, child] of Object.entries(value)) {
    if (k === key) yield child;
    yield* findAll(child, key);
  }
}

const find = (value: unknown, key: string): unknown =>
  findAll(value, key).next().value;

function at(value: unknown, ...path: (string | number)[]): unknown {
  return path.reduce<unknown>(
    (v, key) => (v as Record<string, unknown> | null | undefined)?.[key],
    value,
  );
}

const str = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

function runsText(value: unknown): string {
  const runs = at(value, 'runs');
  return Array.isArray(runs)
    ? runs
        .map((run) => at(run, 'text') ?? '')
        .join('')
        .trim()
    : str(at(value, 'simpleText'));
}

/** Turn a display count such as "2.2K" or "1,234" into a number. */
export function parseLikeCount(likes: string): number {
  const match = likes.replace(/,/g, '').match(/^([\d.]+)\s*([KMB])?$/i);
  if (!match) return 0;
  const scale = { K: 1e3, M: 1e6, B: 1e9 }[match[2]?.toUpperCase() ?? ''] ?? 1;
  return Number(match[1]) * scale || 0;
}

/** Read a watch page: where its comments start, or why there are none. */
export function parseWatchPage(html: string): WatchPage {
  const json = html.match(
    /var ytInitialData\s*=\s*(\{[\s\S]*?\});<\/script>/,
  )?.[1];
  const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1];
  if (!json || !clientVersion) throw unrecognized('no video data on the page');

  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw unrecognized('unreadable video data');
  }

  const section = [...findAll(data, 'itemSectionRenderer')].find(
    (s) => at(s, 'sectionIdentifier') === 'comment-item-section',
  );
  const token = str(at(find(section, 'continuationCommand'), 'token'));
  if (token) {
    const title = at(find(data, 'videoPrimaryInfoRenderer'), 'title');
    return {
      title: runsText(title).replace(/\s+/g, ' '),
      clientVersion,
      token,
    };
  }
  if (
    /turned off/i.test(runsText(at(find(section, 'messageRenderer'), 'text')))
  ) {
    throw new YoutubeCommentsError('Comments are turned off for this video.');
  }
  if (/"playabilityStatus":\{"status":"ERROR"/.test(html)) {
    throw new YoutubeCommentsError(
      'This video is unavailable. It may have been removed, or the video ID is wrong.',
    );
  }
  if (/"playabilityStatus":\{"status":"LOGIN_REQUIRED"/.test(html)) {
    throw new YoutubeCommentsError(
      'YouTube does not show this video to signed-out visitors. It may be private or age-restricted, or YouTube may be asking for a bot check.',
    );
  }
  if (html.includes('"liveStreamability":')) {
    throw new YoutubeCommentsError(
      'This is a live stream, which has live chat instead of comments until it ends.',
    );
  }
  throw unrecognized('no comment section on the page');
}

/** Read one page of comments, in the order YouTube displays them. */
export function parseCommentPage(data: unknown): CommentPage {
  const endpoints = at(data, 'onResponseReceivedEndpoints');
  const items = (Array.isArray(endpoints) ? endpoints : []).flatMap(
    (endpoint): unknown[] => {
      const command =
        at(endpoint, 'reloadContinuationItemsCommand') ??
        at(endpoint, 'appendContinuationItemsAction');
      const list = at(command, 'continuationItems');
      return Array.isArray(list) ? list : [];
    },
  );

  const payloads = new Map(
    [...findAll(data, 'commentEntityPayload')].map((payload) => [
      at(payload, 'properties', 'commentId'),
      payload,
    ]),
  );
  const threads = items.flatMap(
    (item) => at(item, 'commentThreadRenderer') ?? [],
  );
  const comments = threads.flatMap((thread): YoutubeComment[] => {
    const view = at(thread, 'commentViewModel', 'commentViewModel');
    const id = str(at(view, 'commentId'));
    const payload = payloads.get(id);
    if (!id || !payload) return [];
    return [
      {
        id,
        author: str(at(payload, 'author', 'displayName')),
        text: str(at(payload, 'properties', 'content', 'content')),
        likes: str(at(payload, 'toolbar', 'likeCountNotliked')) || '0',
        replies: str(at(payload, 'toolbar', 'replyCount')) || '0',
        published: str(at(payload, 'properties', 'publishedTime')),
        pinned: !!at(view, 'pinnedText'),
        creator: at(payload, 'author', 'isCreator') === true,
      },
    ];
  });

  const header = items.find((item) => at(item, 'commentsHeaderRenderer'));
  const count = runsText(at(header, 'commentsHeaderRenderer', 'countText'));
  const total = count.match(/\d[\d.,]*[KMB]?/)?.[0];
  if (items.length === 0 || (threads.length > 0 && comments.length === 0)) {
    throw unrecognized('no readable comments in the response');
  }

  // Replies carry their own continuations, nested inside each thread; only an
  // item of the list itself continues the list.
  const next = items.findLast((item) => at(item, 'continuationItemRenderer'));
  const sortMenu = at(
    find(header, 'sortFilterSubMenuRenderer'),
    'subMenuItems',
  );
  return {
    comments,
    total,
    nextToken: str(at(find(next, 'continuationCommand'), 'token')) || undefined,
    newestToken:
      str(at(find(at(sortMenu, 1), 'continuationCommand'), 'token')) ||
      undefined,
  };
}

async function request(
  path: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const res = await fetch(ORIGIN + path, {
    ...init,
    // A redirect leads to a consent or bot-check page on another host.
    redirect: 'manual',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (res.status >= 300 && res.status < 400) throw unrecognized('redirected');
  if (!res.ok) throw new Error(`YouTube responded with HTTP ${res.status}`);
  return res;
}

function videoIdOf(videoUrl: string): string {
  let id: string | null = null;
  try {
    const { href, hostname } = new URL(requireHttpUrl(videoUrl));
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(hostname)) {
      id = extractYoutubeVideoId(href);
    }
  } catch {
    // Reported below, like any other URL without a video ID.
  }
  if (id) return id;
  throw new YoutubeCommentsError(
    'Not a supported YouTube video URL. Use a youtube.com watch, shorts, or embed link, or a youtu.be link.',
  );
}

/**
 * Fetch up to `limit` comments. Throws when nothing could be read or `signal`
 * aborts; a failure after the first page returns what was read, as `partial`.
 */
export async function fetchYoutubeComments(
  videoUrl: string,
  sort: CommentSort,
  limit: number,
  signal?: AbortSignal,
): Promise<YoutubeCommentsResult> {
  const videoId = videoIdOf(videoUrl);
  const watch = await request(
    `/watch?v=${videoId}`,
    { headers: HEADERS },
    signal,
  );
  const { title, clientVersion, token } = parseWatchPage(await watch.text());

  const loadPage = async (continuation: string) => {
    const res = await request(
      '/youtubei/v1/next?prettyPrint=false',
      {
        method: 'POST',
        headers: { ...HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({
          context: {
            client: { clientName: 'WEB', clientVersion, hl: 'en', gl: 'US' },
          },
          continuation,
        }),
      },
      signal,
    );
    const body = await res.text();
    try {
      return parseCommentPage(JSON.parse(body));
    } catch (error) {
      if (error instanceof SyntaxError) throw unrecognized('not JSON');
      throw error;
    }
  };

  let page = await loadPage(token);
  const { total } = page;
  if (sort === 'newest' && total !== '0') {
    if (!page.newestToken) throw unrecognized('no newest-first order offered');
    page = await loadPage(page.newestToken);
  }
  if (page.comments.length === 0 && total !== '0') {
    throw unrecognized('no comments where some were expected');
  }

  const target =
    sort === 'most_liked' ? Math.max(MOST_LIKED_SCAN, limit) : limit;
  const found = new Map<string, YoutubeComment>();
  let partial: string | undefined;
  for (;;) {
    const before = found.size;
    for (const comment of page.comments) {
      if (!found.has(comment.id)) found.set(comment.id, comment);
    }
    // Past the end, YouTube keeps answering with empty pages and fresh tokens.
    if (found.size === before || found.size >= target || !page.nextToken) break;
    try {
      page = await loadPage(page.nextToken);
    } catch (error) {
      if (signal?.aborted) throw error;
      partial = error instanceof Error ? error.message : 'Unknown error';
      break;
    }
  }

  const comments = [...found.values()];
  if (sort === 'most_liked') {
    comments.sort((a, b) => parseLikeCount(b.likes) - parseLikeCount(a.likes));
  }
  return {
    videoId,
    title,
    comments: comments.slice(0, limit),
    scanned: comments.length,
    total,
    partial,
  };
}
