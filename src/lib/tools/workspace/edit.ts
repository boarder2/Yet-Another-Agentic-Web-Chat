import { z } from 'zod';
import { ToolMessage } from '@langchain/core/messages';
import { Command, interrupt } from '@langchain/langgraph';
import {
  getFileByName,
  replaceFile,
  ConflictError,
} from '@/lib/workspaces/files';
import { getText } from '@/lib/workspaces/extract';
import { hasNulByte, blobPath } from '@/lib/workspaces/paths';
import { getWorkspace } from '@/lib/workspaces/service';
import db from '@/lib/db';
import { workspaceFiles } from '@/lib/db/schema';
import { eq } from 'drizzle-orm';
import fs from 'node:fs/promises';
import { emitStreamEvent } from '@/lib/streaming/events';
import { defineTool } from '@/lib/tools/defineTool';
import type { FileToolFamily } from './family';

const EditSchema = z.object({
  file: z.string().describe('Filename to edit (must exist in the workspace).'),
  oldString: z
    .string()
    .describe(
      'Exact substring to find in the current file. Must be unique unless replaceAll is true.',
    ),
  newString: z.string().describe('Replacement text for oldString.'),
  replaceAll: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'Replace every occurrence of oldString. Default: false (require exactly one match).',
    ),
});

/** Count total added + removed lines in a string replacement. */
function diffLineCount(
  oldString: string,
  newString: string,
  occurrences: number,
): number {
  const removed = oldString.split('\n').length * occurrences;
  const added = newString.split('\n').length * occurrences;
  return removed + added;
}

const DESCRIPTION: Record<FileToolFamily['prefix'], string> = {
  workspace:
    'Edit a text file in the workspace by replacing an exact string. ' +
    'The `oldString` must be an exact substring of the current file content. ' +
    'If you are unsure of the current content, use `workspace_read` first. ' +
    'Requires user approval unless auto-accept is enabled.',
  monitor:
    "Edit a text file in this monitor's storage by replacing an exact string. " +
    'The `oldString` must be an exact substring of the current file content. ' +
    'If you are unsure of the current content, use `monitor_read` first.',
};

export function editTool(family: FileToolFamily) {
  const { prefix } = family;
  return defineTool(
    async (input: z.infer<typeof EditSchema>, runtime) => {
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

      const stale = (reason?: string) =>
        err(
          'stale_state',
          `${reason ?? 'The file changed since this edit was proposed.'} Re-read it with \`${prefix}_read\` and propose the edit again.`,
        );

      if (!scope || !emitter || (gated && !interactiveSession)) {
        return err(
          'interactive_only',
          'Editing requires an interactive session.',
        );
      }

      // 1. Resolve file
      const fileRow = await getFileByName(scope, input.file).catch(() => null);
      if (!fileRow) {
        return err('file_not_found', `List files with \`${prefix}_ls\`.`);
      }

      // 2. NUL-byte sniff on blob
      const blobBytes = await fs
        .readFile(blobPath(scope, fileRow.id, fileRow.sha256))
        .catch(() => null);
      if (!blobBytes) {
        return err('file_not_found', `List files with \`${prefix}_ls\`.`);
      }
      if (hasNulByte(blobBytes)) {
        return err('not_editable', 'This file type is not editable.');
      }

      // 3. Load text
      const text = await getText(fileRow);
      if (text === null) {
        return err('not_editable', 'This file type is not editable.');
      }

      // 4. Validate edit
      const { oldString, newString, replaceAll } = input;
      let occurrences = 0;
      let idx = text.indexOf(oldString);
      while (idx !== -1) {
        occurrences++;
        idx = text.indexOf(oldString, idx + oldString.length);
      }

      if (occurrences === 0) {
        return err(
          'no_match',
          `Read the file with \`${prefix}_read\`; the snippet doesn't match the current contents.`,
        );
      }
      if (!replaceAll && occurrences > 1) {
        return err(
          'not_unique',
          `Found ${occurrences} occurrences. Pass \`replaceAll: true\` or expand the snippet to be unique.`,
        );
      }
      if (replaceAll && occurrences > 100) {
        return err(
          'too_many_replacements',
          'Make a smaller change: narrow `oldString` so it matches fewer occurrences, or split into multiple edits.',
        );
      }
      const lineDiff = diffLineCount(
        oldString,
        newString,
        replaceAll ? occurrences : 1,
      );
      if (lineDiff > 350) {
        return err(
          'diff_too_large',
          'Make a smaller, more targeted edit and try again.',
        );
      }

      // 5. Approval gate
      const ws = gated ? await getWorkspace(scope.id) : null;
      const workspaceAutoAccept = ws?.autoAcceptFileEdits === 1;
      const fileAutoAccept = fileRow.autoAcceptEdits; // null | 0 | 1
      const shouldPrompt =
        gated &&
        (fileAutoAccept !== null ? fileAutoAccept === 0 : !workspaceAutoAccept);

      if (shouldPrompt) {
        // Capture stale-state snapshot for resume validation
        const snapshot = {
          workspaceAutoAccept,
          fileAutoAccept,
          existingFileSha: fileRow.sha256,
        };

        const response: unknown = interrupt({
          kind: 'workspace_edit',
          toolCallId,
          markupKey: input.file,
          payload: {
            action: 'edit',
            workspaceId: scope.id,
            fileId: fileRow.id,
            file: fileRow.name,
            oldString,
            newString,
            replaceAll,
            occurrences,
            workspaceAutoAccept,
            fileAutoAccept,
            createdAt: Date.now(),
          },
          snapshot,
        });

        // Cancellation discriminator
        if (response && (response as Record<string, unknown>).__cancelled) {
          return new Command({
            update: {
              messages: [
                new ToolMessage({
                  content: JSON.stringify({
                    error: 'cancelled_by_user',
                    hint: 'User cancelled.',
                  }),
                  tool_call_id: toolCallId,
                }),
              ],
            },
          });
        }

        // Stale discriminator: the file changed while awaiting approval, so the
        // approved diff no longer applies. Surface it so the agent re-reads + retries.
        if (response && (response as Record<string, unknown>).__stale) {
          return stale((response as { reason?: string }).reason);
        }

        const editResponse = response as {
          decision: 'accept' | 'accept_always' | 'reject' | 'always_prompt';
          freeformText?: string;
        };

        if (editResponse.decision === 'accept_always') {
          await db
            .update(workspaceFiles)
            .set({ autoAcceptEdits: 1 })
            .where(eq(workspaceFiles.id, fileRow.id));
        }

        if (
          editResponse.decision === 'reject' ||
          editResponse.decision === 'always_prompt'
        ) {
          if (editResponse.decision === 'always_prompt') {
            await db
              .update(workspaceFiles)
              .set({ autoAcceptEdits: 0 })
              .where(eq(workspaceFiles.id, fileRow.id));
          }
          const msg = editResponse.freeformText
            ? `User rejected the edit: "${editResponse.freeformText}"`
            : 'User rejected the edit.';
          return new Command({
            update: {
              messages: [
                new ToolMessage({
                  content: JSON.stringify({
                    error: 'rejected_by_user',
                    hint: msg,
                  }),
                  tool_call_id: toolCallId,
                }),
              ],
            },
          });
        }
      }

      // 6. Persist edit
      const newText = replaceAll
        ? text.split(oldString).join(newString)
        : text.replace(oldString, newString);

      // `text` came from fileRow.sha256, so that is the version this diff applies
      // to. Auto-accepted edits skip the approval pause and its freshness check,
      // making this CAS their only guard against clobbering a concurrent write.
      let updated;
      try {
        updated = await replaceFile({
          scope,
          fileId: fileRow.id,
          bytes: Buffer.from(newText, 'utf8'),
          expectedSha: fileRow.sha256,
        });
      } catch (e) {
        if (e instanceof ConflictError) return stale();
        throw e;
      }
      if (!updated) {
        return err('file_not_found', `List files with \`${prefix}_ls\`.`);
      }

      emitStreamEvent(emitter, {
        type: 'workspace_file_changed',
        data: { scope, file: input.file, action: 'edit' },
      });

      return new Command({
        update: {
          messages: [
            new ToolMessage({
              content: JSON.stringify({
                ok: true,
                file: input.file,
                occurrences: replaceAll ? occurrences : 1,
                newSha256: updated.sha256,
              }),
              tool_call_id: toolCallId,
            }),
          ],
        },
      });
    },
    {
      name: `${prefix}_edit`,
      description: DESCRIPTION[prefix],
      schema:
        prefix === 'workspace'
          ? EditSchema
          : EditSchema.extend({
              file: z
                .string()
                .describe(
                  "Filename to edit (must exist in this monitor's storage).",
                ),
            }),
    },
  );
}
