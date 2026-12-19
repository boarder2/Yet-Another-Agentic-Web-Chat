import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Command } from '@langchain/langgraph';

const { interrupt } = vi.hoisted(() => ({ interrupt: vi.fn() }));
vi.mock('@langchain/langgraph', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@langchain/langgraph')>()),
  interrupt,
}));

import { createReadPageTool } from './readPageTool';
import { createPageCapture } from '@/lib/browserExtension/captures';

const tab = { url: 'https://a.test/page', title: 'A page' };
const tool = createReadPageTool(tab);

type Update = {
  messages: Array<{ content: unknown }>;
  relevantDocuments?: Array<{ metadata: Record<string, unknown> }>;
};

async function invoke(interactiveSession = true): Promise<Update> {
  const result = (await (
    tool as unknown as {
      invoke(input: unknown, config: unknown): Promise<Command>;
    }
  ).invoke(
    {
      type: 'tool_call',
      name: 'read_page',
      id: 'call-1',
      args: { reason: 'Need it' },
    },
    { context: { interactiveSession }, toolCallId: 'call-1' },
  )) as Command;
  return result.update as Update;
}

const text = (u: Update) => String(u.messages[0].content);

beforeEach(() => interrupt.mockReset());

describe('read_page', () => {
  it('pauses at a page_read approval naming the bound tab', async () => {
    interrupt.mockReturnValue({ denied: 'no' });
    await invoke();
    expect(interrupt).toHaveBeenCalledWith({
      kind: 'page_read',
      toolCallId: 'call-1',
      markupKey: 'Need it',
      payload: { url: tab.url, title: tab.title, reason: 'Need it' },
      snapshot: null,
    });
  });

  it('returns the capture as content and a citable source', async () => {
    const { id } = createPageCapture({
      url: tab.url,
      title: tab.title,
      capturedAt: 1,
      selection: 'Private dashboard text',
    });
    interrupt.mockReturnValue({ pageCaptureId: id });
    const update = await invoke();
    expect(text(update)).toContain('Private dashboard text');
    expect(update.relevantDocuments?.[0].metadata).toEqual({
      title: tab.title,
      url: tab.url,
    });
  });

  it('reports a refusal, a missing capture, and a cancel as tool results', async () => {
    interrupt.mockReturnValue({ denied: 'denylisted site' });
    expect(text(await invoke())).toContain(
      'declined to share the page: denylisted site',
    );

    interrupt.mockReturnValue({ pageCaptureId: 'expired' });
    expect(text(await invoke())).toContain('missing or expired');

    interrupt.mockReturnValue({ __cancelled: true });
    expect(text(await invoke())).toBe('Cancelled by user.');
  });

  it('refuses without pausing outside an interactive session', async () => {
    expect(text(await invoke(false))).toContain('only available');
    expect(interrupt).not.toHaveBeenCalled();
  });
});
