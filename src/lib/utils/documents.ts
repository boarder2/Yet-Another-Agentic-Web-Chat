import {
  loadCachedRecord,
  purgeWebCache,
  writeCachedRecord,
} from '@/lib/utils/webCache';
import { extractText } from '@/lib/workspaces/extractAdapter';
import {
  extractPageMarkdown,
  type ExtractedPage,
} from '@/lib/utils/extractPageMarkdown';
import { Document } from '@langchain/core/documents';
import { chromium, Page, Browser, BrowserContext } from 'playwright';
import {
  describeCaptionAvailability,
  isGeminiCaptionTrack,
  parseJson3Captions,
  readCaptionTrackList,
  selectCaptionTrack,
  type YouTubeCaptionTrack,
} from '@/lib/utils/youtubeCaptions';
import { requireHttpUrl } from '@/lib/utils/url';

export const retrievePdfDoc = async (url: string): Promise<Document | null> => {
  try {
    url = requireHttpUrl(url);
    // Read pdf into a Blob and pass to WebPDFLoader
    console.log('[retrievePdfDoc] Retrieving PDF content for URL:', url);
    const cached = await loadCachedRecord(url + '_pdf');
    if (cached) {
      console.log(
        '[retrievePdfDoc] Typed content found in cache for URL:',
        url,
      );
      return new Document({
        pageContent: cached.pageContent || '',
        metadata: {
          title: cached.title || '',
          url: cached.url,
          ...cached.metadata,
        },
      });
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const pdfBuffer = Buffer.from(await res.arrayBuffer());
    const pageContent = (await extractText(pdfBuffer, 'application/pdf')) ?? '';
    if (pageContent) {
      const doc = new Document({
        pageContent,
        metadata: { url, title: 'PDF Document' },
      });
      await writeCachedRecord(url + '_pdf', doc);
      return doc;
    }
  } catch (error) {
    console.error('[retrievePdfDoc] Error retrieving PDF content:', error);
  }
  return null;
};

/** Extract the 11-char video ID from a watch/youtu.be/shorts/embed URL. */
const extractYoutubeVideoId = (url: string): string | null => {
  const m = url.match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/,
  );
  return m ? m[1] : null;
};

type InnerTubeClient = {
  label: string;
  clientId: string;
  clientVersion: string;
  context: {
    client: Record<string, string | number>;
  };
};

const INNER_TUBE_CLIENTS: Record<
  'androidVr' | 'android' | 'ios',
  InnerTubeClient
> = {
  androidVr: {
    label: 'Android VR',
    clientId: '28',
    clientVersion: '1.60.19',
    context: {
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.60.19',
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        androidSdkVersion: 32,
        userAgent:
          'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12; en_US; Quest 3 Build/SQ3A.220705.003)',
        osName: 'Android',
        osVersion: '12',
        hl: 'en',
        gl: 'US',
      },
    },
  },
  android: {
    label: 'Android',
    clientId: '3',
    clientVersion: '21.26.364',
    context: {
      client: {
        clientName: 'ANDROID',
        clientVersion: '21.26.364',
        androidSdkVersion: 30,
        userAgent:
          'com.google.android.youtube/21.26.364 (Linux; U; Android 11) gzip',
        osName: 'Android',
        osVersion: '11',
        hl: 'en',
        gl: 'US',
      },
    },
  },
  ios: {
    label: 'iOS',
    clientId: '5',
    clientVersion: '21.26.4',
    context: {
      client: {
        clientName: 'IOS',
        clientVersion: '21.26.4',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        userAgent:
          'com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
        osName: 'iPhone',
        osVersion: '18.3.2.22D82',
        hl: 'en',
        gl: 'US',
      },
    },
  },
};

type YoutubePageData = {
  playerResponse: unknown;
  apiKey: string | null;
  visitorData: string | null;
};

/** Ordered transcript retrieval methods; `json3` is the Android VR path. */
type TranscriptSource = 'panel' | 'json3' | 'android' | 'ios';

const INNER_TUBE_SOURCE_CLIENTS: Record<
  Exclude<TranscriptSource, 'panel'>,
  InnerTubeClient
> = {
  json3: INNER_TUBE_CLIENTS.androidVr,
  android: INNER_TUBE_CLIENTS.android,
  ios: INNER_TUBE_CLIENTS.ios,
};

const readYoutubePageData = async (page: Page): Promise<YoutubePageData> =>
  page.evaluate(() => {
    type YoutubeGlobals = typeof globalThis & {
      ytInitialPlayerResponse?: unknown;
      ytcfg?: { get?: (key: string) => unknown };
    };

    const globals = globalThis as YoutubeGlobals;
    const playerResponse = globals.ytInitialPlayerResponse;
    let apiKey: unknown;
    let visitorData: unknown;
    let context: unknown;
    if (typeof globals.ytcfg?.get === 'function') {
      try {
        apiKey = globals.ytcfg.get('INNERTUBE_API_KEY');
      } catch {}
      try {
        visitorData = globals.ytcfg.get('VISITOR_DATA');
      } catch {}
      try {
        context = globals.ytcfg.get('INNERTUBE_CONTEXT');
      } catch {}
    }

    const playerRecord =
      playerResponse !== null &&
      typeof playerResponse === 'object' &&
      !Array.isArray(playerResponse)
        ? (playerResponse as Record<string, unknown>)
        : null;
    const contextRecord =
      context !== null && typeof context === 'object' && !Array.isArray(context)
        ? (context as Record<string, unknown>)
        : null;
    const contextClient =
      contextRecord?.client !== null &&
      typeof contextRecord?.client === 'object' &&
      !Array.isArray(contextRecord.client)
        ? (contextRecord.client as Record<string, unknown>)
        : null;
    const responseContext =
      playerRecord?.responseContext !== null &&
      typeof playerRecord?.responseContext === 'object' &&
      !Array.isArray(playerRecord.responseContext)
        ? (playerRecord.responseContext as Record<string, unknown>)
        : null;
    visitorData =
      visitorData ?? contextClient?.visitorData ?? responseContext?.visitorData;

    return {
      playerResponse: playerResponse ?? null,
      apiKey: typeof apiKey === 'string' && apiKey ? apiKey : null,
      visitorData:
        typeof visitorData === 'string' && visitorData ? visitorData : null,
    };
  });

const retrieveInnerTubePlayerResponse = async (
  page: Page,
  videoId: string,
  apiKey: string,
  visitorData: string | null,
  client: InnerTubeClient,
): Promise<unknown> =>
  page.evaluate(
    async ({ videoId, apiKey, visitorData, client }) => {
      const response = await fetch(
        `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-YouTube-Client-Name': client.clientId,
            'X-YouTube-Client-Version': client.clientVersion,
          },
          body: JSON.stringify({
            context: {
              ...client.context,
              client: {
                ...client.context.client,
                ...(visitorData ? { visitorData } : {}),
              },
            },
            videoId,
          }),
        },
      );
      if (!response.ok) {
        throw new Error(
          `${client.label} player request failed with HTTP ${response.status}`,
        );
      }
      return (await response.json()) as unknown;
    },
    {
      videoId,
      apiKey,
      visitorData,
      client,
    },
  );

const retrieveJson3Captions = async (
  page: Page,
  track: YouTubeCaptionTrack,
): Promise<string | null> => {
  const payload = await page.evaluate(async (baseUrl) => {
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw new Error('YouTube caption track URL was invalid');
    }
    url.searchParams.set('fmt', 'json3');

    const response = await fetch(url.toString());
    if (!response.ok) {
      throw new Error(
        `YouTube caption request failed with HTTP ${response.status}`,
      );
    }
    return await response.text();
  }, track.baseUrl);

  return parseJson3Captions(payload);
};

/**
 * Fetch captions through one of the browser's InnerTube clients. Each client
 * gets its own player response and signed JSON3 track before the next source
 * is attempted.
 */
const readInnerTubeCaptions = async (
  page: Page,
  videoId: string | null,
  pageData: YoutubePageData,
  client: InnerTubeClient,
): Promise<string | null> => {
  if (!videoId) throw new Error('the video ID could not be determined');
  if (!pageData.apiKey)
    throw new Error('the InnerTube API key was unavailable');

  const playerResponse = await retrieveInnerTubePlayerResponse(
    page,
    videoId,
    pageData.apiKey,
    pageData.visitorData,
    client,
  );
  const availability = describeCaptionAvailability(playerResponse);
  console.log(
    `[retrieveYoutubeTranscript] ${client.label} caption availability:`,
    JSON.stringify(availability),
  );

  if (
    availability.playabilityStatus &&
    availability.playabilityStatus !== 'OK'
  ) {
    throw new Error(
      `player response was gated (${availability.playabilityStatus}${availability.playabilityReason ? `: ${availability.playabilityReason}` : ''})`,
    );
  }

  const track = selectCaptionTrack(playerResponse);
  if (!track) {
    if (availability.advertisedTrackCount === 0) {
      throw new Error('no caption tracks were returned');
    }
    if (availability.usableTrackCount === 0) {
      throw new Error('no usable caption track was returned');
    }
    throw new Error('no original caption track was returned');
  }

  return retrieveJson3Captions(page, track);
};

/** Read the rendered transcript panel. Throws naming the stage that failed. */
const readPanelTranscript = async (page: Page): Promise<string> => {
  // Expand the description (the transcript button lives inside it), then open
  // the transcript panel. Both clicks are best-effort across layout variants.
  try {
    await page.click('#expand', { timeout: 3000 });
  } catch {}
  for (const sel of [
    'button[aria-label="Show transcript"]',
    'ytd-video-description-transcript-section-renderer button',
  ]) {
    try {
      await page.click(sel, { timeout: 3000 });
      break;
    } catch {}
  }

  const hasPanel = await page
    .waitForSelector('transcript-segment-view-model', { timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  if (!hasPanel) throw new Error('the transcript panel did not open');

  const segments = await page.$$eval('transcript-segment-view-model', (els) =>
    els
      .map((el) => ({
        ts:
          el
            .querySelector('.ytwTranscriptSegmentViewModelTimestamp')
            ?.textContent?.trim() || '',
        text:
          el
            .querySelector('[role="text"]')
            ?.textContent?.replace(/\s+/g, ' ')
            .trim() || '',
      }))
      .filter((s) => s.text),
  );
  if (segments.length === 0) {
    throw new Error('the transcript panel rendered no segments');
  }

  return segments
    .map((s) => (s.ts ? `[${s.ts}] ${s.text}` : s.text))
    .join('\n');
};

const sanitizeTranscriptFailure = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted URL]')
    .replace(
      /\b(api[_-]?key|visitor[_-]?data|signature|sig|sparams)\s*[:=]\s*["']?[^,\s"'<>]+/gi,
      '$1=[redacted]',
    );
};

const saveYoutubeTranscript = async (
  page: Page,
  url: string,
  pageContent: string,
): Promise<Document> => {
  const title = (await page.title()).replace(/ - YouTube$/, '').trim();
  // `source` holds the bare video ID — the ToolCall UI embeds it as a player.
  const source = extractYoutubeVideoId(url) ?? url;

  await writeCachedRecord(url + '_youtube', {
    pageContent,
    title,
    metadata: { source },
  });

  return new Document({
    pageContent,
    metadata: {
      title: title || 'YouTube Video Transcript',
      url,
      source,
    },
  });
};

/**
 * Retrieves a YouTube video's transcript by driving a real browser.
 *
 * YouTube's watch-page player response advertises the available caption tracks.
 * Sources can then produce the text through the rendered transcript panel or
 * signed JSON3 captions fetched through the browser's Android VR, Android, and
 * iOS InnerTube clients. Conventional tracks lead with the panel and Gemini
 * tracks lead with Android VR; Android and iOS are appended fallbacks. Returns
 * null only when no caption tracks are advertised. Advertised tracks that no
 * source can render throw a retrieval error naming each attempt, so callers can
 * distinguish absence from failure.
 */
export const retrieveYoutubeTranscript = async (
  url: string,
  signal?: AbortSignal,
): Promise<Document | null> => {
  url = requireHttpUrl(url);
  const cached = await loadCachedRecord(url + '_youtube');
  if (cached) {
    console.log('[retrieveYoutubeTranscript] Cache hit for URL:', url);
    return new Document({
      pageContent: cached.pageContent || '',
      metadata: {
        title: cached.title || '',
        url: cached.url,
        ...cached.metadata,
      },
    });
  }

  if (signal?.aborted) return null;
  console.log(
    '[retrieveYoutubeTranscript] Retrieving transcript for URL:',
    url,
  );

  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      handleSIGHUP: false,
      handleSIGINT: false,
      handleSIGTERM: false,
    });
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      locale: 'en-US',
    });
    // Pre-accept the consent interstitial so we land straight on the watch page.
    await context.addCookies([
      { name: 'CONSENT', value: 'YES+', domain: '.youtube.com', path: '/' },
    ]);
    // The transcript panel needs no video/media/fonts/images — skip them.
    await context.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'media' || type === 'font' || type === 'image') {
        return route.abort();
      }
      return route.continue();
    });

    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2500);
    if (signal?.aborted) return null;

    const pageData = await readYoutubePageData(page);
    if (
      !pageData.playerResponse ||
      typeof pageData.playerResponse !== 'object' ||
      Array.isArray(pageData.playerResponse)
    ) {
      throw new Error('YouTube player response was not available');
    }

    console.log(
      '[retrieveYoutubeTranscript] Watch page caption availability:',
      JSON.stringify({
        ...describeCaptionAvailability(pageData.playerResponse),
        apiKey: Boolean(pageData.apiKey),
        visitorData: Boolean(pageData.visitorData),
      }),
    );

    const trackList = readCaptionTrackList(pageData.playerResponse);
    const rawCaptionTracks = (
      pageData.playerResponse as {
        captions?: {
          playerCaptionsTracklistRenderer?: { captionTracks?: unknown };
        };
      }
    ).captions?.playerCaptionsTracklistRenderer?.captionTracks;
    const hasAdvertisedCaptionTracks =
      Array.isArray(rawCaptionTracks) && rawCaptionTracks.length > 0;

    if (!hasAdvertisedCaptionTracks) {
      console.log('[retrieveYoutubeTranscript] No transcript available:', url);
      return null;
    }
    if (!trackList || trackList.captionTracks.length === 0) {
      throw new Error(
        'YouTube advertised captions, but no usable caption track was available',
      );
    }

    const selectedTrack = selectCaptionTrack(trackList);
    if (!selectedTrack) {
      throw new Error(
        'YouTube advertised captions, but no original caption track was available',
      );
    }

    // Gemini tracks render in the panel but their watch-page caption URLs come
    // back empty, so JSON3 leads for them and the panel leads otherwise. Android
    // and iOS remain the final fallbacks for either track type.
    const sources: TranscriptSource[] = isGeminiCaptionTrack(selectedTrack)
      ? ['json3', 'panel', 'android', 'ios']
      : ['panel', 'json3', 'android', 'ios'];
    console.log(
      `[retrieveYoutubeTranscript] Selected track ${selectedTrack.languageCode ?? '?'}; source order: ${sources.join(' then ')}`,
    );

    const videoId = extractYoutubeVideoId(url);
    const failures: string[] = [];
    let pageContent: string | null = null;

    for (const source of sources) {
      if (signal?.aborted) return null;
      try {
        pageContent =
          source === 'panel'
            ? await readPanelTranscript(page)
            : await readInnerTubeCaptions(
                page,
                videoId,
                pageData,
                INNER_TUBE_SOURCE_CLIENTS[source],
              );
        if (signal?.aborted) return null;
        if (pageContent) break;
        failures.push(`${source} produced no caption text`);
      } catch (error) {
        if (signal?.aborted) return null;
        failures.push(`${source} failed: ${sanitizeTranscriptFailure(error)}`);
      }
      console.warn(
        `[retrieveYoutubeTranscript] ${failures[failures.length - 1]}`,
      );
    }

    if (signal?.aborted) return null;
    if (!pageContent) {
      throw new Error(
        `YouTube advertised captions, but no caption text could be retrieved (${failures.join('; ')})`,
      );
    }

    return await saveYoutubeTranscript(page, url, pageContent);
  } catch (error) {
    if (signal?.aborted) return null;
    console.error('[retrieveYoutubeTranscript] Error:', error);
    throw error instanceof Error
      ? error
      : new Error('YouTube transcript retrieval failed');
  } finally {
    try {
      if (browser) await browser.close();
    } catch (closeError) {
      console.error(
        '[retrieveYoutubeTranscript] Error closing browser:',
        closeError,
      );
    }
  }
};

export const retrieveTypedContentFunc = async (
  url: string,
): Promise<Document | null> => {
  if (url.includes('youtube.com/watch') || url.includes('youtu.be/')) {
    return await retrieveYoutubeTranscript(url);
  } else if (url.endsWith('.pdf')) {
    return await retrievePdfDoc(url);
  }
  return null;
};

async function cacheAndTruncate(
  url: string,
  { title, markdown }: ExtractedPage,
  truncateToLength: number,
): Promise<Document> {
  await writeCachedRecord(url, { pageContent: markdown, title });
  console.log(
    `Got content for URL: ${url}, Text Length: ${markdown.length}, Truncated: ${markdown.length > truncateToLength}`,
  );
  return new Document({
    pageContent: markdown.slice(0, truncateToLength),
    metadata: { title, url },
  });
}

/**
 * Fetches web content from a given URL using Playwright.
 * Extracts markdown via `extractPageMarkdown`.
 * Returns a Document with clean markdown (including inline links) as pageContent.
 *
 * @param url - The http(s) URL to fetch content from; any other scheme throws.
 * @param truncateToLength - Maximum length of the returned text content.
 * @param signal - Optional AbortSignal to cancel the operation.
 * @param performAggressiveValidation - If true, performs additional validation on the fetched content. Like ensuring the parsed article has a title and sufficient length.
 * @param retrieveTypedContent - If true, attempts to retrieve typed content (e.g., youtube transcripts) when applicable.
 * @returns A Promise that resolves to a Document object or null if parsing fails.
 */
export const getWebContent = async (
  url: string,
  truncateToLength: number = 30000,
  signal?: AbortSignal,
  performAggressiveValidation: boolean = false,
  retrieveTypedContent: boolean = false,
): Promise<Document | null> => {
  // Validated before the try: its catch falls back to a direct fetch.
  url = requireHttpUrl(url);
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let page: Page | null = null;

  try {
    if (signal?.aborted) {
      console.warn(`getWebContent aborted before start for URL: ${url}`);
      return null;
    }
    // Opportunistic purge then try cache
    await purgeWebCache();

    // Cache hit path (in-memory or disk)
    const cached = await loadCachedRecord(url);
    if (cached) {
      const docFromCache = new Document({
        pageContent: cached.pageContent || '',
        metadata: {
          title: cached.title || '',
          url: cached.url,
        },
      });
      return docFromCache;
    }

    console.log(`Fetching content from URL: ${url}`);

    // Attempt to retrieve typed content first if enabled
    if (retrieveTypedContent) {
      const typedDoc = await retrieveTypedContentFunc(url);
      if (typedDoc) {
        return typedDoc;
      }
    }

    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      // Disable Playwright's global signal handlers — in a long-running server,
      // they conflict with concurrent browser instances and the app's own process
      // management, causing child processes to not be reaped (zombie processes).
      // We manage browser lifecycle ourselves via the finally block below.
      // This is sus, but we're gonna give it a try.
      handleSIGHUP: false,
      handleSIGINT: false,
      handleSIGTERM: false,
    });

    context = await browser.newContext();
    page = await context.newPage();

    // Set a timeout for navigation and content loading
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 });

    try {
      // Wait an additional 3 seconds for no more network traffic
      await page.waitForLoadState('networkidle', { timeout: 3000 });
    } catch (_e) {
      // Ignore timeout errors from waitForLoadState. This is just a best-effort wait.
      // We'll still attempt to get the content even if network isn't fully idle.
      console.warn(`Timeout waiting for networkidle on URL: ${url}`);
    }

    // Best-effort: Playwright loader doesn't expose signal; emulate via early return hooks
    if (signal?.aborted) return null;

    const extracted = extractPageMarkdown(await page.content(), url, {
      aggressive: performAggressiveValidation,
    });
    if (!extracted) {
      throw new Error(
        'Readability parsing failed or returned insufficient content for Playwright-loaded page on url: ' +
          url,
      );
    }
    return await cacheAndTruncate(url, extracted, truncateToLength);
  } catch (error) {
    console.error(`Error fetching/parsing URL ${url}:`, error);

    // Fallback to a plain fetch for simpler content extraction
    try {
      console.log(`Fallback to direct fetch for URL: ${url}`);
      if (signal?.aborted) return null;
      const res = await fetch(url, {
        signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; YAAWC/1.0)' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rawHtml = await res.text();

      if (rawHtml) {
        const extracted = extractPageMarkdown(rawHtml, url, {
          aggressive: performAggressiveValidation,
        });
        if (!extracted) {
          console.log(
            `Direct-fetch fallback also failed Readability validation for URL: ${url}`,
          );
          return null;
        }
        return await cacheAndTruncate(url, extracted, truncateToLength);
      }
    } catch (fallbackError) {
      console.error(
        `Direct-fetch fallback also failed for URL ${url}:`,
        fallbackError,
      );
    }

    return null;
  } finally {
    // Ensure browser is closed to prevent resource leaks
    try {
      if (page) await page.close();
      if (context) await context.close();
      if (browser) await browser.close();
    } catch (closeError) {
      console.error('Error closing Playwright resources:', closeError);
    }
  }
};
