import fs from 'node:fs/promises';
import { rmSync } from 'node:fs';
import crypto from 'node:crypto';
import db from '@/lib/db';
import { workspaceFiles } from '@/lib/db/schema';
import { eq, and } from 'drizzle-orm';
import {
  WORKSPACE_FILES_ROOT,
  blobPath,
  fileDir,
  scopeDir,
  rowScope,
  isChatFileScopeId,
  validateFilename,
  hasNulByte,
} from './paths';
import type { FileScope } from './types';

export type FileRow = typeof workspaceFiles.$inferSelect;

/** A write lost the compare-and-swap: the file changed since it was read. */
export class ConflictError extends Error {
  constructor(readonly currentSha: string) {
    super('file changed since it was read');
    this.name = 'ConflictError';
  }
}

function inScope(scope: FileScope) {
  return scope.kind === 'workspace'
    ? eq(workspaceFiles.workspaceId, scope.id)
    : eq(workspaceFiles.chatId, scope.id);
}

/**
 * Write bytes into the file's own directory and return their sha. The blob is
 * staged only — nothing references it until the row UPDATE commits, so a crash
 * here leaks an orphan rather than dangling a row.
 */
async function stageBlob(
  scope: FileScope,
  fileId: string,
  buf: Buffer,
): Promise<string> {
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const target = blobPath(scope, fileId, sha256);
  await fs.mkdir(fileDir(scope, fileId), { recursive: true });
  const tmp = `${target}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmp, buf);
  await fs.rename(tmp, target);
  return sha256;
}

const SNIFF_BYTES = 8192;
const binaryByShaCache = new Map<string, boolean>();
const BINARY_CACHE_MAX = 1024;

/** Cached by sha: binary-ness is a property of the content, not of the file. */
async function sniffIsBinary(row: FileRow): Promise<boolean> {
  const hit = binaryByShaCache.get(row.sha256);
  if (hit !== undefined) return hit;
  let isBinary = false;
  try {
    const fh = await fs.open(blobPath(rowScope(row), row.id, row.sha256), 'r');
    try {
      const buf = Buffer.alloc(SNIFF_BYTES);
      const { bytesRead } = await fh.read(buf, 0, SNIFF_BYTES, 0);
      isBinary = hasNulByte(buf.subarray(0, bytesRead));
    } finally {
      await fh.close();
    }
  } catch {
    // Missing blob → treat as non-binary so UI doesn't suppress controls
    isBinary = false;
  }
  if (binaryByShaCache.size >= BINARY_CACHE_MAX) {
    const first = binaryByShaCache.keys().next().value;
    if (first !== undefined) binaryByShaCache.delete(first);
  }
  binaryByShaCache.set(row.sha256, isBinary);
  return isBinary;
}

export async function listFiles(scope: FileScope) {
  const rows = await db.select().from(workspaceFiles).where(inScope(scope));
  return Promise.all(
    rows.map(async (r) => ({ ...r, isBinary: await sniffIsBinary(r) })),
  );
}

export async function getFile(scope: FileScope, fileId: string) {
  const [row] = await db
    .select()
    .from(workspaceFiles)
    .where(and(inScope(scope), eq(workspaceFiles.id, fileId)));
  return row ?? null;
}

export async function getFileByName(scope: FileScope, name: string) {
  validateFilename(name);
  const [row] = await db
    .select()
    .from(workspaceFiles)
    .where(and(inScope(scope), eq(workspaceFiles.name, name)));
  return row ?? null;
}

export async function readFileBytes(
  scope: FileScope,
  fileId: string,
): Promise<{ row: FileRow; bytes: Buffer } | null> {
  const row = await getFile(scope, fileId);
  if (!row) return null;
  const bytes = await fs.readFile(blobPath(scope, row.id, row.sha256));
  return { row, bytes };
}

export async function createFile(opts: {
  scope: FileScope;
  name: string;
  mime?: string | null;
  bytes: Buffer;
}) {
  validateFilename(opts.name);
  const { scope } = opts;
  // The blob path is keyed by file id, so the id must exist before the bytes do.
  const id = crypto.randomUUID();
  const sha256 = await stageBlob(scope, id, opts.bytes);
  const [row] = await db
    .insert(workspaceFiles)
    .values({
      id,
      // Exactly one owner, by construction.
      workspaceId: scope.kind === 'workspace' ? scope.id : null,
      chatId: scope.kind === 'chat' ? scope.id : null,
      name: opts.name,
      mime: opts.mime ?? null,
      size: opts.bytes.length,
      sha256,
    })
    .returning();
  return row;
}

/**
 * Compare-and-swap write. `expectedSha` is mandatory: every caller must prove it
 * read the version it is replacing, so a concurrent write can never be silently
 * lost. The row UPDATE is the commit point — the new blob is staged before it and
 * the old one is dropped after it.
 */
export async function replaceFile(opts: {
  scope: FileScope;
  fileId: string;
  bytes: Buffer;
  expectedSha: string;
  mime?: string | null;
}) {
  const { scope } = opts;
  const existing = await getFile(scope, opts.fileId);
  if (!existing) return null;

  const sha256 = await stageBlob(scope, opts.fileId, opts.bytes);
  const [row] = await db
    .update(workspaceFiles)
    .set({
      sha256,
      size: opts.bytes.length,
      mime: opts.mime ?? existing.mime,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(workspaceFiles.id, opts.fileId),
        inScope(scope),
        eq(workspaceFiles.sha256, opts.expectedSha),
      ),
    )
    .returning();

  if (!row) {
    // Lost the swap. The staged blob is only reachable from the sha we failed to
    // publish, so drop it — unless the winner published the same bytes.
    const current = await getFile(scope, opts.fileId);
    if (current && current.sha256 !== sha256) {
      await unlinkBlob(scope, opts.fileId, sha256);
    }
    throw new ConflictError(current?.sha256 ?? opts.expectedSha);
  }

  if (sha256 !== opts.expectedSha) {
    await unlinkBlob(scope, opts.fileId, opts.expectedSha);
  }
  return row;
}

/** With `expectedSha`, a compare-and-swap delete: a changed file throws `ConflictError`. */
export async function deleteFile(
  scope: FileScope,
  fileId: string,
  expectedSha?: string,
) {
  const [deleted] = await db
    .delete(workspaceFiles)
    .where(
      and(
        eq(workspaceFiles.id, fileId),
        inScope(scope),
        expectedSha === undefined
          ? undefined
          : eq(workspaceFiles.sha256, expectedSha),
      ),
    )
    .returning({ id: workspaceFiles.id });
  if (!deleted) {
    const current =
      expectedSha === undefined ? null : await getFile(scope, fileId);
    if (current) throw new ConflictError(current.sha256);
    return false;
  }
  await fs.rm(fileDir(scope, fileId), { recursive: true, force: true });
  return true;
}

/**
 * Drop every file a scope owns: the rows and the whole tree, including any
 * orphans a crash mid-write left behind. No blob is shared across scopes.
 */
export function deleteScopeFiles(scope: FileScope): void {
  db.delete(workspaceFiles).where(inScope(scope)).run();
  rmSync(scopeDir(scope), { recursive: true, force: true });
}

/** A chat whose id is not a safe path component never owned files. */
export function deleteChatFiles(chatId: string): void {
  if (isChatFileScopeId(chatId)) deleteScopeFiles({ kind: 'chat', id: chatId });
}

/** Names one blob rather than sweeping the dir, so a concurrent stage survives. */
async function unlinkBlob(scope: FileScope, fileId: string, sha256: string) {
  try {
    await fs.unlink(blobPath(scope, fileId, sha256));
  } catch {
    /* already gone */
  }
}

export { WORKSPACE_FILES_ROOT };
