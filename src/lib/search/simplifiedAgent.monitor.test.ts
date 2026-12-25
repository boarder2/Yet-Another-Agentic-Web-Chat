import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/monitors/service', () => ({
  getMonitorPromptState: () => ({
    title: 'Launch watch',
    prompt: 'Watch the launch',
    cronExpression: '0 9 * * *',
    timezone: 'UTC',
    lastCheckAt: null,
    lastUpdateAt: null,
    files: [],
  }),
}));

vi.mock('@/lib/artifacts/roster', () => ({ listChatRoster: () => [] }));

import { SimplifiedAgent } from './simplifiedAgent';
import { createAgentRunConfig } from './agentRunConfig';
import { localClock } from '@/lib/clock';

const agentFor = (
  monitor?: { mode: 'check' | 'interactive' },
  extra: Partial<Parameters<typeof createAgentRunConfig>[0]> = {},
) =>
  new SimplifiedAgent({
    dependencies: {
      tokenTracking: {},
    } as never,
    run: createAgentRunConfig({
      chatModelRef: { provider: 'test', name: 'test-model' },
      systemModelRef: null,
      focusMode: 'webSearch',
      fileIds: [],
      personaInstructions: '',
      methodologyInstructions: '',
      userLocation: null,
      userProfile: null,
      workspaceId: null,
      isPrivate: false,
      chatId: null,
      messageId: null,
      aiMessageId: null,
      interactiveSession: false,
      workspaceSuffix: '',
      memoryEnabled: false,
      clock: localClock(),
      panel: null,
      ...(monitor && {
        monitor: { id: 'm1', mainChatId: 'chat-1', ...monitor, checkId: 'c1' },
      }),
      ...extra,
    }),
    context: { signal: new AbortController().signal },
  }) as unknown as {
    createEnhancedSystemPrompt(focusMode: string): string;
    getToolsForFocusMode(focusMode: string): Array<{ name: string }>;
  };

describe('SimplifiedAgent monitor turns', () => {
  it('adds the monitor section and tools only to monitor turns', () => {
    const check = agentFor({ mode: 'check' });
    const plain = agentFor();

    const prompt = check.createEnhancedSystemPrompt('webSearch');
    expect(prompt).toContain('## Monitor');
    expect(prompt).toContain('Watch the launch');
    expect(prompt).toContain('### This check');
    expect(plain.createEnhancedSystemPrompt('webSearch')).not.toContain(
      '## Monitor',
    );

    const names = (agent: typeof check) =>
      agent.getToolsForFocusMode('webSearch').map((t) => t.name);
    expect(names(check)).toEqual(
      expect.arrayContaining([
        'monitor_ls',
        'monitor_read',
        'monitor_grep',
        'monitor_create_file',
        'monitor_edit',
        'monitor_delete_file',
        'set_check_outcome',
        'change_monitor',
        'schedule_one_off_check',
      ]),
    );
    expect(names(check)).not.toContain('monitor_checks');
    const interactive = names(agentFor({ mode: 'interactive' }));
    expect(interactive).toContain('monitor_checks');
    expect(interactive).not.toContain('set_check_outcome');
    expect(
      names(plain).filter((n) =>
        /^monitor_|check_outcome|change_monitor|one_off_check/.test(n),
      ),
    ).toEqual([]);
  });
});

describe('SimplifiedAgent browser-tab turns', () => {
  const browserTab = { url: 'https://a.test/x', title: 'X' };
  const interactive = {
    interactiveSession: true,
    chatId: 'chat-1',
    messageId: 'msg-1',
    aiMessageId: 'ai-1',
  };
  const offersReadPage = (agent: ReturnType<typeof agentFor>) =>
    ['chat', 'webSearch', 'localResearch'].every((mode) =>
      agent.getToolsForFocusMode(mode).some((t) => t.name === 'read_page'),
    );
  const noReadPage = (agent: ReturnType<typeof agentFor>) =>
    !agent
      .getToolsForFocusMode('webSearch')
      .some((t) => t.name === 'read_page');

  it('offers read_page in every focus mode of an interactive browser-tab turn', () => {
    const agent = agentFor(undefined, { ...interactive, browserTab });
    expect(offersReadPage(agent)).toBe(true);
    expect(agent.createEnhancedSystemPrompt('chat')).toContain('`read_page`');
  });

  it('withholds read_page without a tab, outside an interactive session, and in panels', () => {
    expect(noReadPage(agentFor(undefined, interactive))).toBe(true);
    expect(noReadPage(agentFor(undefined, { browserTab }))).toBe(true);
    const panel = agentFor(undefined, {
      ...interactive,
      browserTab,
      panel: {
        executors: [
          { provider: 'test', name: 'a' },
          { provider: 'test', name: 'b' },
        ],
      },
    });
    expect(noReadPage(panel)).toBe(true);
    // The tab is still named, but read_page is not taught.
    const prompt = panel.createEnhancedSystemPrompt('webSearch');
    expect(prompt).toContain('## Browser Tab');
    expect(prompt).not.toContain('`read_page`');
  });

  it('offers screenshot_page only when the chat model accepts images', () => {
    const hasScreenshot = (agent: ReturnType<typeof agentFor>) =>
      agent
        .getToolsForFocusMode('chat')
        .some((t) => t.name === 'screenshot_page');
    const vision = agentFor(undefined, {
      ...interactive,
      browserTab,
      imageCapable: true,
    });
    expect(hasScreenshot(vision)).toBe(true);
    expect(vision.createEnhancedSystemPrompt('chat')).toContain(
      '`screenshot_page`',
    );
    const textOnly = agentFor(undefined, { ...interactive, browserTab });
    expect(hasScreenshot(textOnly)).toBe(false);
    expect(textOnly.createEnhancedSystemPrompt('chat')).not.toContain(
      'screenshot_page',
    );
    // Vision alone is not enough: the same gates as read_page apply.
    expect(
      hasScreenshot(agentFor(undefined, { browserTab, imageCapable: true })),
    ).toBe(false);
  });
});
