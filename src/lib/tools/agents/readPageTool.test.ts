import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Command } from '@langchain/langgraph';

const { interrupt } = vi.hoisted(() => ({ interrupt: vi.fn() }));
vi.mock('@langchain/langgraph', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@langchain/langgraph')>()),
  interrupt,
}));

import { createReadPageTool, createScreenshotPageTool } from './readPageTool';
import { SourceRegistry } from '@/lib/search/sourceRegistry';
import { createPageCapture } from '@/lib/browserExtension/captures';

const tab = { url: 'https://a.test/page', title: 'A page' };
const tool = createReadPageTool(tab);

type Update = {
  messages: Array<{ content: unknown }>;
  relevantDocuments?: Array<{ metadata: Record<string, unknown> }>;
};

async function invoke(
  interactiveSession = true,
  target: { tool: unknown; name: string; args?: object } = {
    tool,
    name: 'read_page',
  },
): Promise<Update> {
  const result = (await (
    target.tool as {
      invoke(input: unknown, config: unknown): Promise<Command>;
    }
  ).invoke(
    {
      type: 'tool_call',
      name: target.name,
      id: 'call-1',
      args: { reason: 'Need it', ...target.args },
    },
    {
      context: { interactiveSession, sourceRegistry: new SourceRegistry() },
      toolCallId: 'call-1',
    },
  )) as Command;
  return result.update as Update;
}

const SHOT = 'data:image/png;base64,iVBORw0KGgo=';
const screenshotCapture = (cropped = false) =>
  createPageCapture({
    url: tab.url,
    title: tab.title,
    capturedAt: 1,
    screenshot: SHOT,
    cropped,
  });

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
      payload: {
        url: tab.url,
        title: tab.title,
        reason: 'Need it',
        mode: 'text',
      },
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
    expect(text(update)).toContain('sourceId 1');
    expect(update.relevantDocuments?.[0].metadata).toEqual({
      sourceId: 1,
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

  it('does not accept a screenshot as the page text', async () => {
    interrupt.mockReturnValue({ pageCaptureId: screenshotCapture().id });
    expect(text(await invoke())).toContain('could not be read');
  });
});

describe('screenshot_page', () => {
  const shot = (args: object = {}) =>
    invoke(true, {
      tool: createScreenshotPageTool(tab),
      name: 'screenshot_page',
      args,
    });

  it('asks the same page_read approval for the viewport or the full page', async () => {
    interrupt.mockReturnValue({ denied: 'no' });
    await shot();
    await shot({ fullPage: true });
    expect(interrupt.mock.calls.map(([v]) => v.payload.mode)).toEqual([
      'viewport',
      'fullPage',
    ]);
    expect(interrupt.mock.calls[0][0].kind).toBe('page_read');
  });

  it('shows the model the image in a user-role message, with no source', async () => {
    interrupt.mockReturnValue({ pageCaptureId: screenshotCapture(true).id });
    const update = await shot({ fullPage: true });
    expect(text(update)).toContain(
      'Screenshot of A page (https://a.test/page)',
    );
    expect(text(update)).toContain('cut off');
    expect(update.messages[1].content).toEqual([
      { type: 'image_url', image_url: { url: SHOT } },
      { type: 'text', text: '[Screenshot of A page (https://a.test/page)]' },
    ]);
    expect(update.relevantDocuments).toBeUndefined();
  });

  it('does not accept page text as a screenshot, and reports refusals', async () => {
    const { id } = createPageCapture({
      url: tab.url,
      title: tab.title,
      capturedAt: 1,
      selection: 'text',
    });
    interrupt.mockReturnValue({ pageCaptureId: id });
    expect(text(await shot())).toContain('could not be read');

    interrupt.mockReturnValue({ denied: 'denylisted site' });
    expect(text(await shot())).toContain('denylisted site');
  });
});
