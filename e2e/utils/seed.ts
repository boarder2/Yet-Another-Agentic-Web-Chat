import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect, type APIRequestContext } from '@playwright/test';
import type { WidgetConfig, WidgetView } from '../../src/lib/types/widget';
import type { WorkspaceModelOverride } from '../../src/lib/workspaces/types';
import { appendWidget } from '../../src/lib/widgets/envelope';
import { uid, uniq, baseURL } from './helpers';
import { streamChatUntil, collectSseEvents, type ChatEvent } from './sse';

// Not DATA_DIR: e2e runs set that to a build-only directory.
const E2E_DATA_DIR = path.resolve(process.env.E2E_DATA_DIR ?? 'e2e/.test-data');
const E2E_DB_PATH = path.join(E2E_DATA_DIR, 'db.sqlite');
const E2E_UPLOADS_DIR = path.join(E2E_DATA_DIR, 'uploads');

/** Overwrite a paused chat's durable config for invalid-snapshot transport tests. */
export function overwriteActiveRunConfigSnapshot(
  chatId: string,
  snapshot: unknown,
): void {
  const db = new Database(E2E_DB_PATH);
  try {
    db.pragma('busy_timeout = 5000');
    const result = db
      .prepare('UPDATE chats SET active_run_config_snapshot = ? WHERE id = ?')
      .run(JSON.stringify(snapshot), chatId);
    if (result.changes !== 1) {
      throw new Error(
        `overwriteActiveRunConfigSnapshot: chat ${chatId} was not found`,
      );
    }
  } finally {
    db.close();
  }
}

async function postJson(
  request: APIRequestContext,
  url: string,
  body: Record<string, unknown>,
  okStatus = 200,
): Promise<unknown> {
  const res = await request.post(url, { data: body });
  if (res.status() !== okStatus) {
    const text = await res.text();
    throw new Error(
      `POST ${url} returned ${res.status()}: ${text.slice(0, 500)}`,
    );
  }
  return res.json();
}

const WIDGET_DEFAULTS = {
  widgetType: 'llm',
  title: 'Seeded widget',
  sources: [],
  prompt: 'test',
  provider: 'test',
  model: 'test-direct',
  refreshFrequency: 60,
  refreshUnit: 'minutes',
};

/**
 * Replaces every dashboard and home widget, so only `serial` specs may use it;
 * `[]` clears the boards. Seeded output is expired: a board showing the widget
 * runs it again unless `refreshWidget` ran first.
 */
export async function seedWidgets(
  request: APIRequestContext,
  widgets: Array<Partial<WidgetConfig> & Record<string, unknown>>,
): Promise<WidgetView[]> {
  const res = await request.put('/api/dashboard/widgets', {
    data: { widgets: widgets.map((w) => ({ ...WIDGET_DEFAULTS, ...w })) },
  });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).widgets;
}

export async function listWidgets(
  request: APIRequestContext,
): Promise<WidgetView[]> {
  const res = await request.get('/api/dashboard/widgets');
  expect(res.status()).toBe(200);
  return (await res.json()).widgets;
}

/** Runs a widget on the server and returns it with its new output. */
export async function refreshWidget(
  request: APIRequestContext,
  id: string,
  options: { force?: boolean } = {},
): Promise<WidgetView> {
  const body = await postJson(
    request,
    `/api/dashboard/widgets/${id}/refresh`,
    options,
  );
  return (body as { widget: WidgetView }).widget;
}

export async function seedWorkspace(
  request: APIRequestContext,
  overrides?: Partial<{
    name: string;
    description: string;
    modelOverride: WorkspaceModelOverride | null;
    autoAcceptFileEdits: 0 | 1;
    instructions: string;
  }>,
): Promise<string> {
  const body = await postJson(request, '/api/workspaces', {
    name: overrides?.name ?? uniq('ws'),
    ...(overrides?.description !== undefined
      ? { description: overrides.description }
      : {}),
    ...(overrides?.instructions !== undefined
      ? { instructions: overrides.instructions }
      : {}),
    ...(overrides?.modelOverride !== undefined
      ? { modelOverride: overrides.modelOverride }
      : {}),
    ...(overrides?.autoAcceptFileEdits !== undefined
      ? { autoAcceptFileEdits: overrides.autoAcceptFileEdits }
      : {}),
  });
  return (body as { workspace: { id: string } }).workspace.id;
}

export async function seedChat(
  request: APIRequestContext,
  overrides?: Partial<{
    chatId: string;
    content: string;
    focusMode: string;
    workspaceId: string;
    /** Test model name, e.g. `test-long` for an answer taller than a viewport. */
    chatModel: string;
  }>,
): Promise<string> {
  const chatId = overrides?.chatId ?? uid();
  const messageId = uid();
  const res = await request.post('/api/chat', {
    data: {
      message: {
        messageId,
        chatId,
        content: overrides?.content ?? 'Hello',
      },
      focusMode: overrides?.focusMode ?? 'webSearch',
      files: [],
      chatModel: {
        provider: 'test',
        name: overrides?.chatModel ?? 'test-direct',
      },
      systemModel: { provider: 'test', name: 'test-direct' },
      selectedSystemPromptIds: [],
      workspaceId: overrides?.workspaceId ?? null,
    },
  });
  if (!res.ok()) {
    const text = await res.text();
    throw new Error(
      `POST /api/chat returned ${res.status()}: ${text.slice(0, 500)}`,
    );
  }
  // Chat is created as a side-effect; the response is an SSE stream.
  // Consume it so the connection is released.
  await res.body();
  return chatId;
}

/**
 * Seed a completed chat, then replace its assistant response with two widget
 * envelopes so the browser can exercise the ToolCall disclosure and PDF link
 * without adding a production-only model variant.
 */
export async function seedExpandableToolChat(
  request: APIRequestContext,
): Promise<{ chatId: string; sourceMessageId: number; pdfUrl: string }> {
  const chatId = await seedChat(request, {
    content: 'Tool call disclosure fixture',
  });
  const pdfUrl = 'https://example.com/deterministic-report.pdf';
  const db = new Database(E2E_DB_PATH);
  try {
    const source = db
      .prepare(
        "SELECT id FROM messages WHERE chatId = ? AND type = 'user' ORDER BY id ASC LIMIT 1",
      )
      .get(chatId) as { id: number } | undefined;
    const assistant = db
      .prepare(
        "SELECT id FROM messages WHERE chatId = ? AND type = 'assistant' ORDER BY id DESC LIMIT 1",
      )
      .get(chatId) as { id: number } | undefined;
    if (!source || !assistant) {
      throw new Error(
        'seedExpandableToolChat: expected user and assistant rows',
      );
    }

    let content = appendWidget('', 'tool_call', {
      id: 'e2e-get-message-call',
      type: 'get_message',
      status: 'running',
      query: String(source.id),
    });
    content = appendWidget(content, 'tool_call', {
      id: 'e2e-pdf-call',
      type: 'pdf_loader',
      status: 'running',
      url: pdfUrl,
    });
    db.prepare(
      'UPDATE messages SET content = ?, sanitized_content = ? WHERE id = ?',
    ).run(content, '', assistant.id);

    return { chatId, sourceMessageId: source.id, pdfUrl };
  } finally {
    db.close();
  }
}

/**
 * Seed a completed historical chat whose assistant message contains normal
 * Markdown plus writer-owned panel/subagent envelopes. The fixture keeps the
 * LaTeX source in the database so the browser exercises the render-time path.
 */
export async function seedFormulaChat(
  request: APIRequestContext,
): Promise<{ chatId: string; content: string }> {
  const chatId = await seedChat(request, {
    content: 'User-authored formula: $u+1$.',
  });
  const content = [
    'Formula fixture: inline $x^2$ and \\(y + 1\\).',
    '',
    '$$',
    '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}',
    '$$',
    '',
    '\\[',
    '\\int_0^1 x^2\\,dx = \\frac{1}{3}',
    '\\]',
    '',
    'Visible label [result $q$](https://example.test/$destination$).',
    'Valid amount: $20$.',
    'Currency remains literal: $20 and $30.',
    'Bold currency remains formatted: **$5.62/gallon**.',
    '',
    '| Region | Avg. regular gasoline ($/gal) |',
    '|---|---|',
    '| **United States** | **$4.085** |',
    '| **West Coast** | $5.147 |',
    '',
    'Inline code: `$not-a-formula$`.',
    '',
    '```text',
    '$fenced-formula$',
    '```',
    '',
    'Invalid: $\\frac{1$.',
    'Unsupported: $\\href{https://example.test}{unsafe}$.',
    '',
    '$$',
    'x_1+x_2+x_3+x_4+x_5+x_6+x_7+x_8+x_9+x_{10}+x_{11}+x_{12}+x_{13}+x_{14}+x_{15}+x_{16}+x_{17}+x_{18}+x_{19}+x_{20}',
    '$$',
  ].join('\n');

  let renderedContent = content;
  renderedContent = appendWidget(renderedContent, 'panel', {
    id: 'formula-panel',
    columns: [
      {
        idx: 0,
        model: 'formula-panel-model',
        status: 'success',
        responseText: ['Panel inline $a^2$.', '', '$$\\frac{a}{b}$$'].join(
          '\n',
        ),
      },
    ],
  });
  renderedContent = appendWidget(renderedContent, 'subagent', {
    id: 'formula-subagent',
    name: 'Deep Research',
    task: 'Formula rendering fixture',
    status: 'success',
    toolCalls: [],
    summary: [
      'Subagent inline \\(b^2\\).',
      '',
      '\\[',
      '\\sum_{j=1}^{m} j',
      '\\]',
      '',
      'Code `$subagent-code$`.',
    ].join('\n'),
  });

  setAnswerContent(chatId, renderedContent);

  return { chatId, content: renderedContent };
}

/** Overwrite a seeded chat's latest answer, e.g. with writer-owned envelopes. */
export function setAnswerContent(chatId: string, content: string): void {
  const sqlite = new Database(E2E_DB_PATH);
  try {
    const assistant = sqlite
      .prepare(
        "SELECT id FROM messages WHERE chatId = ? AND type = 'assistant' ORDER BY id DESC LIMIT 1",
      )
      .get(chatId) as { id: number } | undefined;
    if (!assistant) {
      throw new Error('setAnswerContent: expected assistant row');
    }
    sqlite
      .prepare(
        'UPDATE messages SET content = ?, sanitized_content = ? WHERE id = ?',
      )
      .run(content, '', assistant.id);
  } finally {
    sqlite.close();
  }
}

export interface SeededGeneratedImage {
  id: string;
  chatId: string;
  workspaceId: string | null;
  assistantMessageId: string;
  prompt: string;
  mimeType: string;
  extension: string;
  createdAt: Date;
}

/**
 * Seed the durable generated-image row and blob used by history API tests.
 * The image-generation tool is provider-backed, so this fixture writes the
 * same metadata/blob contract directly after creating its owning chat through
 * the API. User uploads deliberately use a separate route and never call this.
 */
export async function seedGeneratedImage(
  request: APIRequestContext,
  overrides?: Partial<{
    chatId: string;
    workspaceId: string | null;
    prompt: string;
    assistantMessageId: string;
    mimeType: string;
    extension: string;
    createdAt: Date;
  }>,
): Promise<SeededGeneratedImage> {
  const workspaceId = overrides?.workspaceId ?? null;
  const chatId =
    overrides?.chatId ??
    (await seedChat(request, {
      content: overrides?.prompt ?? 'Generated image history fixture',
      ...(workspaceId ? { workspaceId } : {}),
    }));
  const prompt = overrides?.prompt ?? 'Generated image history fixture';
  const mimeType = overrides?.mimeType ?? 'image/png';
  const extension = overrides?.extension ?? 'png';
  const assistantMessageId = overrides?.assistantMessageId ?? uid();
  const createdAt = overrides?.createdAt ?? new Date();
  // Drizzle's SQLite timestamp mode stores Unix seconds, so mirror the
  // production representation when this fixture writes directly to the test DB.
  const persistedCreatedAt = new Date(
    Math.floor(createdAt.getTime() / 1000) * 1000,
  );
  const id = crypto.randomBytes(16).toString('hex');

  fs.mkdirSync(E2E_UPLOADS_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(E2E_UPLOADS_DIR, `${id}.${extension}`),
    Buffer.from('deterministic generated image bytes'),
  );

  const sqlite = new Database(E2E_DB_PATH);
  try {
    sqlite.pragma('busy_timeout = 5000');
    sqlite
      .prepare(
        `INSERT INTO generated_images
          (id, extension, mime_type, prompt, assistant_message_id, chat_id, workspace_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        extension,
        mimeType,
        prompt,
        assistantMessageId,
        chatId,
        workspaceId,
        persistedCreatedAt.getTime() / 1000,
      );
  } finally {
    sqlite.close();
  }

  return {
    id,
    chatId,
    workspaceId,
    assistantMessageId,
    prompt,
    mimeType,
    extension,
    createdAt: persistedCreatedAt,
  };
}

/**
 * A real 1600×1200 PNG committed as base64 (349 bytes, 1-bit palette).
 * Zoom specs need an image whose natural size exceeds the viewport, because the
 * viewer hides its zoom group when actual size is no zoom at all (maxZoom 1) —
 * which is the case for `seedLegacyImage`'s non-image bytes and for the
 * 1×1 image-generation fixture alike.
 */
const ZOOMABLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAABkAAAASwAQMAAACZzxTUAAAAA1BMVEUlY+vg9LpFAAAACXBIWXMAAAPoAAAD6AG1e1JrAAABAElEQVR42u3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/BuuXQABlqDdSgAAAABJRU5ErkJggg==';

/**
 * Upload a real PNG of known dimensions through the image-upload route, so the
 * returned URL resolves through the same path a user upload would.
 */
export async function seedZoomableImage(
  request: APIRequestContext,
): Promise<{ imageId: string; imageUrl: string }> {
  const res = await request.post('/api/uploads/images', {
    multipart: {
      images: {
        name: `${uniq('zoomable')}.png`,
        mimeType: 'image/png',
        buffer: Buffer.from(ZOOMABLE_PNG_BASE64, 'base64'),
      },
    },
  });
  expect(res.status()).toBe(200);
  const [{ imageId }] = (await res.json()).images;
  return { imageId, imageUrl: `/api/uploads/images/${imageId}` };
}

/** Seed an uploads/ image with no generated_images row, representing a legacy file. */
export function seedLegacyImage(
  extension: 'png' | 'jpg' | 'gif' | 'webp' = 'png',
): { imageId: string; extension: string; imageUrl: string } {
  const imageId = crypto.randomBytes(16).toString('hex');
  fs.mkdirSync(E2E_UPLOADS_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(E2E_UPLOADS_DIR, `${imageId}.${extension}`),
    Buffer.from('legacy generated image bytes'),
  );
  return {
    imageId,
    extension,
    imageUrl: `/api/uploads/images/${imageId}`,
  };
}

/**
 * Seed a workspace + file, then run a `test-tool` chat (`localResearch`) that
 * triggers a real `file_search` tool call against that file. Produces a chat
 * whose assistant message carries a `yaawc:tool_call` widget envelope and
 * whose file_search results land only in a `system`-role persisted-tool-context
 * row — deterministic execution-only content for sanitization/history-search specs.
 */
export async function seedToolChat(
  request: APIRequestContext,
  overrides?: Partial<{
    chatId: string;
    promptContent: string;
    fileContent: string;
    workspaceId: string;
    /** Test model name, e.g. `test-tool-long` for a tool call + a tall answer. */
    chatModel: string;
  }>,
): Promise<{ chatId: string; workspaceId: string }> {
  const workspaceId =
    overrides?.workspaceId ??
    (await seedWorkspace(request, { name: uniq('tool-chat-ws') }));
  await seedWorkspaceFile(request, workspaceId, {
    name: `${uniq('doc')}.txt`,
    content: overrides?.fileContent ?? 'default deterministic document content',
  });

  const chatId = overrides?.chatId ?? uid();
  const messageId = uid();
  const res = await request.post('/api/chat', {
    data: {
      message: {
        messageId,
        chatId,
        content: overrides?.promptContent ?? 'Tell me about the document',
      },
      focusMode: 'localResearch',
      files: [],
      chatModel: {
        provider: 'test',
        name: overrides?.chatModel ?? 'test-tool',
      },
      systemModel: { provider: 'test', name: 'test-tool' },
      selectedSystemPromptIds: [],
      workspaceId,
    },
  });
  if (!res.ok()) {
    const text = await res.text();
    throw new Error(
      `POST /api/chat returned ${res.status()}: ${text.slice(0, 500)}`,
    );
  }
  // Chat is created as a side-effect; the response is an SSE stream.
  // Consume it so the connection is released.
  await res.body();
  return { chatId, workspaceId };
}

export async function seedMemory(
  request: APIRequestContext,
  overrides?: Partial<{ content: string; workspaceId: string }>,
): Promise<string> {
  const body = await postJson(
    request,
    '/api/memories',
    {
      content: overrides?.content ?? uniq('memory'),
      ...(overrides?.workspaceId ? { workspaceId: overrides.workspaceId } : {}),
    },
    201,
  );
  return (body as { id: string }).id;
}

export async function seedSkill(
  request: APIRequestContext,
  overrides?: Partial<{
    name: string;
    description: string;
    content: string;
    workspaceId: string | null;
  }>,
): Promise<string> {
  const name = overrides?.name ?? uniq('skill');
  const body = await postJson(
    request,
    '/api/skills',
    {
      name,
      description: overrides?.description ?? `Test skill ${name}`,
      content: overrides?.content ?? `# ${name}\n\nTest skill content.`,
      workspaceId: overrides?.workspaceId ?? null,
    },
    201,
  );
  return (body as { id: string }).id;
}

export async function seedSystemPrompt(
  request: APIRequestContext,
  overrides?: Partial<{ name: string; content: string; type: string }>,
): Promise<string> {
  const name = overrides?.name ?? uniq('sp');
  const body = await postJson(
    request,
    '/api/system-prompts',
    {
      name,
      content: overrides?.content ?? `You are ${name}.`,
      type: overrides?.type ?? 'persona',
    },
    201,
  );
  return (body as { id: string }).id;
}

export async function seedWorkflow(
  request: APIRequestContext,
  overrides?: Partial<{
    name: string;
    prompt: string;
    description: string;
    icon: string;
    focusMode: string;
    chatModel: string;
  }>,
): Promise<string> {
  const body = await postJson(
    request,
    '/api/workflows',
    {
      name: overrides?.name ?? uniq('workflow'),
      prompt: overrides?.prompt ?? 'Say hello',
      ...(overrides?.description !== undefined
        ? { description: overrides.description }
        : {}),
      ...(overrides?.icon !== undefined ? { icon: overrides.icon } : {}),
      ...(overrides?.focusMode !== undefined
        ? { focusMode: overrides.focusMode }
        : {}),
      chatModel: {
        provider: 'test',
        name: overrides?.chatModel ?? 'test-direct',
      },
    },
    201,
  );
  return (body as { id: string }).id;
}

export async function seedSchedule(
  request: APIRequestContext,
  workflowId: string,
  overrides?: Partial<{
    label: string;
    cronExpression: string;
    inputValues: Record<string, string | string[]>;
  }>,
): Promise<string> {
  const body = await postJson(
    request,
    `/api/workflows/${workflowId}/schedules`,
    {
      label: overrides?.label ?? uniq('schedule'),
      cronExpression: overrides?.cronExpression ?? '0 0 1 1 *',
      inputValues: overrides?.inputValues ?? {},
    },
    201,
  );
  return (body as { id: string }).id;
}

export async function seedWorkspaceFile(
  request: APIRequestContext,
  workspaceId: string,
  overrides?: Partial<{ name: string; content: string; mime: string }>,
): Promise<string> {
  const name = overrides?.name ?? `${uniq('file')}.txt`;
  const body = await postJson(request, `/api/workspaces/${workspaceId}/files`, {
    name,
    content: overrides?.content ?? 'test file content',
    mime: overrides?.mime ?? 'text/plain',
  });
  return (body as { file: { id: string } }).file.id;
}

/** Current version stamp of a workspace file — the CAS token every write needs. */
export async function fileSha(
  request: APIRequestContext,
  workspaceId: string,
  fileId: string,
): Promise<string> {
  const res = await request.get(
    `/api/workspaces/${workspaceId}/files/${fileId}`,
  );
  const body = (await res.json()) as { file: { sha256: string } };
  return body.file.sha256;
}

export interface AwaitingApproval {
  chatId: string;
  messageId: string;
  approvalId: string;
  question: string;
  events: ChatEvent[];
}

/**
 * Start a chat run with the `test-ask-user` model and stop reading its SSE
 * stream as soon as it pauses at the ask_user interrupt (awaiting_user).
 * Uses a raw fetch under the hood (see streamChatUntil) since the run's
 * connection stays open indefinitely once paused — the `request` fixture
 * would hang waiting for the body to close.
 */
export async function seedAwaitingApproval(
  overrides?: Partial<{
    chatId: string;
    messageId: string;
    content: string;
    focusMode: string;
  }>,
): Promise<AwaitingApproval> {
  const chatId = overrides?.chatId ?? uid();
  const messageId = overrides?.messageId ?? uid();
  const events = await streamChatUntil(
    baseURL(),
    {
      message: {
        messageId,
        chatId,
        content: overrides?.content ?? 'ask-user test',
      },
      focusMode: overrides?.focusMode ?? 'chat',
      files: [],
      chatModel: { provider: 'test', name: 'test-ask-user' },
      systemModel: { provider: 'test', name: 'test-ask-user' },
      selectedSystemPromptIds: [],
      workspaceId: null,
    },
    (evts) => evts.some((e) => e.type === 'ask_user_pending'),
  );
  const pending = events.find((e) => e.type === 'ask_user_pending');
  if (!pending) {
    throw new Error('ask_user_pending event never arrived');
  }
  const data = pending.data as Record<string, unknown>;
  return {
    chatId,
    messageId,
    approvalId: data.approvalId as string,
    question: data.question as string,
    events,
  };
}

/**
 * Start a workspace-edit run with the `test-workspace-edit` model and stop
 * reading its SSE stream once it pauses at the edit-approval interrupt. Leaves
 * the run parked there, so a spec can set up UI state and only then resolve the
 * approval via `runs/resume` — no wall-clock racing against the agent.
 */
export async function seedAwaitingWorkspaceEdit(
  workspaceId: string,
  edit: { file: string; oldString: string; newString: string },
): Promise<AwaitingApproval> {
  const chatId = uid();
  const messageId = uid();
  const events = await streamChatUntil(
    baseURL(),
    {
      message: {
        messageId,
        chatId,
        // The test model reads its tool-call args straight out of the prompt.
        content: `${edit.file}|${edit.oldString}|${edit.newString}`,
      },
      focusMode: 'webSearch',
      files: [],
      chatModel: { provider: 'test', name: 'test-workspace-edit' },
      systemModel: { provider: 'test', name: 'test-workspace-edit' },
      selectedSystemPromptIds: [],
      workspaceId,
    },
    (evts) => evts.some((e) => e.type === 'workspace_edit_pending'),
  );
  const pending = events.find((e) => e.type === 'workspace_edit_pending');
  if (!pending) {
    throw new Error('workspace_edit_pending event never arrived');
  }
  const data = pending.data as Record<string, unknown>;
  return {
    chatId,
    messageId,
    approvalId: data.approvalId as string,
    question: '',
    events,
  };
}

/**
 * Start a skill-edit run with the `test-skill-edit` model and park it at the
 * approval interrupt, so a spec can inspect what the approval panel offers
 * before deciding. Omitted fields are left out of the tool call, which is how
 * a spec scripts a scope-only move (or a proposal that changes nothing).
 */
export async function seedAwaitingSkillEdit(
  edit: {
    name: string;
    scope?: 'global' | 'workspace';
    newScope?: 'global' | 'workspace';
    content?: string;
    disableModelInvocation?: boolean;
  },
  workspaceId?: string,
): Promise<AwaitingApproval> {
  const chatId = uid();
  const messageId = uid();
  const events = await streamChatUntil(
    baseURL(),
    {
      message: {
        messageId,
        chatId,
        // The test model reads its tool-call args straight out of the prompt.
        content: [
          edit.name,
          edit.scope ?? '',
          edit.newScope ?? '',
          edit.content ?? '',
          edit.disableModelInvocation === undefined
            ? ''
            : String(edit.disableModelInvocation),
        ].join('|'),
      },
      focusMode: 'webSearch',
      files: [],
      chatModel: { provider: 'test', name: 'test-skill-edit' },
      systemModel: { provider: 'test', name: 'test-skill-edit' },
      selectedSystemPromptIds: [],
      ...(workspaceId && { workspaceId }),
    },
    (evts) => evts.some((e) => e.type === 'skill_edit_pending'),
  );
  const pending = events.find((e) => e.type === 'skill_edit_pending');
  if (!pending) {
    throw new Error('skill_edit_pending event never arrived');
  }
  const data = pending.data as Record<string, unknown>;
  return {
    chatId,
    messageId,
    approvalId: data.approvalId as string,
    question: '',
    events,
  };
}

/**
 * Cancel a run and poll until its terminal state is persisted. Tests that
 * seed an awaiting-approval run but resolve it some other way (e.g. via
 * `runs/resume`) don't need this; tests that only inspect the paused state
 * must call this before finishing so no unresolved approval or active run
 * leaks into other specs (`api/approvals.spec.ts`'s empty-array checks in
 * particular assert against ALL pending approvals, unscoped).
 */
export async function cancelAwaitingRun(
  request: APIRequestContext,
  params: { messageId: string; chatId: string },
): Promise<void> {
  await request.post('/api/chat/cancel', {
    data: { messageId: params.messageId },
  });
  await expect
    .poll(
      async () => {
        const res = await request.get(`/api/chats/${params.chatId}`);
        const body = (await res.json()) as {
          chat: { lastRunStatus: string | null };
        };
        return body.chat.lastRunStatus;
      },
      { timeout: 5000 },
    )
    .toBe('cancelled');
}

/**
 * Seed a workflow + one schedule, fire the schedule immediately, and return the
 * resulting scheduled-run chat ID (carries `scheduleId`).
 */
export async function seedScheduledChat(
  request: APIRequestContext,
  overrides?: Partial<{
    taskName: string;
    prompt: string;
    focusMode: string;
  }>,
): Promise<string> {
  const workflowId = await seedWorkflow(request, {
    name: overrides?.taskName,
    prompt: overrides?.prompt,
    focusMode: overrides?.focusMode,
  });
  const scheduleId = await seedSchedule(request, workflowId, {
    label: overrides?.taskName,
  });
  const body = await postJson(request, `/api/schedules/${scheduleId}/run`, {});
  return (body as { chatId: string }).chatId;
}

export interface SeededArtifact {
  chatId: string;
  artifactId: string;
  messageId: string;
}

/**
 * Run one deterministic image-generation turn. The test-image model invokes
 * image_generation once, then answers with its fixed text after the tool
 * result, so callers can assert both the tool/UI stream and persisted history.
 */
export async function runImageGenerationTurn(
  request: APIRequestContext,
  prompt: string,
  overrides?: Partial<{
    chatId: string;
    messageId: string;
    workspaceId: string;
    isPrivate: boolean;
  }>,
): Promise<{ chatId: string; messageId: string; events: ChatEvent[] }> {
  const chatId = overrides?.chatId ?? uid();
  const messageId = overrides?.messageId ?? uid();
  const res = await request.post('/api/chat', {
    data: {
      message: { messageId, chatId, content: prompt },
      focusMode: 'chat',
      files: [],
      chatModel: { provider: 'test', name: 'test-image' },
      systemModel: { provider: 'test', name: 'test-direct' },
      selectedSystemPromptIds: [],
      ...(overrides?.isPrivate ? { isPrivate: true } : {}),
      ...(overrides?.workspaceId ? { workspaceId: overrides.workspaceId } : {}),
    },
  });
  if (!res.ok()) {
    const text = await res.text();
    throw new Error(
      `POST /api/chat returned ${res.status()}: ${text.slice(0, 500)}`,
    );
  }
  return { chatId, messageId, events: await collectSseEvents(res) };
}

/**
 * Run one artifact-tool turn against the mocked provider. The scripted models
 * read their arguments from the prompt: `test-artifact` takes `title|content`,
 * `test-artifact-edit` takes `artifactId|oldStr|newStr`, `test-artifact-read`
 * takes `artifactId`, and `test-artifact-multi` takes `title|oldStr|newStr`
 * (creating, then editing what it just created).
 */
export async function runArtifactTurn(
  request: APIRequestContext,
  prompt: string,
  overrides?: Partial<{
    chatId: string;
    chatModel: string;
    isPrivate: boolean;
    focusMode: string;
    workspaceId: string;
  }>,
): Promise<{ chatId: string; messageId: string; events: ChatEvent[] }> {
  const chatId = overrides?.chatId ?? uid();
  const messageId = uid();
  const res = await request.post('/api/chat', {
    data: {
      message: { messageId, chatId, content: prompt },
      focusMode: overrides?.focusMode ?? 'webSearch',
      files: [],
      chatModel: {
        provider: 'test',
        name: overrides?.chatModel ?? 'test-artifact',
      },
      systemModel: { provider: 'test', name: 'test-direct' },
      selectedSystemPromptIds: [],
      ...(overrides?.isPrivate ? { isPrivate: true } : {}),
      ...(overrides?.workspaceId ? { workspaceId: overrides.workspaceId } : {}),
    },
  });
  if (!res.ok()) {
    const text = await res.text();
    throw new Error(
      `POST /api/chat returned ${res.status()}: ${text.slice(0, 500)}`,
    );
  }
  const events = await collectSseEvents(res);
  return { chatId, messageId, events };
}

/** Create one artifact via the agent and return its ids. */
export async function seedArtifact(
  request: APIRequestContext,
  overrides?: Partial<{
    chatId: string;
    title: string;
    content: string;
    workspaceId: string;
  }>,
): Promise<SeededArtifact> {
  const title = overrides?.title ?? uniq('Report');
  const content =
    overrides?.content ??
    '<!doctype html><html><head><title>T</title></head><body><h1>Seed</h1></body></html>';
  const { chatId, messageId, events } = await runArtifactTurn(
    request,
    `${title}|${content}`,
    { chatId: overrides?.chatId, workspaceId: overrides?.workspaceId },
  );
  const saved = events.find((e) => e.type === 'artifact_saved');
  if (!saved) {
    throw new Error('No artifact_saved event was emitted for the seeded turn');
  }
  const { artifactId } = saved.data as { artifactId: string };
  return { chatId, artifactId, messageId };
}

/** Open the test DB for a direct fixture write or read; closed after `fn`. */
function withTestDb<T>(fn: (db: Database.Database) => T): T {
  const db = new Database(E2E_DB_PATH);
  try {
    db.pragma('busy_timeout = 5000');
    return fn(db);
  } finally {
    db.close();
  }
}

/** One inbox record for `seedNotifications`, in the store's real shape. */
export interface SeedNotification {
  id?: string;
  kind: 'run_finished' | 'approval_needed' | 'monitor_update';
  title: string;
  body: string;
  chatId?: string;
  monitorId?: string;
  refId?: string;
  /** Epoch milliseconds; defaults to now. */
  createdAt?: number;
  read?: boolean;
}

/**
 * Seed the server-side notification inbox directly — there is no create API.
 * Inserts `notifications` table rows; the store lists them newest-first
 * (`created_at` descending), so defaults stagger each record 1 ms below the
 * previous one to preserve the given order under ties. Returns the record ids
 * in inbox order. Specs must clean up afterwards
 * (`DELETE /api/notifications`): the inbox is shared-DB state.
 */
export function seedNotifications(notifications: SeedNotification[]): string[] {
  const now = Date.now();
  const records = notifications.map((notification, i) => ({
    id: notification.id ?? `notif-${uid()}-${i}`,
    kind: notification.kind,
    title: notification.title,
    body: notification.body,
    chatId: notification.chatId ?? null,
    monitorId: notification.monitorId ?? null,
    refId: notification.refId ?? null,
    createdAt: notification.createdAt ?? now - i,
    read: notification.read ?? false,
  }));
  withTestDb((db) => {
    const insert = db.prepare(
      `INSERT INTO notifications (id, kind, title, body, chat_id, monitor_id, ref_id, created_at, read)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const record of records) {
      insert.run(
        record.id,
        record.kind,
        record.title,
        record.body,
        record.chatId,
        record.monitorId,
        record.refId,
        record.createdAt,
        record.read ? 1 : 0,
      );
    }
  });
  return records.map((record) => record.id);
}

/**
 * Seed one *unresolved* `approval_requests` row directly. Approvals are
 * normally created by a paused run, but the notification A2 filter only needs
 * the row to exist and stay unresolved — specs that test approval-notification
 * visibility without running an agent seed it here and remove it afterwards
 * with `deleteApprovalRequests` (there is no API for approval rows).
 *
 * `chatId` must reference an existing chat: the seed connection enforces FKs
 * (better-sqlite3 enables them by default), so a fabricated chat id fails the
 * insert.
 */
export function seedApprovalRequest(overrides: {
  id?: string;
  chatId: string;
  toolKind?:
    | 'ask_user'
    | 'code_execution'
    | 'workspace_edit'
    | 'workspace_create'
    | 'skill_edit'
    | 'schedule_change'
    | 'monitor_change'
    | 'mcp_tool'
    | 'page_read';
}): string {
  const id = overrides?.id ?? uid();
  withTestDb((db) =>
    db
      .prepare(
        `INSERT INTO approval_requests
           (id, chat_id, message_id, thread_id, tool_call_id, tool_kind, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        overrides.chatId,
        uid(),
        uid(),
        uid(),
        overrides?.toolKind ?? 'ask_user',
        '{}',
        Date.now(),
      ),
  );
  return id;
}

/** Delete approval rows seeded by `seedApprovalRequest`. */
export function deleteApprovalRequests(ids: string[]): void {
  if (ids.length === 0) return;
  withTestDb((db) =>
    db
      .prepare(
        `DELETE FROM approval_requests WHERE id IN (${ids.map(() => '?').join(', ')})`,
      )
      .run(...ids),
  );
}

/**
 * Seed a monitor with its main chat and first revision, written directly like
 * `createMonitor` does, with any chat model (`postMonitor` validates). No cron
 * job is registered for it until a change is applied.
 */
export function seedMonitor(overrides: {
  prompt: string;
  cronExpression: string;
  title?: string;
  timezone?: string;
}): { monitorId: string; chatId: string } {
  const monitorId = uid();
  const chatId = uid();
  const title = overrides.title ?? uniq('monitor');
  const timezone = overrides.timezone ?? 'UTC';
  const seconds = Math.floor(Date.now() / 1000);
  withTestDb((db) =>
    db.transaction(() => {
      db.prepare(
        `INSERT INTO chats (id, title, createdAt, focusMode, monitor_id, monitor_role)
         VALUES (?, ?, ?, 'webSearch', ?, 'main')`,
      ).run(chatId, title, Date.now(), monitorId);
      db.prepare(
        `INSERT INTO monitors (id, chat_id, title, prompt, cron_expression, timezone, chat_model, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        monitorId,
        chatId,
        title,
        overrides.prompt,
        overrides.cronExpression,
        timezone,
        JSON.stringify({ provider: 'test', name: 'test-direct' }),
        seconds,
        seconds,
      );
      db.prepare(
        `INSERT INTO monitor_revisions (id, monitor_id, revision, prompt, cron_expression, timezone, status, actor, source, created_at)
         VALUES (?, ?, 1, ?, ?, ?, 'active', 'user', 'create', ?)`,
      ).run(
        uid(),
        monitorId,
        overrides.prompt,
        overrides.cronExpression,
        timezone,
        seconds,
      );
    })(),
  );
  return { monitorId, chatId };
}

/** Seed a hidden check chat for a monitor, as a check run creates it. */
export function seedMonitorCheckChat(monitorId: string): string {
  const chatId = uid();
  withTestDb((db) =>
    db
      .prepare(
        `INSERT INTO chats (id, title, createdAt, focusMode, monitor_id, monitor_role)
         VALUES (?, 'check', ?, 'webSearch', ?, 'check')`,
      )
      .run(chatId, Date.now(), monitorId),
  );
  return chatId;
}

/** Bump a monitor's revision as a concurrent change would. */
export function bumpMonitorRevision(monitorId: string): void {
  withTestDb((db) =>
    db
      .prepare('UPDATE monitors SET revision = revision + 1 WHERE id = ?')
      .run(monitorId),
  );
}

/** A monitor's current settings and its revision history, oldest first. */
export function readMonitor(monitorId: string) {
  return withTestDb((db) => ({
    ...(db
      .prepare(
        'SELECT prompt, cron_expression AS cronExpression, timezone, status, revision FROM monitors WHERE id = ?',
      )
      .get(monitorId) as {
      prompt: string;
      cronExpression: string;
      timezone: string;
      status: string;
      revision: number;
    }),
    revisions: db
      .prepare(
        'SELECT revision, cron_expression AS cronExpression, status, actor, source, reason FROM monitor_revisions WHERE monitor_id = ? ORDER BY revision',
      )
      .all(monitorId),
  }));
}

/** An ISO time `hours` ahead, on a whole minute, for a scripted one-off check. */
export function oneOffCheckTime(hours = 2): string {
  const at = new Date(Date.now() + hours * 3600_000);
  at.setUTCSeconds(0, 0);
  return at.toISOString();
}

/** A cadence that never fires during a test run (Feb 29 only). */
export const NEVER_CRON = '0 3 29 2 *';

export interface CreatedMonitor {
  monitor: { id: string; chatId: string; revision: number } & Record<
    string,
    unknown
  >;
  check: { checkId: string; status: 'running' | 'skipped' } | null;
}

/**
 * Create a monitor through `POST /api/monitors` on a never-firing cadence,
 * checking with test model `chatModel`. No first check unless asked for.
 */
export async function postMonitor(
  request: APIRequestContext,
  overrides: {
    chatModel?: string;
    title?: string;
    prompt?: string;
    workspaceId?: string;
    runFirstCheck?: boolean;
    oneOffChecks?: boolean;
  } = {},
): Promise<CreatedMonitor> {
  const res = await request.post('/api/monitors', {
    data: {
      title: overrides.title ?? uniq('monitor'),
      prompt: overrides.prompt ?? 'Watch the launch.',
      cron: NEVER_CRON,
      timezone: 'UTC',
      chatModel: {
        provider: 'test',
        name: overrides.chatModel ?? 'test-direct',
      },
      workspaceId: overrides.workspaceId,
      runFirstCheck: overrides.runFirstCheck ?? false,
      oneOffChecks: overrides.oneOffChecks,
    },
  });
  expect(res.status()).toBe(201);
  return (await res.json()) as CreatedMonitor;
}

/** Wait for a monitor check to finish and return its check-log row. */
export async function waitForMonitorCheck(
  request: APIRequestContext,
  monitorId: string,
  checkId: string,
): Promise<Record<string, unknown>> {
  let row: Record<string, unknown> | undefined;
  await expect
    .poll(
      async () => {
        const res = await request.get(`/api/monitors/${monitorId}/checks`);
        const { checks } = (await res.json()) as {
          checks: Record<string, unknown>[];
        };
        row = checks.find((c) => c.id === checkId);
        return row?.status;
      },
      { timeout: 60_000 },
    )
    .not.toBe('running');
  return row!;
}

/** Seed a pending proposal, as a check's `change_monitor` creates one. */
export function seedMonitorProposal(
  monitorId: string,
  changes: Record<string, string>,
  baseRevision = 1,
): string {
  const id = uid();
  withTestDb((db) =>
    db
      .prepare(
        `INSERT INTO monitor_proposals (id, monitor_id, check_id, changes, reason, base_revision, created_at)
         VALUES (?, ?, ?, ?, 'Scripted proposal.', ?, ?)`,
      )
      .run(
        id,
        monitorId,
        uid(),
        JSON.stringify(changes),
        baseRevision,
        Math.floor(Date.now() / 1000),
      ),
  );
  return id;
}

/**
 * Signed browser-extension builds in the test DATA_DIR. Instance-wide, so every
 * spec seeds this same set: the newest is `EXTENSION_RELEASE.version`.
 */
export const EXTENSION_RELEASE = {
  version: '1.2.3',
  xpi: 'signed-xpi-bytes',
  updates: '{"addons":{}}\n',
};

export function seedExtensionReleases(): void {
  const dir = path.join(E2E_DATA_DIR, 'browser-extension');
  fs.mkdirSync(dir, { recursive: true });
  // Rename into place so a concurrent spec's request never reads a partial file.
  const write = (name: string, body: string) => {
    const tmp = path.join(dir, `.${name}.${crypto.randomUUID()}`);
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, path.join(dir, name));
  };
  write('updates.json', EXTENSION_RELEASE.updates);
  write('yaawc-1.1.0.xpi', 'older');
  write(`yaawc-${EXTENSION_RELEASE.version}.xpi`, EXTENSION_RELEASE.xpi);
  write('notes.txt', 'private');
}
