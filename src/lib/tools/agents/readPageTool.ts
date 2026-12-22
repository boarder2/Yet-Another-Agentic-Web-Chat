import { z } from 'zod';
import { HumanMessage, ToolMessage } from '@langchain/core/messages';
import { Command, interrupt } from '@langchain/langgraph';
import { defineTool } from '@/lib/tools/defineTool';
import { persistFromToolContext } from '@/lib/utils/persistToolContext';
import {
  formatPageCapture,
  getPageCapture,
  pageCaptureDocument,
  type PageCapture,
} from '@/lib/browserExtension/captures';
import type { PageReadMode } from '@/lib/browserExtension/protocol';
import type { AgentBrowserTab } from '@/lib/search/agentRunConfig';

const ReadPageSchema = z.object({
  reason: z
    .string()
    .max(200)
    .describe('Why you need the page; shown to the user when they approve.'),
});

/** How the browser sidebar answers a `page_read` approval. */
type PageReadResponse =
  { pageCaptureId: string } | { denied: string } | { __cancelled: true };

const reply = (content: string, toolCallId: string) =>
  new Command({
    update: {
      messages: [new ToolMessage({ content, tool_call_id: toolCallId })],
    },
  });

/**
 * Pause at a `page_read` approval that only the browser extension's sidebar
 * answers, with a capture of the bound tab or a refusal. Returns the capture,
 * or the reply the tool should give instead.
 */
function requestPage(
  runtime: { toolCallId: string; context: { interactiveSession?: boolean } },
  tab: AgentBrowserTab,
  reason: string,
  mode: PageReadMode,
): PageCapture | Command {
  const { toolCallId } = runtime;
  if (!runtime.context.interactiveSession) {
    return reply(
      'Browser page tools are only available while the user is in the chat.',
      toolCallId,
    );
  }

  // Throws GraphInterrupt to pause; must propagate uncaught.
  const response = interrupt({
    kind: 'page_read',
    toolCallId,
    markupKey: reason,
    payload: { url: tab.url, title: tab.title, reason, mode },
    snapshot: null,
  }) as PageReadResponse | null;

  if (response && '__cancelled' in response) {
    return reply('Cancelled by user.', toolCallId);
  }
  if (response && 'denied' in response) {
    return reply(
      `The user's browser declined to share the page: ${response.denied}`,
      toolCallId,
    );
  }
  const capture =
    response && 'pageCaptureId' in response
      ? getPageCapture(response.pageCaptureId)
      : undefined;
  // A capture of the wrong kind is as unusable as a missing one.
  if (!capture || !capture.screenshot !== (mode === 'text')) {
    return reply(
      'The page could not be read (the capture was missing or expired).',
      toolCallId,
    );
  }
  return capture;
}

/** Read the user's bound browser tab as text. */
export function createReadPageTool(tab: AgentBrowserTab) {
  return defineTool(
    async ({ reason }: z.infer<typeof ReadPageSchema>, runtime) => {
      const capture = requestPage(runtime, tab, reason, 'text');
      if (capture instanceof Command) return capture;

      await persistFromToolContext({
        context: runtime.context,
        kind: 'page_capture',
        body: formatPageCapture(capture, 'agent'),
        metadataExtras: { url: capture.url },
      });
      const [document] = runtime.context.sourceRegistry.register([
        pageCaptureDocument(capture),
      ]);
      return new Command({
        update: {
          relevantDocuments: [document],
          messages: [
            new ToolMessage({
              content: formatPageCapture(
                capture,
                'agent',
                document.metadata.sourceId,
              ),
              tool_call_id: runtime.toolCallId,
            }),
          ],
        },
      });
    },
    {
      name: 'read_page',
      description:
        "Read the page open in the user's browser tab (the live, rendered page, including logged-in content). The user approves each read.",
      schema: ReadPageSchema,
    },
  );
}

const ScreenshotPageSchema = ReadPageSchema.extend({
  fullPage: z
    .boolean()
    .optional()
    .describe(
      'Capture the whole scrollable page instead of the visible part. Long pages are cut short.',
    ),
});

/**
 * Screenshot the user's bound browser tab for a vision-capable chat model.
 * The image is seen during this turn only; nothing is persisted.
 */
export function createScreenshotPageTool(tab: AgentBrowserTab) {
  return defineTool(
    async (
      { reason, fullPage }: z.infer<typeof ScreenshotPageSchema>,
      runtime,
    ) => {
      const capture = requestPage(
        runtime,
        tab,
        reason,
        fullPage ? 'fullPage' : 'viewport',
      );
      if (capture instanceof Command) return capture;

      const label = `Screenshot of ${capture.title} (${capture.url})`;
      const cut = capture.truncated
        ? ', cut off before the end of the page'
        : '';
      // Images are only accepted in user-role messages by some providers.
      return new Command({
        update: {
          messages: [
            new ToolMessage({
              content: `${label}${cut}. The image follows in the next message.`,
              tool_call_id: runtime.toolCallId,
            }),
            new HumanMessage({
              content: [
                { type: 'image_url', image_url: { url: capture.screenshot! } },
                { type: 'text', text: `[${label}]` },
              ],
            }),
          ],
        },
      });
    },
    {
      name: 'screenshot_page',
      description:
        "Take a screenshot of the page open in the user's browser tab to see its layout, images, or visual state. The user approves each screenshot.",
      schema: ScreenshotPageSchema,
    },
  );
}
