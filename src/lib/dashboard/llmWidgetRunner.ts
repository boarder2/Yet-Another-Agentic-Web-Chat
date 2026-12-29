import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { HumanMessage } from '@langchain/core/messages';
import { getAvailableChatModelProviders } from '@/lib/providers';
import { createAgent } from 'langchain';
import { allTools } from '@/lib/tools';
import type {
  WidgetProcessRequest,
  WidgetProcessResponse,
} from '@/lib/types/api';
import { fetchSourceContent } from '@/lib/dashboard/sources';
import { themePromptBlock } from '@/lib/widgets/widgetTheme';
import { localIsoString, type RunClock } from '@/lib/clock';

/** Every source of the widget failed, so there was nothing to run on. */
export class WidgetSourcesError extends Error {}

// Helper function to replace variables in prompt
function replacePromptVariables(
  prompt: string,
  sourceContents: string[],
  location?: string,
): string {
  let processedPrompt = prompt;

  // Replace source content variables
  sourceContents.forEach((content, index) => {
    const variable = `{{source_content_${index + 1}}}`;
    processedPrompt = processedPrompt.replace(
      new RegExp(variable, 'g'),
      content,
    );
  });

  // Replace location if provided
  if (location) {
    processedPrompt = processedPrompt.replace(/\{\{location\}\}/g, location);
  }

  return processedPrompt;
}

function replaceDateTimeVariables(prompt: string, clock: RunClock): string {
  return prompt
    .replace(/\{\{current_utc_datetime\}\}/g, clock.now)
    .replace(/\{\{current_local_datetime\}\}/g, localIsoString(clock));
}

// Helper function to get LLM instance based on provider and model
async function getLLMInstance(
  provider: string,
  model: string,
): Promise<BaseChatModel | null> {
  try {
    const chatModelProviders = await getAvailableChatModelProviders();

    if (chatModelProviders[provider] && chatModelProviders[provider][model]) {
      const llm = chatModelProviders[provider][model].model as BaseChatModel;

      return llm;
    }

    return null;
  } catch (error) {
    console.error('Error getting LLM instance:', error);
    return null;
  }
}

// Helper function to process the prompt with LLM using agentic workflow
async function processWithLLM(
  prompt: string,
  provider: string,
  model: string,
  tool_names?: string[],
): Promise<string> {
  const llm = await getLLMInstance(provider, model);

  if (!llm) {
    throw new Error(`Invalid or unavailable model: ${provider}/${model}`);
  }

  // Filter tools based on tool_names parameter
  const tools =
    tool_names && tool_names.length > 0
      ? allTools.filter((tool) => tool_names.includes(tool.name))
      : [];

  // Create the agent with tools
  const agent = createAgent({
    model: llm,
    tools,
  });

  // Invoke the agent with the prompt
  const response = await agent.invoke(
    {
      messages: [new HumanMessage({ content: prompt })],
    },
    {
      recursionLimit: 15, // Limit recursion depth to prevent infinite loops
    },
  );

  // Extract the final response content
  const lastMessage = response.messages[response.messages.length - 1];
  return lastMessage.text;
}

/** Fetches the widget's sources and runs its prompt. A failed model call is a `success: false` result. */
export async function runLlmWidget({
  sources = [],
  prompt,
  provider,
  model,
  tool_names,
  theme,
  location,
  clock,
}: WidgetProcessRequest & {
  location?: string;
  clock: RunClock;
}): Promise<WidgetProcessResponse> {
  const results = await Promise.all(
    sources.map((source) => fetchSourceContent(source)),
  );
  const fetchErrors = results
    .map((result, index) =>
      result.error ? `Source ${index + 1}: ${result.error}` : null,
    )
    .filter((msg): msg is string => Boolean(msg));
  if (fetchErrors.length > 0) {
    console.warn('Some sources failed to fetch:', fetchErrors);
  }

  const sourceContents = results.map((result) => result.content);
  const sourcesFetched = sourceContents.filter(Boolean).length;
  const totalSources = sources.length;
  if (totalSources > 0 && sourcesFetched === 0) {
    throw new WidgetSourcesError('Failed to fetch content from all sources');
  }

  let processedPrompt = replaceDateTimeVariables(
    replacePromptVariables(prompt, sourceContents, location),
    clock,
  );
  // Append the user's current theme colors so the widget can style any HTML
  // it emits to match the dashboard theme.
  if (theme) {
    processedPrompt = `${processedPrompt}\n\n${themePromptBlock(theme)}`;
  }

  try {
    return {
      content: await processWithLLM(
        processedPrompt,
        provider,
        model,
        tool_names,
      ),
      success: true,
      sourcesFetched,
      totalSources,
      warnings: fetchErrors.length > 0 ? fetchErrors : undefined,
    };
  } catch (llmError) {
    console.error('LLM processing failed:', llmError);

    const diagnosticResponse = `# Widget Processing - LLM Error

**Error:** ${llmError instanceof Error ? llmError.message : 'Unknown LLM error'}

## Processed Prompt (for debugging)
${processedPrompt}

## Sources Successfully Fetched
${sourcesFetched} of ${totalSources} sources

${fetchErrors.length > 0 ? `## Source Errors\n${fetchErrors.join('\n')}` : ''}`;

    return {
      content: diagnosticResponse,
      success: false,
      error:
        llmError instanceof Error ? llmError.message : 'LLM processing failed',
      sourcesFetched,
      totalSources,
    };
  }
}
