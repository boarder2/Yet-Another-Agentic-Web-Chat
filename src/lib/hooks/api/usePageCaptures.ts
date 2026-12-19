'use client';

import { useMutation } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import type { CapturePayload } from '@/lib/browserExtension/protocol';

/** An uploaded page capture, ready to attach to a turn or answer a page read. */
export interface PageCaptureRef {
  id: string;
  url: string;
  title: string;
  chars: number;
  truncated: boolean;
}

export function useUploadPageCapture() {
  return useMutation({
    mutationFn: (capture: CapturePayload) =>
      apiFetch<PageCaptureRef>('/api/page-captures', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(capture),
      }),
  });
}
