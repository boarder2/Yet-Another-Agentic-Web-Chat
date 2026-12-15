import { NextRequest, NextResponse } from 'next/server';
import { getFile } from '@/lib/workspaces/files';
import { fileItemRoutes } from '@/lib/workspaces/fileRoutes';
import { workspaceFileScope } from '@/lib/workspaces/service';
import db from '@/lib/db';
import { workspaceFiles } from '@/lib/db/schema';
import { eq, and } from 'drizzle-orm';

export const { GET, PUT, DELETE } = fileItemRoutes(workspaceFileScope);

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; fileId: string }> },
) {
  const { id, fileId } = await params;
  const body = await req.json();

  const existing = await getFile({ kind: 'workspace', id }, fileId);
  if (!existing)
    return NextResponse.json({ error: 'Not found' }, { status: 404 });

  // Only allow patching autoAcceptEdits
  const { autoAcceptEdits } = body;
  if (
    autoAcceptEdits !== null &&
    autoAcceptEdits !== 0 &&
    autoAcceptEdits !== 1
  ) {
    return NextResponse.json(
      { error: 'autoAcceptEdits must be 0, 1, or null' },
      { status: 400 },
    );
  }

  const [row] = await db
    .update(workspaceFiles)
    .set({ autoAcceptEdits: autoAcceptEdits as 0 | 1 | null })
    .where(
      and(eq(workspaceFiles.workspaceId, id), eq(workspaceFiles.id, fileId)),
    )
    .returning();

  return NextResponse.json({ file: row });
}
