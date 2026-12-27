'use client';

import { useParams } from 'next/navigation';
import { ArrowLeft, ListChecks } from 'lucide-react';
import PageHeader from '@/components/PageHeader';
import Badge from '@/components/ui/Badge';
import { IconButton } from '@/components/ui/IconButton';
import {
  ListCount,
  ListEmptyState,
  ListLoading,
  ListRow,
} from '@/components/ui/List';
import {
  useMonitor,
  useMonitorChecks,
  type MonitorCheck,
} from '@/lib/hooks/api/useMonitors';
import {
  CHECK_STATUSES,
  CHECK_TRIGGERS,
  checkTokens,
  monitorChatHref,
} from '@/lib/monitors/display';

/** Why a check ended as it did: the outcome reason, skip reason, or error. */
const checkNote = (c: MonitorCheck) =>
  c.error ??
  c.skipReason ??
  c.outcomeReason ??
  (c.noOutcome ? 'No outcome set; treated as silent.' : null);

export default function MonitorChecksPage() {
  const { id } = useParams<{ id: string }>();
  const { data: monitor, isLoading: monitorLoading } = useMonitor(id);
  const { data: checks = [], isLoading } = useMonitorChecks(id);

  if (monitorLoading) return <ListLoading layout="page" size={32} />;
  if (!monitor)
    return <ListEmptyState layout="page">Monitor not found.</ListEmptyState>;

  return (
    <div>
      <PageHeader
        icon={ListChecks}
        title="Check log"
        subtitle={monitor.title}
        actions={
          <IconButton
            href={monitorChatHref(monitor.chatId, monitor.workspaceId)}
            icon={ArrowLeft}
            label="Back to monitor chat"
          />
        }
      />

      {isLoading && <ListLoading layout="page" size={32} />}

      {!isLoading && checks.length === 0 && (
        <ListEmptyState layout="page">No checks yet.</ListEmptyState>
      )}

      {checks.length > 0 && (
        <>
          <ListCount>
            {checks.length} check{checks.length === 1 ? '' : 's'}
          </ListCount>
          <div className="flex flex-col pb-20 lg:pb-2">
            {checks.map((c) => {
              const status = CHECK_STATUSES[c.status];
              const tokens = checkTokens(c.modelStats);
              const note = checkNote(c);
              return (
                <ListRow
                  key={c.id}
                  data-check-id={c.id}
                  href={
                    c.chatId && c.chatExists
                      ? monitorChatHref(c.chatId, monitor.workspaceId)
                      : undefined
                  }
                  title={new Date(c.startedAt).toLocaleString()}
                  body={
                    note && (
                      <p
                        className={
                          c.status === 'error'
                            ? 'text-sm text-danger'
                            : 'text-sm text-fg-muted'
                        }
                      >
                        {note}
                      </p>
                    )
                  }
                  meta={
                    <>
                      <Badge tone={status.tone}>{status.label}</Badge>
                      <span>{CHECK_TRIGGERS[c.trigger]}</span>
                      {tokens !== null && (
                        <span>{tokens.toLocaleString()} tokens</span>
                      )}
                      {!!c.filesChanged?.length && (
                        <span title={c.filesChanged.join(', ')}>
                          Changed {c.filesChanged.join(', ')}
                        </span>
                      )}
                      {c.chatId && !c.chatExists && (
                        <span>Transcript purged</span>
                      )}
                    </>
                  }
                />
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
