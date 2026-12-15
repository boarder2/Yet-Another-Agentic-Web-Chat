'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  FolderOpen,
  ListChecks,
  LoaderCircle,
  Pause,
  Pencil,
  Play,
  Radar,
  RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button, buttonClasses } from '@/components/ui/Button';
import Badge from '@/components/ui/Badge';
import MonitorEditModal from './MonitorEditModal';
import MonitorFilesModal from './MonitorFilesModal';
import {
  useCheckMonitorNow,
  useUpdateMonitor,
  type Monitor,
} from '@/lib/hooks/api/useMonitors';
import { STATUS_LABELS, STATUS_TONES } from '@/lib/monitors/display';
import { cn, formatTimeDifference } from '@/lib/utils';

/** Why Check now is unavailable, or null when it is. */
const checkBlocker = (m: Monitor) =>
  m.running
    ? 'A check is already running.'
    : m.status !== 'active'
      ? `Resume the monitor to check it; it is ${m.status}.`
      : null;

const LAST_CHECK: Record<string, string> = {
  silent: 'nothing new',
  update: 'posted an update',
  skipped: 'skipped',
  error: 'failed',
};

/** The last check's time and result, as the bar and the Monitors list show it. */
export function LastCheck({ monitor }: { monitor: Monitor }) {
  if (monitor.running)
    return (
      <span className="flex items-center gap-1.5">
        <LoaderCircle size={13} className="animate-spin text-accent" />
        Checking…
      </span>
    );
  if (!monitor.lastCheckAt) return <span>Not checked yet</span>;
  return (
    <span
      className={cn(
        'min-w-0',
        monitor.lastCheckStatus === 'error' && 'text-danger',
      )}
      title={monitor.lastCheckError ?? undefined}
    >
      Checked {formatTimeDifference(new Date(), new Date(monitor.lastCheckAt))}{' '}
      ago
      {monitor.lastCheckStatus && `, ${LAST_CHECK[monitor.lastCheckStatus]}`}
      {monitor.lastCheckError && `: ${monitor.lastCheckError}`}
    </span>
  );
}

/**
 * The monitor's controls above its main chat: status, cadence, last check,
 * and the actions that run, pause, edit, and inspect it.
 */
export default function MonitorChatBar({
  monitor,
  top,
  clearChatActions,
}: {
  monitor: Monitor;
  /** Where it sticks: below any header already pinned to the viewport top. */
  top: number;
  /** Keep the status line clear of the chat's own fixed action cluster. */
  clearChatActions: boolean;
}) {
  const checkNow = useCheckMonitorNow();
  const update = useUpdateMonitor();
  const [modal, setModal] = useState<'edit' | 'files' | null>(null);
  const blocker = checkBlocker(monitor);
  const active = monitor.status === 'active';
  const onError = (err: Error) => toast.error(err.message);

  return (
    <div
      data-sticky-header
      data-monitor-bar
      className="sticky z-30 bg-bg border-b border-surface-2 sm:mx-4 md:mx-8"
      style={{ top }}
    >
      <div className="flex flex-col gap-2 py-3">
        <div
          className={cn(
            'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-subtle',
            clearChatActions && 'pr-24',
          )}
        >
          <Radar size={16} className="shrink-0 text-accent" aria-hidden />
          <Badge tone={STATUS_TONES[monitor.status]}>
            {STATUS_LABELS[monitor.status]}
          </Badge>
          {monitor.statusReason && !active && (
            <span>{monitor.statusReason}</span>
          )}
          <span>
            {monitor.cadence} ({monitor.timezone})
          </span>
          <LastCheck monitor={monitor} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span title={blocker ?? undefined}>
            <Button
              size="sm"
              icon={RefreshCw}
              disabled={!!blocker}
              loading={checkNow.isPending}
              onClick={() => checkNow.mutate(monitor.id, { onError })}
            >
              Check now
            </Button>
          </span>
          <Button
            size="sm"
            variant="ghost"
            icon={active ? Pause : Play}
            loading={update.isPending}
            onClick={() =>
              update.mutate(
                { id: monitor.id, status: active ? 'paused' : 'active' },
                { onError },
              )
            }
          >
            {active ? 'Pause' : 'Resume'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={Pencil}
            onClick={() => setModal('edit')}
          >
            Edit
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={FolderOpen}
            onClick={() => setModal('files')}
          >
            Files
          </Button>
          <Link
            href={`/monitors/${monitor.id}/checks`}
            className={buttonClasses('ghost', 'sm')}
          >
            <ListChecks size={14} />
            Check log
          </Link>
        </div>
      </div>
      {modal === 'edit' && (
        <MonitorEditModal monitor={monitor} onClose={() => setModal(null)} />
      )}
      {modal === 'files' && (
        <MonitorFilesModal
          chatId={monitor.chatId}
          onClose={() => setModal(null)}
        />
      )}
    </div>
  );
}
