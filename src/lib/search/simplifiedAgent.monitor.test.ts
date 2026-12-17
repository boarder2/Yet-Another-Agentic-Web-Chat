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

import { SimplifiedAgent } from './simplifiedAgent';
import { createAgentRunConfig } from './agentRunConfig';
import { localClock } from '@/lib/clock';

const agentFor = (monitor?: { mode: 'check' | 'interactive' }) =>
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
    expect(names(agentFor({ mode: 'interactive' }))).not.toContain(
      'set_check_outcome',
    );
    expect(
      names(plain).filter((n) =>
        /^monitor_|check_outcome|change_monitor|one_off_check/.test(n),
      ),
    ).toEqual([]);
  });
});
