import path from 'node:path';
import { WORKSPACE_FILES_ROOT } from '@/lib/dataDir';
import type { FileScope } from './types';

export { WORKSPACE_FILES_ROOT };

const FILENAME_RE = /^[^/\\\0]+$/;

export function validateFilename(name: string): void {
  if (typeof name !== 'string') throw new Error('filename must be a string');
  if (name.length === 0 || name.length > 255)
    throw new Error('filename length out of range');
  if (name === '.' || name === '..') throw new Error('reserved filename');
  if (!FILENAME_RE.test(name))
    throw new Error('filename contains invalid characters');
  if (name.includes('..')) throw new Error('filename must not contain ..');
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Chat ids are client-generated hex or server UUIDs; never a dot or separator.
const CHAT_ID_RE = /^[\w-]{1,128}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

/** Chat-owned trees live apart from workspace UUID directories. */
const CHAT_FILES_ROOT = path.join(WORKSPACE_FILES_ROOT, '_chats');

function guard(resolved: string, root: string): string {
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error('blob path escape detected');
  }
  return resolved;
}

/** Only a chat whose id is a safe path component can own files. */
export function isChatFileScopeId(chatId: string): boolean {
  return CHAT_ID_RE.test(chatId);
}

export function scopeDir(scope: FileScope): string {
  if (scope.kind === 'workspace') {
    if (!UUID_RE.test(scope.id)) throw new Error('invalid workspaceId');
    return guard(
      path.resolve(WORKSPACE_FILES_ROOT, scope.id),
      WORKSPACE_FILES_ROOT,
    );
  }
  if (!isChatFileScopeId(scope.id)) throw new Error('invalid chatId');
  return guard(path.resolve(CHAT_FILES_ROOT, scope.id), CHAT_FILES_ROOT);
}

/** The owner a row names; anything but exactly one owner is corrupt. */
export function rowScope(row: {
  workspaceId: string | null;
  chatId: string | null;
}): FileScope {
  if (row.workspaceId && !row.chatId)
    return { kind: 'workspace', id: row.workspaceId };
  if (row.chatId && !row.workspaceId) return { kind: 'chat', id: row.chatId };
  throw new Error('file must have exactly one owner');
}

export function fileDir(scope: FileScope, fileId: string): string {
  if (!UUID_RE.test(fileId)) throw new Error('invalid fileId');
  const dir = scopeDir(scope);
  return guard(path.resolve(dir, fileId), dir);
}

/**
 * Blobs are content-addressed *within* one file, never across files. The sha is
 * a version stamp, not an identity — two files with identical bytes get their
 * own copies, so no blob is ever shared and none needs a reference count.
 */
export function blobPath(
  scope: FileScope,
  fileId: string,
  sha256: string,
): string {
  if (!SHA256_RE.test(sha256)) throw new Error('invalid sha256');
  const dir = fileDir(scope, fileId);
  return guard(path.resolve(dir, sha256), dir);
}

export function hasNulByte(bytes: Buffer): boolean {
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}
