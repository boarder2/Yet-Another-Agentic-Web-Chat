'use client';

import Link from 'next/link';
import { Radar } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { buttonClasses } from '@/components/ui/Button';
import type { Monitor } from '@/lib/hooks/api/useMonitors';
import { monitorChatHref } from '@/lib/monitors/display';

/** Stands in for the composer on a check chat, which can't be continued. */
export default function CheckTranscriptBanner({
  monitor,
}: {
  monitor: Monitor | undefined;
}) {
  return (
    <Card
      data-check-transcript-banner
      className="mx-4 mb-4 flex flex-wrap items-center gap-3 px-4 py-3 shadow-raised"
    >
      <Radar size={16} className="shrink-0 text-accent" aria-hidden />
      <p className="min-w-0 flex-1 text-sm text-fg-muted">
        A check transcript of{' '}
        <span className="font-medium text-fg">
          {monitor?.title ?? 'a monitor'}
        </span>
        . It is read-only.
      </p>
      {monitor && (
        <div className="flex items-center gap-1.5">
          <Link
            href={`/automations/monitors/${monitor.id}/checks`}
            className={buttonClasses('ghost', 'sm')}
          >
            Check log
          </Link>
          <Link
            href={monitorChatHref(monitor.chatId, monitor.workspaceId)}
            className={buttonClasses('secondary', 'sm')}
          >
            Open monitor chat
          </Link>
        </div>
      )}
    </Card>
  );
}
