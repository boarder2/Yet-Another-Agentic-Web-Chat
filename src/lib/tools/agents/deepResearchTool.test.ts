import type { Command } from '@langchain/langgraph';
import { Document } from '@langchain/core/documents';
import { describe, expect, it, vi } from 'vitest';

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@langchain/langgraph', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@langchain/langgraph')>()),
  getCurrentTaskInput: () => ({ messages: [] }),
}));
vi.mock('@/lib/search/subagents/executor', () => ({
  SubagentExecutor: class {
    execute = execute;
  },
}));
vi.mock('@/lib/utils/persistToolContext', () => ({
  persistFromToolContext: vi.fn(),
}));

import { SourceRegistry } from '@/lib/search/sourceRegistry';
import { deepResearchTool } from './deepResearchTool';

const doc = (url: string, sourceId?: number) =>
  new Document({ pageContent: url, metadata: { url, title: url, sourceId } });

describe('deep_research', () => {
  it('hands back findings citing the parent run’s source numbers', async () => {
    const sourceRegistry = new SourceRegistry();
    sourceRegistry.register([doc('https://a.test')]);
    execute.mockResolvedValue({
      status: 'success',
      summary: 'Finding[2].',
      documents: [doc('https://unused.test', 1), doc('https://b.test', 2)],
    });

    const { update } = (await (
      deepResearchTool as unknown as {
        invoke(input: unknown, config: unknown): Promise<Command>;
      }
    ).invoke(
      {
        type: 'tool_call',
        name: 'deep_research',
        id: 'call-1',
        args: { task: 'look' },
      },
      {
        context: {
          llm: {},
          systemLlm: {},
          embeddings: {},
          emitter: {},
          tracker: { rootIdentity: () => ({}) },
          sourceRegistry,
        },
        toolCallId: 'call-1',
      },
    )) as Command & {
      update: {
        messages: Array<{ content: string }>;
        relevantDocuments: Document[];
      };
    };

    expect(update.messages[0].content).toBe(
      'Deep research completed. Findings:\n\nFinding[3].\n\nSources:\n[3] https://b.test — https://b.test',
    );
    expect(
      update.relevantDocuments.map(({ metadata }) => metadata.sourceId),
    ).toEqual([2, 3]);
  });
});
