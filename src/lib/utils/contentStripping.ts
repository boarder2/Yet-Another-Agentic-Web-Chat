/**
 * Pure (dependency-free) helpers for stripping UI-only markup out of message
 * content. Kept separate from contentUtils.ts so client bundles can import them
 * without pulling in LangChain.
 */
import {
  stripChartHandleMentions,
  stripStreamedChartHandleMentions,
} from '@/lib/chart/handleMentions';
import {
  mapOutsideWidgets,
  mapPanelColumnText,
  modelTextStart,
  neutralizeSpoofedFences,
  stripWidgets,
} from '@/lib/widgets/envelope';

/**
 * Removes all content within <think>...</think> blocks, including content
 * before orphaned </think> tags (from providers that don't send opening <think>).
 */
export const removeThinkingBlocks = (text: string): string => {
  // First remove properly paired <think>...</think> blocks. Allow attributes on
  // the opening tag (e.g. <think reasoning="...">) since some providers emit them.
  let result = text.replace(/<think[^>]*>[\s\S]*?<\/think>/g, '');

  // Then handle orphaned </think> (no opening <think>).
  // Remove text between the last closing HTML tag (or start of string) and </think>.
  if (result.includes('</think>')) {
    result = result.replace(
      /(^|<\/[a-zA-Z][a-zA-Z0-9]*\s*>)[\s\S]*?<\/think>/g,
      '$1',
    );
  }

  return result.trim();
};

/** The prose of an answer: no widgets, and no thinking, finished or cut off. */
export const readableAnswer = (content: string): string =>
  removeThinkingBlocks(stripWidgets(content)).replace(
    /<think[^>]*>[\s\S]*$/,
    '',
  );

/**
 * {@link removeThinkingBlocks} for model text that holds envelopes: they are
 * kept intact, and the join a removal makes cannot close up a copy of one.
 */
export const removeThinkingAroundWidgets = (text: string): string =>
  mapOutsideWidgets(text, (t) =>
    neutralizeSpoofedFences(removeThinkingBlocks(t)),
  );

/**
 * Removes widget markup: fenced `yaawc:*` envelopes (current format) and
 * legacy `<ToolCall>`/`<SubagentExecution>`/`<PanelColumns>` tags (old
 * messages, no data migration). UI-only artifacts that would otherwise bloat
 * the context when fed back as history.
 */
export const removeToolCallMarkup = (text: string): string => {
  // Strip SubagentExecution blocks first so a single pass handles the whole
  // nested tree (each SubagentExecution may contain nested ToolCall markup).
  return stripWidgets(text)
    .replace(/<SubagentExecution\b[^>]*\/>/g, '')
    .replace(/<SubagentExecution\b[^>]*>[\s\S]*?<\/SubagentExecution>/g, '')
    .replace(/<PanelColumns\b[^>]*\/>/g, '')
    .replace(/<PanelColumns\b[^>]*>[\s\S]*?<\/PanelColumns>/g, '')
    .replace(/<ToolCall\b[^>]*\/>/g, '')
    .replace(/<ToolCall\b[^>]*>[\s\S]*?<\/ToolCall>/g, '');
};

/**
 * Removes <Chart .../> markup (self-closing and paired).
 *
 * Historical chat rows and dashboard output still use this legacy renderer;
 * new stream writers append model text through {@link appendModelText}
 * instead of changing those read paths.
 */
export const removeChartMarkup = (text: string): string =>
  text
    .replace(/<Chart\b[^>]*\/>/g, '')
    .replace(/<Chart\b[^>]*>[\s\S]*?<\/Chart>/g, '');

/**
 * Strip model-authored chart markup — legacy `<Chart>` tags and narrated
 * placements like `{chart_4}` — never the contents of writer widgets. A chart
 * only ever appears through a writer-appended widget, so the leftover text is
 * noise whether or not the mention resolved to a real chart.
 */
export const stripStreamedChartTags = (text: string): string =>
  mapOutsideWidgets(text, (chunk) =>
    stripChartHandleMentions(removeChartMarkup(chunk)),
  );

/**
 * Append one model-streamed chunk to a stream's accumulated content: strip
 * chart tags, then neutralize spoofed fences. Only the text after the last
 * envelope is rewritten — it holds no envelopes, so there is nothing to mask,
 * a chart tag can never span (and delete) a writer widget, and a fence the
 * model splits across chunks, or that a stripped tag closes up, is caught.
 */
export const appendModelText = (content: string, chunk: string): string => {
  // From the envelope's closing-fence line, so model text glued onto that
  // run is neutralized too; nothing here can rewrite the run itself.
  const end = modelTextStart(content);
  const start = end && content.lastIndexOf('\n', end - 1) + 1;
  return (
    content.slice(0, start) +
    neutralizeSpoofedFences(
      stripStreamedChartHandleMentions(
        // NUL delimits mask placeholders (maskWidgets).
        removeChartMarkup((content.slice(start) + chunk).replaceAll('\0', '')),
      ),
    )
  );
};

/** {@link appendModelText} into one panel executor column. */
export const appendPanelColumnText = (
  content: string,
  idx: number,
  chunk: string,
): string =>
  mapPanelColumnText(content, idx, (text) => appendModelText(text, chunk));

/**
 * Strips citation markers like [1] or [1, 2] from text.
 */
export const removeCitations = (text: string): string =>
  text.replace(/\[\d+(?:\s*,\s*\d+)*\]/g, '');

/**
 * Strips Markdown syntax so only spoken-meaningful words remain: code blocks,
 * images, link URLs (keeping link text), bare URLs, HTML tags, headings, list
 * and table markers, blockquotes, horizontal rules, and emphasis markers.
 */
export const stripMarkdown = (text: string): string => {
  let t = text;
  // Fenced code blocks (drop entirely — not meaningful spoken).
  t = t.replace(/```[\s\S]*?```/g, ' ');
  t = t.replace(/~~~[\s\S]*?~~~/g, ' ');
  // Images: ![alt](url) -> drop.
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  // Links: [text](url) and [text][ref] -> keep text only.
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
  // Reference link definitions: [id]: url
  t = t.replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, ' ');
  // Autolinks and bare URLs.
  t = t.replace(/<https?:\/\/[^>]+>/g, ' ');
  t = t.replace(/https?:\/\/\S+/g, ' ');
  // HTML tags.
  t = t.replace(/<\/?[a-zA-Z][^>]*>/g, ' ');
  // Inline code: keep inner text.
  t = t.replace(/`([^`]+)`/g, '$1');
  // Headings: leading #.
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  // Blockquotes.
  t = t.replace(/^\s{0,3}>\s?/gm, '');
  // Horizontal rules.
  t = t.replace(/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/gm, ' ');
  // List markers (unordered + ordered).
  t = t.replace(/^\s*[-*+]\s+/gm, '');
  t = t.replace(/^\s*\d+[.)]\s+/gm, '');
  // Table separator rows (|---|:--:|) then remaining pipes.
  t = t.replace(/^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/gm, ' ');
  t = t.replace(/\|/g, ' ');
  // Emphasis / strikethrough markers.
  t = t.replace(/(\*\*\*|\*\*|\*|___|__|_|~~)/g, '');
  // Unescape Markdown escapes (\* -> *).
  t = t.replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1');
  return t;
};

/**
 * Converts assistant message content into plain prose suitable for text-to-speech:
 * strips think blocks, tool-call/subagent/chart UI markup, Markdown syntax, and
 * citation markers, then collapses whitespace.
 */
export const toSpeechText = (content: string): string => {
  let text = removeToolCallMarkup(content);
  text = stripChartHandleMentions(removeChartMarkup(text));
  text = removeThinkingBlocks(text);
  text = removeCitations(text);
  text = stripMarkdown(text);
  return text.replace(/\s+/g, ' ').trim();
};
