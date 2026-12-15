import { z } from 'zod';
import { listFiles } from '@/lib/workspaces/files';
import { defineTool } from '@/lib/tools/defineTool';
import type { FileToolFamily } from './family';

const DESCRIPTION: Record<FileToolFamily['prefix'], string> = {
  workspace: 'List all files in the current workspace. No arguments.',
  monitor:
    "List all files in this monitor's storage, with each file's sha256. No arguments.",
};

export function lsTool(family: FileToolFamily) {
  const name = `${family.prefix}_ls` as const;
  return defineTool(
    async (_input, runtime) => {
      const scope = family.scope(runtime.context);
      const files = scope ? await listFiles(scope) : [];
      const result = JSON.stringify({
        files: files.map((f) => ({
          name: f.name,
          mime: f.mime,
          size: f.size,
          mtime: Number(f.updatedAt),
          ...(family.deletable && { sha256: f.sha256 }),
        })),
      });
      await runtime.persist({
        kind: name,
        body: `[${name}]\n${result}`,
        metadataExtras: { path: '/' },
      });
      return result;
    },
    {
      name,
      description: DESCRIPTION[family.prefix],
      schema: z.object({}),
    },
  );
}
