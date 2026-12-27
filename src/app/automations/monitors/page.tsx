'use client';

import { useState } from 'react';
import { ListChecks, Plus, Radar, Trash2 } from 'lucide-react';
import PageHeader from '@/components/PageHeader';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import Badge from '@/components/ui/Badge';
import ConfirmModal from '@/components/ui/ConfirmModal';
import {
  ListCount,
  ListEmptyState,
  ListLoading,
  ListRow,
  listRowInteractive,
} from '@/components/ui/List';
import WorkspaceChip from '@/components/Workspaces/WorkspaceChip';
import MonitorCreateModal from '@/components/Monitors/MonitorCreateModal';
import { LastCheck } from '@/components/Monitors/MonitorChatBar';
import {
  useDeleteMonitor,
  useMonitors,
  type Monitor,
} from '@/lib/hooks/api/useMonitors';
import { useWorkspacesList } from '@/lib/hooks/api/useWorkspaces';
import {
  MONITOR_DELETION_NOTE,
  monitorChatHref,
  STATUS_LABELS,
  STATUS_TONES,
} from '@/lib/monitors/display';

export default function MonitorsPage() {
  const { data: monitors = [], isLoading } = useMonitors();
  const { data: workspaces = [] } = useWorkspacesList();
  const del = useDeleteMonitor();
  const [creating, setCreating] = useState(false);
  const [toDelete, setToDelete] = useState<Monitor | null>(null);

  return (
    <div>
      <PageHeader
        icon={Radar}
        title="Monitors"
        actions={
          <Button
            variant="primary"
            icon={Plus}
            onClick={() => setCreating(true)}
          >
            New monitor
          </Button>
        }
      />

      {isLoading && <ListLoading layout="page" size={32} />}

      {!isLoading && monitors.length === 0 && (
        <ListEmptyState
          layout="page"
          icon={Radar}
          title="No monitors yet"
          body="A monitor checks a topic on a schedule and posts to its own chat when something worth knowing changes."
        />
      )}

      {monitors.length > 0 && (
        <>
          <ListCount>
            {monitors.length} monitor{monitors.length === 1 ? '' : 's'}
          </ListCount>
          <div className="flex flex-col pb-20 lg:pb-2">
            {monitors.map((m) => {
              const workspace = workspaces.find((w) => w.id === m.workspaceId);
              return (
                <ListRow
                  key={m.id}
                  data-monitor-id={m.id}
                  href={monitorChatHref(m.chatId, m.workspaceId)}
                  leading={
                    m.unread && (
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-pill bg-accent"
                        aria-label="Unread"
                      />
                    )
                  }
                  title={m.title}
                  meta={
                    <>
                      <Badge tone={STATUS_TONES[m.status]}>
                        {STATUS_LABELS[m.status]}
                      </Badge>
                      <span>{m.cadence}</span>
                      <LastCheck monitor={m} />
                      {m.workspace && (
                        <span className={listRowInteractive}>
                          <WorkspaceChip
                            id={m.workspace.id}
                            name={m.workspace.name}
                            icon={workspace?.icon ?? null}
                            color={workspace?.color}
                          />
                        </span>
                      )}
                    </>
                  }
                  actions={
                    <>
                      <IconButton
                        href={`/automations/monitors/${m.id}/checks`}
                        icon={ListChecks}
                        label="Check log"
                      />
                      <IconButton
                        icon={Trash2}
                        label="Delete monitor"
                        tone="danger"
                        onClick={() => setToDelete(m)}
                      />
                    </>
                  }
                />
              );
            })}
          </div>
        </>
      )}

      {creating && <MonitorCreateModal onClose={() => setCreating(false)} />}

      <ConfirmModal
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        title="Delete monitor"
        body={
          <p>
            Delete <span className="font-medium">{toDelete?.title}</span>?{' '}
            {MONITOR_DELETION_NOTE}
          </p>
        }
        loading={del.isPending}
        onConfirm={() => {
          if (!toDelete) return;
          del.mutate(toDelete.id, { onSuccess: () => setToDelete(null) });
        }}
      />
    </div>
  );
}
