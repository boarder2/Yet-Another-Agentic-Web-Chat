'use client';

import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/client';
import { qk } from '@/lib/api/keys';

/** The newest signed browser-extension build this server can install, if any. */
export function useExtensionRelease() {
  return useQuery({
    queryKey: qk.extensionRelease,
    queryFn: () =>
      apiFetch<{ version: string | null }>('/api/browser-extension/releases'),
  });
}
