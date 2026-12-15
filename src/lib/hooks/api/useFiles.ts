'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import { qk } from '@/lib/api/keys';
import type { FileScope } from '@/lib/workspaces/types';

export interface FileMeta {
  id: string;
  name: string;
  mime?: string | null;
  size: number;
  /** Version stamp — echoed back on save so a concurrent write can't be lost. */
  sha256: string;
  isBinary?: boolean;
  autoAcceptEdits?: number | null;
  updatedAt: number;
}

/** The files collection route of a scope's owner. */
export function filesApiBase(scope: FileScope): string {
  return scope.kind === 'workspace'
    ? `/api/workspaces/${scope.id}/files`
    : `/api/chats/${scope.id}/files`;
}

export function useFiles(scope: FileScope) {
  return useQuery({
    queryKey: qk.files(scope),
    queryFn: () => apiFetch<{ files: FileMeta[] }>(filesApiBase(scope)),
    select: (d) => d.files ?? [],
    enabled: !!scope.id,
  });
}

export function useUploadFile(scope: FileScope) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      payload: File | { name: string; content: string; mime: string },
    ) => {
      if (payload instanceof File) {
        const fd = new FormData();
        fd.append('file', payload);
        return apiFetch(filesApiBase(scope), {
          method: 'POST',
          body: fd,
        });
      }
      return apiFetch(filesApiBase(scope), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.files(scope) }),
  });
}

export function usePatchFile(scope: FileScope) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      fileId,
      data,
    }: {
      fileId: string;
      data: Record<string, unknown>;
    }) =>
      apiFetch(`${filesApiBase(scope)}/${fileId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.files(scope) }),
  });
}

export interface FileContent {
  file: FileMeta;
  content: string;
  isBinary: boolean;
}

export function useFileContent(scope: FileScope, fileId: string) {
  return useQuery({
    queryKey: qk.fileContent(scope, fileId),
    queryFn: () => apiFetch<FileContent>(`${filesApiBase(scope)}/${fileId}`),
    enabled: !!scope.id && !!fileId,
  });
}

export function useSaveFileContent(scope: FileScope, fileId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { content: string; expectedSha: string }) =>
      apiFetch<{ file: FileMeta }>(`${filesApiBase(scope)}/${fileId}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(vars),
      }),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: qk.fileContent(scope, fileId) }),
  });
}

export function useDeleteFile(scope: FileScope) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fileId: string) =>
      apiFetch(`${filesApiBase(scope)}/${fileId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.files(scope) }),
  });
}
