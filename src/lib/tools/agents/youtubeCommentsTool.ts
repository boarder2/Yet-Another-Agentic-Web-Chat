import { z } from 'zod';
import { Command } from '@langchain/langgraph';
import { Document } from '@langchain/core/documents';
import { ToolMessage } from '@langchain/core/messages';
import { defineTool } from '@/lib/tools/defineTool';
import { PERSIST_CAP_BYTES } from '@/lib/utils/persistToolContext';
import { wrapUntrustedSourceData } from '@/lib/utils/untrustedData';
import {
  COMMENT_SORTS,
  fetchYoutubeComments,
  YoutubeCommentsError,
  type CommentSort,
  type YoutubeComment,
  type YoutubeCommentsResult,
} from '@/lib/utils/youtubeComments';

const MAX_COMMENT_CHARS = 1000;
// Leaves room for the summary, title, and wrapper around the comments.
const PERSISTED_COMMENTS_BYTES = PERSIST_CAP_BYTES - 4096;

const YoutubeCommentsToolSchema = z.object({
  videoUrl: z.string().describe('YouTube video URL'),
  sort: z
    .enum(COMMENT_SORTS)
    .default('top')
    .describe(
      "top = YouTube's own ranking, which is NOT like order; most_liked = highest like counts among the top-ranked comments; newest = most recent first",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(300)
    .default(100)
    .describe(
      'Comments to return. Use about 20 for a simple "top comments" question.',
    ),
});

const SORT_LABELS: Record<CommentSort, string> = {
  top: "top (YouTube's own ranking, not like order)",
  most_liked: 'most_liked (among the top-ranked comments scanned)',
  newest: 'newest',
};

// One line per comment: collapsed whitespace keeps a comment from posing as
// the next entry.
function formatComment(comment: YoutubeComment, index: number): string {
  let text = comment.text.replace(/\s+/g, ' ') || '[no text]';
  if (text.length > MAX_COMMENT_CHARS) {
    text = `${text.slice(0, MAX_COMMENT_CHARS).toWellFormed()}… [trimmed]`;
  }
  const details = [
    comment.author.replace(/\s+/g, ' ') || '[unknown author]',
    `${comment.likes} likes`,
    `${comment.replies} replies`,
    comment.published,
    comment.pinned && 'pinned',
    comment.creator && 'creator',
  ].filter(Boolean);
  return `${index + 1}. ${details.join(' | ')}: ${text}`;
}

function summarize(result: YoutubeCommentsResult, sort: CommentSort): string {
  const { comments, scanned, total, partial } = result;
  return [
    `Sort: ${SORT_LABELS[sort]}. Returned: ${comments.length}. Scanned: ${scanned}. YouTube's stated total: ${total ? `${total} (includes replies)` : 'unknown'}.`,
    'Like counts are rounded by YouTube. Reply text is not included.',
    partial && `PARTIAL RESULT: a later page failed to load (${partial}).`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The lines that fit the persisted row's cap, so its closing tag survives. */
function fitPersisted(lines: string[]): string[] {
  let bytes = 0;
  const cut = lines.findIndex(
    (line) => (bytes += Buffer.byteLength(line) + 1) > PERSISTED_COMMENTS_BYTES,
  );
  return cut === -1
    ? lines
    : [...lines.slice(0, cut), `[${lines.length - cut} more not kept]`];
}

/**
 * YoutubeCommentsTool - Retrieves a YouTube video's top-level comments.
 */
export const youtubeCommentsTool = defineTool(
  async (input: z.infer<typeof YoutubeCommentsToolSchema>, runtime) => {
    const { videoUrl, sort, limit } = input;
    const signal = AbortSignal.any(
      [runtime.context.retrievalSignal, runtime.signal].filter((s) => !!s),
    );
    const reply = (content: string, relevantDocuments: Document[] = []) =>
      new Command({
        update: {
          relevantDocuments,
          messages: [
            new ToolMessage({ content, tool_call_id: runtime.toolCallId }),
          ],
        },
      });

    try {
      signal.throwIfAborted();
      console.log(
        `[youtubeCommentsTool] Retrieving ${limit} ${sort} comments for video: "${videoUrl}"`,
      );
      const result = await fetchYoutubeComments(videoUrl, sort, limit, signal);
      signal.throwIfAborted();
      if (result.comments.length === 0) {
        return reply('This video has no comments yet.');
      }

      // Sources are keyed by URL, and each sort is a different set of comments.
      const url = `https://www.youtube.com/watch?v=${result.videoId}#comments${sort === 'top' ? '' : `-${sort}`}`;
      const summary = summarize(result, sort);
      const lines = result.comments.map(formatComment);
      const wrap = (kept: string[]) =>
        wrapUntrustedSourceData(
          [`Video title: ${result.title || 'unknown'}`, ...kept].join('\n'),
        );

      await runtime.persist({
        kind: 'youtube_comments',
        body: `[youtube_comments ${url}]\n${summary}\n${wrap(fitPersisted(lines))}`,
        metadataExtras: { source: url },
      });

      const documents = runtime.context.sourceRegistry.register([
        new Document({
          pageContent: lines.join('\n'),
          metadata: {
            title: `YouTube comments${sort === 'top' ? '' : ` (${sort.replace('_', ' ')})`}: ${result.title || result.videoId}`,
            url,
            // The bare ID: the tool card embeds the video from it.
            source: result.videoId,
            processingType: 'youtube-comments',
          },
        }),
      ]);
      const { sourceId } = documents[0].metadata;
      return reply(
        `sourceId: ${sourceId} (cite as [${sourceId}])\nurl: ${url}\n${summary}\n${wrap(lines)}`,
        documents,
      );
    } catch (error) {
      if (signal.aborted) {
        console.log('[youtubeCommentsTool] Operation cancelled');
        return reply('YouTube comment retrieval cancelled.');
      }
      console.error(
        '[youtubeCommentsTool] Error during comment retrieval:',
        error,
      );
      if (error instanceof YoutubeCommentsError) return reply(error.message);
      return reply(
        'Error occurred during YouTube comment retrieval: ' +
          (error instanceof Error ? error.message : 'Unknown error'),
      );
    }
  },
  {
    name: 'youtube_comments',
    description:
      "Fetch a YouTube video's top-level comments from its URL: what viewers say about it. For what is said in the video, use youtube_transcript.",
    schema: YoutubeCommentsToolSchema,
  },
);
