import { z } from 'zod';
import { ToolMessage } from '@langchain/core/messages';
import { Command, interrupt } from '@langchain/langgraph';
import { defineTool } from '@/lib/tools/defineTool';
import { persistFromToolContext } from '@/lib/utils/persistToolContext';
import {
  formatPageCapture,
  getPageCapture,
  pageCaptureDocument,
} from '@/lib/browserExtension/captures';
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
 * Read the user's bound browser tab. Pauses at a `page_read` approval that only
 * the browser extension's sidebar answers, with a capture or a refusal.
 */
export function createReadPageTool(tab: AgentBrowserTab) {
  return defineTool(
    async ({ reason }: z.infer<typeof ReadPageSchema>, runtime) => {
      const toolCallId = runtime.toolCallId;
      if (!runtime.context.interactiveSession) {
        return reply(
          'read_page is only available while the user is in the chat.',
          toolCallId,
        );
      }

      // Throws GraphInterrupt to pause; must propagate uncaught.
      const response = interrupt({
        kind: 'page_read',
        toolCallId,
        markupKey: reason,
        payload: { url: tab.url, title: tab.title, reason },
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
      if (!capture) {
        return reply(
          'The page could not be read (the capture was missing or expired).',
          toolCallId,
        );
      }

      const content = formatPageCapture(capture, 'agent');
      await persistFromToolContext({
        context: runtime.context,
        kind: 'page_capture',
        body: content,
        metadataExtras: { url: capture.url },
      });
      return new Command({
        update: {
          relevantDocuments: [pageCaptureDocument(capture)],
          messages: [new ToolMessage({ content, tool_call_id: toolCallId })],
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
