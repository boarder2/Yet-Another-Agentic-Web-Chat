import { describe, it, expect } from 'vitest';
import {
  isModelRefAvailable,
  refsToSelection,
  selectionToRefs,
} from './presets';

const modelsData = {
  openai: { 'gpt-4o': { displayName: 'GPT-4o' } },
  anthropic: { 'claude-sonnet-5': { displayName: 'Claude Sonnet 5' } },
};

describe('isModelRefAvailable', () => {
  it('returns true when the provider and model are both present', () => {
    expect(isModelRefAvailable('openai', 'gpt-4o', modelsData)).toBe(true);
  });

  it('returns false when the provider is present but the model is missing', () => {
    expect(isModelRefAvailable('openai', 'gpt-5', modelsData)).toBe(false);
  });

  it('returns false when the provider is missing', () => {
    expect(isModelRefAvailable('nonexistent', 'gpt-4o', modelsData)).toBe(
      false,
    );
  });

  it('treats a retired Custom OpenAI reference as unavailable', () => {
    expect(isModelRefAvailable('custom_openai', 'anything', modelsData)).toBe(
      false,
    );
  });

  it('returns true when modelsData is undefined', () => {
    expect(isModelRefAvailable('openai', 'gpt-4o', undefined)).toBe(true);
  });
});

describe('refsToSelection / selectionToRefs', () => {
  const chat = { provider: 'openai', name: 'gpt-4o', contextWindowSize: 8192 };

  it('shows the chat model in place of a missing system model', () => {
    expect(refsToSelection(chat, null)).toEqual({
      chatProvider: 'openai',
      chatModel: 'gpt-4o',
      systemProvider: 'openai',
      systemModel: 'gpt-4o',
    });
  });

  it('round-trips refs and keeps the previous context window', () => {
    const system = { provider: 'anthropic', name: 'claude-sonnet-5' };
    expect(
      selectionToRefs(refsToSelection(chat, system), {
        chatModel: chat,
        systemModel: system,
      }),
    ).toEqual({
      chatModel: chat,
      systemModel: { ...system, contextWindowSize: 8192 },
    });
  });

  it('yields no ref for an empty role', () => {
    expect(
      selectionToRefs(refsToSelection(null, null), {
        chatModel: null,
        systemModel: null,
      }),
    ).toEqual({ chatModel: null, systemModel: null });
  });
});
