import { describe, it, expect } from 'vitest';
import path from 'node:path';
import {
  blobPath,
  fileDir,
  scopeDir,
  rowScope,
  WORKSPACE_FILES_ROOT,
} from './paths';
import type { FileScope } from './types';

const WS: FileScope = {
  kind: 'workspace',
  id: '11111111-1111-4111-8111-111111111111',
};
const CHAT: FileScope = { kind: 'chat', id: 'a1b2c3d4e5f6' };
const FILE = '22222222-2222-4222-8222-222222222222';
const SHA = 'a'.repeat(64);
const CHATS_ROOT = path.join(WORKSPACE_FILES_ROOT, '_chats');

describe('blobPath', () => {
  it('nests the blob under its workspace and file', () => {
    expect(blobPath(WS, FILE, SHA)).toBe(
      path.join(WORKSPACE_FILES_ROOT, WS.id, FILE, SHA),
    );
  });

  it('nests a chat-owned blob under the chats tree', () => {
    expect(blobPath(CHAT, FILE, SHA)).toBe(
      path.join(CHATS_ROOT, CHAT.id, FILE, SHA),
    );
  });

  it('rejects a sha that is not 64 lowercase hex chars', () => {
    for (const bad of [
      '',
      'xyz',
      'A'.repeat(64),
      'a'.repeat(63),
      '../../etc',
    ]) {
      expect(() => blobPath(WS, FILE, bad)).toThrow('invalid sha256');
    }
  });

  it('rejects ids that are not uuids, including traversal attempts', () => {
    expect(() =>
      blobPath({ kind: 'workspace', id: '../escape' }, FILE, SHA),
    ).toThrow('invalid workspaceId');
    expect(() => blobPath(WS, '../escape', SHA)).toThrow('invalid fileId');
    expect(() => blobPath(WS, '..', SHA)).toThrow('invalid fileId');
    expect(() => scopeDir({ kind: 'workspace', id: '/etc/passwd' })).toThrow(
      'invalid workspaceId',
    );
    expect(() => fileDir(WS, 'not-a-uuid')).toThrow('invalid fileId');
  });

  it('rejects chat ids that are not one safe path component', () => {
    for (const bad of ['', '.', '..', '../escape', 'a/b', 'a\\b', 'a.b']) {
      expect(() => scopeDir({ kind: 'chat', id: bad })).toThrow(
        'invalid chatId',
      );
    }
    expect(() => fileDir(CHAT, '../escape')).toThrow('invalid fileId');
  });

  it('never resolves a workspace scope onto the chats tree', () => {
    expect(() => scopeDir({ kind: 'workspace', id: '_chats' })).toThrow(
      'invalid workspaceId',
    );
  });

  it('keeps every derived path inside its scope root', () => {
    for (const p of [
      scopeDir(WS),
      fileDir(WS, FILE),
      blobPath(WS, FILE, SHA),
    ]) {
      expect(p.startsWith(WORKSPACE_FILES_ROOT + path.sep)).toBe(true);
      expect(p.startsWith(CHATS_ROOT + path.sep)).toBe(false);
    }
    for (const p of [
      scopeDir(CHAT),
      fileDir(CHAT, FILE),
      blobPath(CHAT, FILE, SHA),
    ]) {
      expect(p.startsWith(CHATS_ROOT + path.sep)).toBe(true);
    }
  });
});

describe('rowScope', () => {
  it('names the one owner a row has', () => {
    expect(rowScope({ workspaceId: WS.id, chatId: null })).toEqual(WS);
    expect(rowScope({ workspaceId: null, chatId: CHAT.id })).toEqual(CHAT);
  });

  it('rejects a row with no owner or two', () => {
    expect(() => rowScope({ workspaceId: null, chatId: null })).toThrow();
    expect(() => rowScope({ workspaceId: WS.id, chatId: CHAT.id })).toThrow();
  });
});
