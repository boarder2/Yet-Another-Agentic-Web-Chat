import { z } from 'zod';
import {
  getFileByName,
  deleteFile,
  ConflictError,
} from '@/lib/workspaces/files';
import { emitStreamEvent } from '@/lib/streaming/events';
import { defineTool } from '@/lib/tools/defineTool';
import type { FileToolFamily } from './family';

/** Only built for deletable (always auto-accepted) families — no approval path. */
export function deleteFileTool(family: FileToolFamily) {
  const { prefix } = family;
  return defineTool(
    async ({ file, expectedSha }, runtime) => {
      const { emitter } = runtime.context;
      const scope = family.scope(runtime.context);
      const row = scope
        ? await getFileByName(scope, file).catch(() => null)
        : null;
      if (!scope || !emitter || !row) {
        return JSON.stringify({
          error: 'file_not_found',
          hint: `List files with \`${prefix}_ls\`.`,
        });
      }
      try {
        await deleteFile(scope, row.id, expectedSha);
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        return JSON.stringify({
          error: 'stale_state',
          currentSha256: e.currentSha,
          hint: `The file changed since you read it. Re-read it with \`${prefix}_read\` before deciding to delete it.`,
        });
      }
      emitStreamEvent(emitter, {
        type: 'workspace_file_changed',
        data: { scope, file, action: 'delete' },
      });
      return JSON.stringify({ ok: true, file });
    },
    {
      name: `${prefix}_delete_file`,
      description:
        `Delete a file from this monitor's storage. Pass the sha256 you last saw for it (from \`${prefix}_ls\`, or \`newSha256\` from your last create/edit); ` +
        'the delete fails if the file changed since.',
      schema: z.object({
        file: z.string().describe('Name of the file to delete.'),
        expectedSha: z
          .string()
          .describe('The sha256 of the version you mean to delete.'),
      }),
    },
  );
}
