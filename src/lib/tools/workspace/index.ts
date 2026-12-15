import { lsTool } from './ls';
import { grepTool } from './grep';
import { readTool } from './read';
import { editTool } from './edit';
import { createFileTool } from './create';
import { deleteFileTool } from './delete';
import type { FileToolFamily } from './family';

export { workspaceFamily, monitorFamily, type FileToolFamily } from './family';

/** Every tool of a file family, in the order the agent is given them. */
export function fileTools(
  family: FileToolFamily,
  opts: { visionCapable: boolean },
) {
  return [
    lsTool(family),
    grepTool(family),
    readTool(family, opts),
    editTool(family),
    createFileTool(family),
    ...(family.deletable ? [deleteFileTool(family)] : []),
  ];
}
