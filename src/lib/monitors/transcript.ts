import { getChatMessages } from '@/lib/db/queries';
import { renderToolEvidence } from '@/lib/utils/buildHistory';
import { removeThinkingBlocks } from '@/lib/utils/contentStripping';
import {
  listWidgets,
  stripWidgets,
  type ToolCallPayload,
} from '@/lib/widgets/envelope';

const toolCallLine = ({ id: _id, type, status, ...rest }: ToolCallPayload) =>
  `- ${type} (${status}) ${JSON.stringify(rest)}`;

// Neither gap is recorded in the check chat, so the reader has to be told.
const TOOL_CALLS_NOTE =
  'Deep research, chart, and to-do calls are not listed. A call marked success with no stored output may have failed or found nothing.';

/**
 * A finished check's transcript as an agent reads it: the final answer without
 * thinking, then its tool calls and their stored outputs. Null when the check
 * chat holds no answer (purged, or never created).
 */
export async function renderCheckTranscript(
  chatId: string,
): Promise<string | null> {
  const rows = await getChatMessages(chatId, { includeSystem: true });
  const content = rows.find((row) => row.role === 'assistant')?.content;
  if (content === undefined) return null;
  const answer = removeThinkingBlocks(stripWidgets(content))
    // A response cut off while reasoning leaves its think block open.
    .replace(/<think[^>]*>[\s\S]*$/, '');
  const evidence = rows.filter((row) => row.role === 'system');
  // Read from the raw content: a thinking block can enclose a tool call.
  const toolCalls = listWidgets<ToolCallPayload>(content, 'tool_call');
  return [
    `## Final answer\n${answer || '(empty)'}`,
    `## Tool calls\n${TOOL_CALLS_NOTE}\n${toolCalls.map(toolCallLine).join('\n') || '(none)'}`,
    `## Stored tool outputs\n${evidence.length ? renderToolEvidence(evidence) : '(none)'}`,
  ].join('\n\n');
}
