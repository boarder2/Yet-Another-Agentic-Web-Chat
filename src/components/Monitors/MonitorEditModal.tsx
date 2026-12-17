'use client';

import { useState } from 'react';
import Modal from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import Badge from '@/components/ui/Badge';
import { ListLoading } from '@/components/ui/List';
import MonitorFields from './MonitorFields';
import {
  useMonitorRevisions,
  useUpdateMonitor,
  type Monitor,
} from '@/lib/hooks/api/useMonitors';
import {
  draftChanges,
  REVISION_SOURCES,
  revisionChanges,
  type MonitorDraft,
} from '@/lib/monitors/display';
import { formatTimeDifference } from '@/lib/utils';

const FORM_ID = 'edit-monitor-form';

const draftOf = (m: Monitor): MonitorDraft => ({
  title: m.title,
  prompt: m.prompt,
  cron: m.cronExpression,
  timezone: m.timezone,
  oneOffChecks: m.oneOffChecks,
  chatModel: m.chatModel,
  systemModel: m.systemModel,
});

/** Every applied change, newest first, with what it changed. */
function RevisionHistory({ monitorId }: { monitorId: string }) {
  const { data: revisions, isLoading } = useMonitorRevisions(monitorId);
  if (isLoading) return <ListLoading layout="compact" size={20} />;
  return (
    <ol className="divide-y divide-surface-2 rounded-surface border border-surface-2">
      {revisions?.map((r, i) => {
        const changes = revisionChanges(r, revisions[i + 1]);
        return (
          <li key={r.id} className="space-y-1 px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge size="compact">#{r.revision}</Badge>
              <span className="font-medium">
                {REVISION_SOURCES[r.source] ?? r.source}
              </span>
              <span className="text-xs text-fg-subtle">
                {formatTimeDifference(new Date(), new Date(r.createdAt))} ago
              </span>
            </div>
            {changes.map((line) => (
              <p key={line} className="text-xs text-fg-muted">
                {line}
              </p>
            ))}
            {r.reason && (
              <p className="text-xs italic text-fg-subtle">{r.reason}</p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export default function MonitorEditModal({
  monitor,
  onClose,
}: {
  monitor: Monitor;
  onClose: () => void;
}) {
  const update = useUpdateMonitor();
  const [draft, setDraft] = useState(() => draftOf(monitor));
  const [error, setError] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const { chatModel, ...changes } = draftChanges(draftOf(monitor), draft);
    if (chatModel === null) return setError('Choose a chat model.');
    if (chatModel === undefined && Object.keys(changes).length === 0)
      return onClose();
    setError('');
    update.mutate(
      {
        id: monitor.id,
        expectedRevision: monitor.revision,
        ...changes,
        ...(chatModel && { chatModel }),
      },
      { onSuccess: onClose, onError: (err) => setError(err.message) },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Edit monitor"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={FORM_ID}
            variant="primary"
            disabled={!draft.title.trim() || !draft.prompt.trim()}
            loading={update.isPending}
          >
            Save
          </Button>
        </>
      }
    >
      <form
        id={FORM_ID}
        onSubmit={handleSubmit}
        className="flex flex-col gap-4"
      >
        <MonitorFields
          draft={draft}
          onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
        />
        {error && <p className="text-xs text-danger">{error}</p>}
      </form>
      <section className="mt-6 space-y-2">
        <h3 className="text-sm font-medium">History</h3>
        <RevisionHistory monitorId={monitor.id} />
      </section>
    </Modal>
  );
}
