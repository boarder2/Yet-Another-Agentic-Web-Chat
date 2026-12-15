import { z } from 'zod';
import { ToolMessage } from '@langchain/core/messages';
import { Command, interrupt } from '@langchain/langgraph';
import { getFileByName, createFile } from '@/lib/workspaces/files';
import { hasNulByte, validateFilename } from '@/lib/workspaces/paths';
import { getWorkspace } from '@/lib/workspaces/service';
import db from '@/lib/db';
import { workspaceFiles } from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import { emitStreamEvent } from '@/lib/streaming/events';
import { defineTool } from '@/lib/tools/defineTool';
import type { FileToolFamily } from './family';

const CreateFileSchema = z.object({
  file: z
    .string()
    .describe('Name of the file to create (must not already exist).'),
  content: z.string().describe('Text content for the new file.'),
  mime: z
    .string()
    .optional()
    .describe(
      'Optional MIME type (e.g. "text/markdown"). Inferred from extension if omitted.',
    ),
});

const DESCRIPTION: Record<FileToolFamily['prefix'], string> = {
  workspace:
    'Create a new text file in the workspace. ' +
    'The file must not already exist (use `workspace_edit` to modify an existing file). ' +
    'Requires user approval unless auto-accept is enabled.',
  monitor:
    "Create a new text file in this monitor's storage. " +
    'The file must not already exist (use `monitor_edit` to modify an existing file).',
};

export function createFileTool(family: FileToolFamily) {
  const { prefix } = family;
  return defineTool(
    async (input: z.infer<typeof CreateFileSchema>, runtime) => {
      const toolCallId = runtime.toolCallId;
      const { emitter, interactiveSession } = runtime.context;
      const scope = family.scope(runtime.context);
      // Workspace files pass the workspace's approval policy; chat-owned files
      // are always auto-accepted, so they also run headlessly.
      const gated = scope?.kind === 'workspace';

      const err = (code: string, hint: string) =>
        new Command({
          update: {
            messages: [
              new ToolMessage({
                content: JSON.stringify({ error: code, hint }),
                tool_call_id: toolCallId,
              }),
            ],
          },
        });

      if (!scope || !emitter || (gated && !interactiveSession)) {
        return err(
          'interactive_only',
          'Editing requires an interactive session.',
        );
      }

      // 1. Validate filename
      try {
        validateFilename(input.file);
      } catch (e) {
        return err('not_editable', `Invalid filename: ${String(e)}`);
      }

      // 2. NUL-byte sniff
      const bytes = Buffer.from(input.content, 'utf8');
      if (hasNulByte(bytes)) {
        return err('not_editable', 'Content contains binary data.');
      }

      // 3. Line cap
      const lineCount = input.content.split('\n').length;
      if (lineCount > 350) {
        return err(
          'diff_too_large',
          `Create a smaller file or split content across multiple \`${prefix}_edit\` calls after an initial create.`,
        );
      }

      // 4. Existence check
      const existing = await getFileByName(scope, input.file).catch(() => null);
      if (existing) {
        return err('file_exists', `Use \`${prefix}_edit\` instead.`);
      }

      // 5. Approval gate
      let setAutoAccept = false;
      if (gated) {
        const ws = await getWorkspace(scope.id);
        const workspaceAutoAccept = ws?.autoAcceptFileEdits === 1;

        if (!workspaceAutoAccept) {
          const snapshot = { workspaceAutoAccept };

          const response: unknown = interrupt({
            kind: 'workspace_create',
            toolCallId,
            markupKey: input.file,
            payload: {
              action: 'create',
              workspaceId: scope.id,
              file: input.file,
              content: input.content,
              workspaceAutoAccept,
              fileAutoAccept: null,
              createdAt: Date.now(),
            },
            snapshot,
          });

          if (response && (response as Record<string, unknown>).__cancelled) {
            return err('cancelled_by_user', 'User cancelled.');
          }

          // Stale discriminator: a file with this name now exists (created while
          // awaiting approval). Surface it so the agent inspects + edits instead.
          if (response && (response as Record<string, unknown>).__stale) {
            const reason = (response as { reason?: string }).reason;
            return err(
              'stale_state',
              `${reason ?? 'A file with this name now exists.'} Use \`workspace_read\` to inspect it, then \`workspace_edit\` if a change is still needed.`,
            );
          }

          const createResponse = response as {
            decision: 'accept' | 'accept_always' | 'reject' | 'always_prompt';
            freeformText?: string;
          };

          if (
            createResponse.decision === 'reject' ||
            createResponse.decision === 'always_prompt'
          ) {
            const msg = createResponse.freeformText
              ? `User rejected the file creation: "${createResponse.freeformText}"`
              : 'User rejected the file creation.';
            return err('rejected_by_user', msg);
          }

          setAutoAccept = createResponse.decision === 'accept_always';
        }
      }

      const row = await createFile({
        scope,
        name: input.file,
        mime: input.mime ?? null,
        bytes,
      });

      if (setAutoAccept) {
        await db
          .update(workspaceFiles)
          .set({ autoAcceptEdits: 1 })
          .where(eq(workspaceFiles.id, row.id));
      }

      emitStreamEvent(emitter, {
        type: 'workspace_file_changed',
        data: { scope, file: input.file, action: 'create' },
      });

      return new Command({
        update: {
          messages: [
            new ToolMessage({
              content: JSON.stringify({
                ok: true,
                fileId: row.id,
                newSha256: row.sha256,
              }),
              tool_call_id: toolCallId,
            }),
          ],
        },
      });
    },
    {
      name: `${prefix}_create_file`,
      description: DESCRIPTION[prefix],
      schema: CreateFileSchema,
    },
  );
}
