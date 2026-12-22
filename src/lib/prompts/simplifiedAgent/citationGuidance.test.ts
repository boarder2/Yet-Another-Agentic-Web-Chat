import { describe, expect, it } from 'vitest';
import { getSubagentDefinition } from '@/lib/search/subagents/definitions';
import { buildChatPrompt } from './chat';
import { citationGuidance } from './citationGuidance';
import { buildFirefoxAIPrompt } from './firefoxAI';
import { buildLocalResearchPrompt } from './localResearch';
import { buildWebSearchPrompt } from './webSearch';

const CLOCK = { now: '2026-08-26T00:00:00Z', timeZone: 'UTC' };

describe('citation guidance', () => {
  it.each(['', 'PERSONA'])(
    'explains citation numbers in every focus prompt with persona "%s"',
    (persona) => {
      for (const prompt of [
        buildChatPrompt(persona, '', CLOCK),
        buildFirefoxAIPrompt(persona, '', CLOCK),
        buildWebSearchPrompt(persona, '', [], 0, 'question', CLOCK),
        buildLocalResearchPrompt(persona, '', CLOCK),
      ]) {
        expect(prompt).toContain(citationGuidance);
      }
    },
  );

  it('reaches the deep-research prompt', () => {
    expect(getSubagentDefinition('deep_research')!.systemPrompt).toContain(
      citationGuidance,
    );
  });
});
