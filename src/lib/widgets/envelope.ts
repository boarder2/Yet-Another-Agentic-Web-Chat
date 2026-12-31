/**
 * Widget envelopes: the codec for in-message widget markup.
 *
 * A widget is a markdown code fence with a reserved `yaawc:<kind>` info string
 * and a compact (single-line) JSON payload:
 *
 * ```yaawc:tool_call
 * {"id":"call_abc","type":"web_search","status":"running"}
 * ```
 *
 * Because the payload is always `JSON.stringify`'d compactly, it is always
 * exactly one line and can never itself contain a raw newline or start with a
 * backtick — so a fence can never be prematurely closed by its own payload.
 *
 * Isomorphic and dependency-free: imported by the client reducer, the server
 * run host, and the renderer. Pure functions only — no DOM, no network.
 */

export type WidgetKind =
  | 'tool_call'
  | 'subagent'
  | 'panel'
  | 'artifact'
  | 'chart'
  | 'steer'
  | 'monitor_check'
  | 'monitor_notice'
  | 'monitor_proposal';

const WIDGET_KINDS: ReadonlySet<string> = new Set([
  'tool_call',
  'subagent',
  'panel',
  'artifact',
  'chart',
  'steer',
  'monitor_check',
  'monitor_notice',
  'monitor_proposal',
]);

/** Former `<ToolCall>` attributes as plain JSON fields (base64 dropped). */
export interface ToolCallPayload {
  id: string;
  type: string;
  status: 'running' | 'success' | 'error';
  error?: string;
  query?: string;
  url?: string;
  count?: number;
  videoId?: string;
  prompt?: string;
  imageId?: string;
  mcpArgs?: string;
  mcpResult?: string;
  code?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  timedOut?: boolean;
  oomKilled?: boolean;
  denied?: boolean;
  description?: string;
  selectedOptions?: string;
  freeformText?: string;
  skipped?: boolean;
  context?: string;
  chartIds?: string;
  [key: string]: unknown;
}

export interface SubagentPayload {
  id: string;
  name: string;
  /** Short label the parent agent gave this session. */
  title?: string;
  task: string;
  status: 'running' | 'success' | 'error';
  toolCalls: ToolCallPayload[];
  responseText?: string;
  summary?: string;
  error?: string;
  tokenUsage?: unknown;
}

export interface PanelColumnPayload {
  idx: number;
  model: string;
  status: 'running' | 'success' | 'error';
  responseText?: string;
  sourceCount?: number;
  tokens?: number;
  error?: string;
}

export interface PanelPayload {
  id: string;
  columns: PanelColumnPayload[];
}

/** All panel executors for a message live in one envelope; there's only ever one. */
export const PANEL_WIDGET_ID = 'panel';

/** Re-entry point for an agent-authored artifact. `id` is the artifact id. */
export interface ArtifactPayload {
  id: string;
  title: string;
  version: number;
  action: 'create' | 'edit';
}

/** Writer-owned placement of a registered turn chart. `id` is never a chart handle. */
export interface ChartPayload {
  id: string;
  chartId: string;
}

/** A user steering message, placed where the agent received it. `id` is the steer id. */
export interface SteerPayload {
  id: string;
  content: string;
}

/** Links a monitor update to the check that produced it. `id` is the check id. */
export interface MonitorCheckPayload {
  id: string;
  monitorId: string;
  checkChatId: string;
}

/** The revision-tracked monitor settings a change touched. */
export interface MonitorSettingsPatch {
  prompt?: string;
  cronExpression?: string;
  timezone?: string;
  status?: string;
  oneOffChecks?: boolean;
}

/** A monitor change the agent applied itself. `id` is `<monitorId>:<revision>`. */
export interface MonitorNoticePayload {
  id: string;
  monitorId: string;
  revision: number;
  change: { from: MonitorSettingsPatch; to: MonitorSettingsPatch };
  reason: string;
  checkId?: string;
}

/** A monitor change awaiting the user. `id` is the proposal id. */
export interface MonitorProposalPayload {
  id: string;
  monitorId: string;
}

export type WidgetPayload =
  | ToolCallPayload
  | SubagentPayload
  | PanelPayload
  | ArtifactPayload
  | ChartPayload
  | SteerPayload
  | MonitorCheckPayload
  | MonitorNoticePayload
  | MonitorProposalPayload;

export type ParsedWidget =
  | { kind: 'tool_call'; payload: ToolCallPayload }
  | { kind: 'subagent'; payload: SubagentPayload }
  | { kind: 'panel'; payload: PanelPayload }
  | { kind: 'artifact'; payload: ArtifactPayload }
  | { kind: 'chart'; payload: ChartPayload }
  | { kind: 'steer'; payload: SteerPayload }
  | { kind: 'monitor_check'; payload: MonitorCheckPayload }
  | { kind: 'monitor_notice'; payload: MonitorNoticePayload }
  | { kind: 'monitor_proposal'; payload: MonitorProposalPayload };

type WithId = { id: string };

/** A complete envelope: reserved info string + its one-line JSON payload. */
const WIDGET_FENCE = '```yaawc:[a-zA-Z0-9_]+\\n[^\\n]*\\n```';

function fenceRegex(kind: WidgetKind): RegExp {
  return new RegExp('```yaawc:' + kind + '\\n([^\\n]*)\\n```', 'g');
}

function makeFence(kind: WidgetKind, payload: object): string {
  return '```yaawc:' + kind + '\n' + JSON.stringify(payload) + '\n```';
}

function ensureTrailingBlankLine(s: string): string {
  if (s.endsWith('\n\n')) return s;
  return s.endsWith('\n') ? s + '\n' : s + '\n\n';
}

/**
 * Close any dangling (unterminated) fence in `content` — backtick or tilde,
 * any length, indented up to three spaces, as markdown reads them. A dangling
 * fence would otherwise swallow a subsequently-appended widget envelope.
 */
export function balanceDanglingFence(content: string): string {
  let open = '';
  for (const line of content.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*?)\r?$/.exec(line);
    if (!m) continue;
    const [, run, rest] = m;
    if (!open) {
      // A backtick fence's info string cannot contain a backtick.
      if (run[0] === '~' || !rest.includes('`')) open = run;
    } else if (
      run[0] === open[0] &&
      run.length >= open.length &&
      !rest.trim()
    ) {
      open = '';
    }
  }
  if (!open) return content;
  return (content.endsWith('\n') ? content : content + '\n') + open + '\n';
}

/**
 * Where the text after the last envelope in `content` starts — 0 when there
 * is none. A payload is one JSON line, so a `yaawc:` fence quoted inside one
 * never matches here.
 */
export function modelTextStart(content: string): number {
  const fence = new RegExp(WIDGET_FENCE, 'y');
  const OPEN = '```yaawc:';
  for (
    let i = content.lastIndexOf(OPEN);
    i >= 0;
    i = i > 0 ? content.lastIndexOf(OPEN, i - 1) : -1
  ) {
    fence.lastIndex = i;
    if (fence.test(content)) return fence.lastIndex;
  }
  return 0;
}

/** Every widget payload of `kind`, in order; malformed ones are skipped. */
export function listWidgets<T extends WithId>(
  content: string,
  kind: WidgetKind,
): T[] {
  return [...content.matchAll(fenceRegex(kind))].flatMap(([, body]) => {
    try {
      const payload = JSON.parse(body) as T | null;
      return payload ? [payload] : [];
    } catch {
      return [];
    }
  });
}

/** Find a widget of `kind` by `id`, or `undefined` if not present. */
export function findWidget<T extends WithId>(
  content: string,
  kind: WidgetKind,
  id: string,
): T | undefined {
  return listWidgets<T>(content, kind).find((payload) => payload.id === id);
}

/**
 * Append a widget envelope to `content`. Idempotent: if a widget of the same
 * kind + id already exists, `content` is returned unchanged. Balances any
 * dangling fence first so the new envelope isn't swallowed into it.
 */
export function appendWidget<T extends WithId>(
  content: string,
  kind: WidgetKind,
  payload: T,
): string {
  if (findWidget<T>(content, kind, payload.id) !== undefined) return content;
  const balanced = balanceDanglingFence(content);
  const sep = balanced.length === 0 ? '' : ensureTrailingBlankLine(balanced);
  return (sep || balanced) + makeFence(kind, payload) + '\n\n';
}

/** Append a writer-owned chart placement, keyed by its unique placement id. */
export function appendChartWidget(
  content: string,
  payload: ChartPayload,
): string {
  return appendWidget<ChartPayload>(content, 'chart', payload);
}

/**
 * Locate the widget of `kind` + `id` in `content` and replace its payload
 * with `patch` (a partial merge) or the result of `updater(current)`.
 * Returns `content` unchanged if the widget isn't found.
 */
export function updateWidget<T extends WithId>(
  content: string,
  kind: WidgetKind,
  id: string,
  patch: Partial<T> | ((current: T) => T),
): string {
  const re = fenceRegex(kind);
  let found = false;
  const result = content.replace(re, (full, body: string) => {
    let payload: T;
    try {
      payload = JSON.parse(body) as T;
    } catch {
      return full;
    }
    if (!payload || payload.id !== id) return full;
    found = true;
    const updated =
      typeof patch === 'function'
        ? (patch as (current: T) => T)(payload)
        : { ...payload, ...patch };
    return makeFence(kind, updated);
  });
  return found ? result : content;
}

/**
 * Render-side decode + validation of a fenced code block. Returns `null` when
 * the info string isn't a known `yaawc:*` kind or the body doesn't parse into
 * a valid payload (has a string `id`) — callers fall back to plain code-block
 * rendering.
 */
export function parseWidgetFence(
  infoString: string,
  body: string,
): ParsedWidget | null {
  const m = /^yaawc:([a-zA-Z0-9_]+)$/.exec(infoString.trim());
  if (!m) return null;
  const kind = m[1];
  if (!WIDGET_KINDS.has(kind)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return null;
  }
  if (
    !payload ||
    typeof payload !== 'object' ||
    typeof (payload as { id?: unknown }).id !== 'string'
  ) {
    return null;
  }
  if (
    kind === 'chart' &&
    typeof (payload as { chartId?: unknown }).chartId !== 'string'
  ) {
    return null;
  }
  if (
    kind === 'steer' &&
    typeof (payload as { content?: unknown }).content !== 'string'
  ) {
    return null;
  }
  return { kind, payload } as ParsedWidget;
}

/**
 * Decode a markdown-to-jsx code block into its widget payload. `className`
 * carries the fence info string as `language-xxx`/`lang-xxx` (possibly
 * duplicated — see CodeBlock). `written` holds the envelopes
 * {@link maskWidgets} found verbatim in the source: markdown decodes entities
 * and escapes in an info string, and preprocessing can join text, so a code
 * block only counts as a widget when it is one of those. Returns `null` for
 * anything else so callers fall back to plain code-block rendering.
 */
export function parseWidgetCodeBlock(
  className: string | undefined,
  body: unknown,
  written: ReadonlySet<string>,
): ParsedWidget | null {
  if (!className || typeof body !== 'string') return null;
  for (const token of className.split(/\s+/)) {
    const match = /^(?:language-|lang-)(yaawc:.+)$/.exec(token);
    if (match) {
      return written.has('```' + match[1] + '\n' + body + '\n```')
        ? parseWidgetFence(match[1], body)
        : null;
    }
  }
  return null;
}

/**
 * Insert a nested tool-call entry into a subagent's `toolCalls` array
 * (idempotent on `id` — a replayed/seeded entry is not duplicated).
 */
export function upsertNestedToolCall(
  toolCalls: ToolCallPayload[],
  entry: ToolCallPayload,
): ToolCallPayload[] {
  if (toolCalls.some((t) => t.id === entry.id)) return toolCalls;
  return [...toolCalls, entry];
}

/** Patch a nested tool-call entry within a subagent's `toolCalls` array by id. */
export function patchNestedToolCall(
  toolCalls: ToolCallPayload[],
  id: string,
  patch: Partial<ToolCallPayload>,
): ToolCallPayload[] {
  return toolCalls.map((t) => (t.id === id ? { ...t, ...patch } : t));
}

/** Ensure the single per-message `panel` envelope exists, seeding it empty if not. */
function ensurePanelWidget(content: string): string {
  return appendWidget<PanelPayload>(content, 'panel', {
    id: PANEL_WIDGET_ID,
    columns: [],
  });
}

/** Start (or no-op if already present) a panel executor column. */
export function startPanelColumn(
  content: string,
  idx: number,
  model: string,
): string {
  return updateWidget<PanelPayload>(
    ensurePanelWidget(content),
    'panel',
    PANEL_WIDGET_ID,
    (current) => {
      if (current.columns.some((c) => c.idx === idx)) return current;
      const columns = [
        ...current.columns,
        { idx, model, status: 'running' as const, responseText: '' },
      ].sort((a, b) => a.idx - b.idx);
      return { ...current, columns };
    },
  );
}

/**
 * Rewrite one panel column's model-streamed text with `transform`. The caller
 * owns the transform so this module stays free of chart-markup knowledge.
 */
export function mapPanelColumnText(
  content: string,
  idx: number,
  transform: (text: string) => string,
): string {
  return updateWidget<PanelPayload>(
    content,
    'panel',
    PANEL_WIDGET_ID,
    (current) => ({
      ...current,
      columns: current.columns.map((c) =>
        c.idx === idx
          ? { ...c, responseText: transform(c.responseText ?? '') }
          : c,
      ),
    }),
  );
}

/** Append a structured chart placement inside a panel executor column. */
export function appendPanelColumnChart(
  content: string,
  idx: number,
  payload: ChartPayload,
): string {
  return updateWidget<PanelPayload>(
    ensurePanelWidget(content),
    'panel',
    PANEL_WIDGET_ID,
    (current) => {
      let columns = current.columns;
      if (!columns.some((c) => c.idx === idx)) {
        columns = [
          ...columns,
          {
            idx,
            model: `Model ${idx + 1}`,
            status: 'running' as const,
            responseText: '',
          },
        ].sort((a, b) => a.idx - b.idx);
      }
      return {
        ...current,
        columns: columns.map((c) =>
          c.idx === idx
            ? {
                ...c,
                responseText: appendChartWidget(c.responseText ?? '', payload),
              }
            : c,
        ),
      };
    },
  );
}

/** Set a panel executor column's terminal status, creating the column if it doesn't exist yet. */
export function setPanelColumnStatus(
  content: string,
  idx: number,
  status: 'success' | 'error',
  opts?: {
    sourceCount?: number;
    tokens?: number;
    error?: string;
    model?: string;
  },
): string {
  return updateWidget<PanelPayload>(
    ensurePanelWidget(content),
    'panel',
    PANEL_WIDGET_ID,
    (current) => {
      let columns = current.columns;
      if (!columns.some((c) => c.idx === idx)) {
        columns = [
          ...columns,
          {
            idx,
            model: opts?.model ?? `Model ${idx + 1}`,
            status,
            responseText: '',
          },
        ].sort((a, b) => a.idx - b.idx);
      }
      columns = columns.map((c) =>
        c.idx === idx
          ? {
              ...c,
              status,
              ...(opts?.sourceCount !== undefined && {
                sourceCount: opts.sourceCount,
              }),
              ...(opts?.tokens !== undefined && { tokens: opts.tokens }),
              ...(opts?.error && { error: opts.error }),
            }
          : c,
      );
      return { ...current, columns };
    },
  );
}

/**
 * Add or refresh an artifact's card. A message gets one card per artifact no
 * matter how many times the agent edits it during the turn, so repeated saves
 * bump the existing card's version rather than stacking new ones. Shared by
 * both writers (the live client reducer and the persisted server copy) so the
 * two stay byte-identical.
 */
export function upsertArtifactWidget(
  content: string,
  payload: ArtifactPayload,
): string {
  return findWidget<ArtifactPayload>(content, 'artifact', payload.id)
    ? updateWidget<ArtifactPayload>(content, 'artifact', payload.id, payload)
    : appendWidget<ArtifactPayload>(content, 'artifact', payload);
}

/** Remove `yaawc:*` widget fences — all, or one kind — from `content`. */
export function stripWidgets(content: string, kind?: WidgetKind): string {
  const fence = kind ? '```yaawc:' + kind + '\\n[^\\n]*\\n```' : WIDGET_FENCE;
  return content.replace(new RegExp(fence + '\\n?', 'g'), '');
}

/** Split `content` around its first `kind` widget that `matches`, if any. */
export function splitAtWidget<T extends WithId>(
  content: string,
  kind: WidgetKind,
  matches: (payload: T) => boolean,
): { before: string; after: string } | null {
  for (const match of content.matchAll(fenceRegex(kind))) {
    const [payload] = listWidgets<T>(match[0], kind);
    if (payload && matches(payload)) {
      return {
        before: content.slice(0, match.index),
        after: content.slice(match.index + match[0].length).trimStart(),
      };
    }
  }
  return null;
}

/**
 * Split content at its steer envelopes, in order, so history replay can place
 * each steer as a user turn where the agent received it.
 */
export function splitAtSteers(
  content: string,
): Array<{ kind: 'text'; text: string } | { kind: 'steer'; content: string }> {
  const parts: Array<
    { kind: 'text'; text: string } | { kind: 'steer'; content: string }
  > = [];
  const re = fenceRegex('steer');
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content))) {
    let steer: Partial<SteerPayload> | null = null;
    try {
      steer = JSON.parse(match[1]) as Partial<SteerPayload>;
    } catch {
      // malformed fence body — keep it in the surrounding text
    }
    if (typeof steer?.content !== 'string') continue;
    parts.push({ kind: 'text', text: content.slice(last, match.index) });
    parts.push({ kind: 'steer', content: steer.content });
    last = match.index + match[0].length;
  }
  parts.push({ kind: 'text', text: content.slice(last) });
  return parts;
}

// NUL-delimited, and model text has NUL stripped (appendModelText), so a model
// cannot type a placeholder that unmasks into a copy of a real widget.
const MASK = (i: number) => `\0${i}\0`;
const MASK_RE = /\0(\d+)\0/g;

/**
 * Replace every envelope with an inert single-line placeholder, returning the
 * removed fences for {@link unmaskWidgets}.
 *
 * A payload is verbatim model text inside one line of JSON, so it can contain
 * anything markdown preprocessing looks for — `<Chart .../>`, `<think>`, a
 * legacy `<ToolCall>` tag. Rewriting inside a payload (say, padding a match
 * with blank lines) destroys the one-line invariant the fence depends on and
 * the whole widget stops parsing. Preprocessors mask first and restore last, so
 * envelopes stay opaque.
 */
export function maskWidgets(content: string): {
  text: string;
  fences: string[];
} {
  const fences: string[] = [];
  const text = content.replace(new RegExp(WIDGET_FENCE, 'g'), (fence) => {
    fences.push(fence);
    return MASK(fences.length - 1);
  });
  return { text, fences };
}

/** Restore the fences removed by {@link maskWidgets}. */
export function unmaskWidgets(text: string, fences: string[]): string {
  if (fences.length === 0) return text;
  return text.replace(MASK_RE, (m, i: string) => fences[Number(i)] ?? m);
}

/** Rewrite `content` with `fn`, leaving widget envelopes untouched. */
export function mapOutsideWidgets(
  content: string,
  fn: (text: string) => string,
): string {
  const { text, fences } = maskWidgets(content);
  return unmaskWidgets(fn(text), fences);
}

// A whole fence run: the lookbehinds keep matching linear in a long run.
const FENCE_RUN = '(?<!`)`{3,}|(?<!~)~{3,}';
const SPOOFED_FENCE = new RegExp(`(${FENCE_RUN})[^\\S\\n]*yaawc:`, 'gi');
// Markdown decodes entities and backslash escapes in an info string's first
// word (the language), so `yaawc&#58;` and `yaawc\:` would spell `yaawc:`.
const ENCODED_INFO = new RegExp(
  `((?:${FENCE_RUN})[^\\S\\n]*)([^\\s\`~]*[&\\\\][^\\s\`~]*)`,
  'g',
);

/**
 * Make model-streamed text unable to spell a widget: drop the `yaawc:` of any
 * fence info string — all legitimate envelopes are writer-appended, never
 * model tokens — and any `&` or `\` in an info string's language. Leaves
 * mask placeholders alone, so it can run on masked text. Unanchored, so indentation, list and
 * blockquote containers, tildes, and 4+ backticks are all covered; repeated
 * because one removal can expose another, e.g. `yaawc\:` or two fence runs
 * butted together. Deleting only those characters keeps the result the same
 * however the text is chunked.
 */
export function neutralizeSpoofedFences(text: string): string {
  let out = text;
  for (let prev = ''; prev !== out;) {
    prev = out;
    out = out
      .replace(SPOOFED_FENCE, '$1')
      .replace(
        ENCODED_INFO,
        (_, fence: string, word: string) => fence + word.replace(/[&\\]/g, ''),
      );
  }
  return out;
}

/**
 * Rewrite any still-"running" tool/subagent widgets to a terminal
 * state. On cancel the run is over, so nothing should keep spinning;
 * without this a cancelled chat renders frozen spinners for the in-flight tool.
 * Handles both the current fenced-JSON format and legacy `status="running"`
 * attribute markup (old messages, no data migration).
 */
export function scrubRunningToolMarkup(content: string): string {
  return content
    .replace(/"status":"running"/g, '"status":"error"')
    .replace(/status="running"/g, 'status="error"');
}
