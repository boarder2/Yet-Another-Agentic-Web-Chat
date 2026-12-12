'use client';

import { useState, useCallback } from 'react';
import { Button } from '@/components/ui/Button';
import ApprovalPanel, { ApprovalChip } from '@/components/ui/ApprovalPanel';
import { CalendarClock, Check } from 'lucide-react';

export type { PendingScheduleChangeApproval } from '@/lib/streaming/chatState';

const ACTION_LABELS: Record<string, string> = {
  create: 'Create scheduled task',
  update: 'Update scheduled task',
  delete: 'Delete scheduled task',
  run_now: 'Run scheduled task now',
};

const modelName = (ref: { provider: string; name: string }) =>
  `${ref.name} · ${ref.provider}`;

export function ScheduleChangeApproval({
  approvalId,
  action,
  name,
  prompt,
  cron,
  timezone,
  scheduleSummary,
  chatModel,
  systemModel,
  enabled,
  onDecide,
  onDismiss,
}: {
  approvalId: string;
  action: 'create' | 'update' | 'delete' | 'run_now';
  name: string;
  prompt: string;
  cron: string;
  timezone?: string | null;
  scheduleSummary: string;
  chatModel: { provider: string; name: string };
  systemModel?: { provider: string; name: string } | null;
  enabled: boolean;
  onDecide: (
    approvalId: string,
    decision: 'accept' | 'reject',
    freeformText?: string,
  ) => void;
  onDismiss?: () => void;
}) {
  // No countdown timer — with interrupt-based flow, runs persist until user responds.
  const [submitted, setSubmitted] = useState(false);

  const handleDecide = useCallback(
    (decision: 'accept' | 'reject', text?: string) => {
      if (submitted) return;
      setSubmitted(true);
      onDecide(approvalId, decision, text);
      onDismiss?.();
    },
    [submitted, approvalId, onDecide, onDismiss],
  );

  if (submitted) return null;

  const scheduleLine =
    scheduleSummary === cron ? cron : `${scheduleSummary} (${cron})`;

  const rows: { label: string; value: string }[] = [];
  if (action !== 'delete') {
    rows.push({ label: 'Schedule', value: scheduleLine });
    if (timezone) rows.push({ label: 'Timezone', value: timezone });
  }
  if (action === 'create' || action === 'update') {
    rows.push({ label: 'Chat model', value: modelName(chatModel) });
    if (systemModel)
      rows.push({ label: 'System model', value: modelName(systemModel) });
    rows.push({ label: 'Enabled', value: enabled ? 'Yes' : 'No' });
  }

  return (
    <ApprovalPanel
      icon={CalendarClock}
      title={ACTION_LABELS[action]}
      chips={<ApprovalChip>{name}</ApprovalChip>}
      onDismiss={() => handleDecide('reject')}
      rejection={{ onSubmit: (reason) => handleDecide('reject', reason) }}
      footer={
        <Button
          variant="primary"
          size="lg"
          icon={Check}
          onClick={() => handleDecide('accept')}
        >
          Accept
        </Button>
      }
    >
      {action === 'delete' ? (
        <div className="px-5 py-4 text-sm text-fg-muted border-b border-surface-2">
          This will permanently delete the scheduled task{' '}
          <strong className="text-fg">{name}</strong> and stop its schedule.
        </div>
      ) : null}

      {action === 'run_now' ? (
        <div className="px-5 py-3 text-sm text-fg-muted border-b border-surface-2">
          Runs <strong className="text-fg">{name}</strong> once, right now, as a
          headless scheduled run.
        </div>
      ) : null}

      {rows.length > 0 && (
        <dl className="px-5 py-3 border-b border-surface-2 space-y-1">
          {rows.map(({ label, value }) => (
            <div key={label} className="flex items-baseline gap-2 text-sm">
              <dt className="text-xs text-fg-subtle w-24 shrink-0">{label}</dt>
              <dd className="text-fg">{value}</dd>
            </div>
          ))}
        </dl>
      )}

      {action === 'create' || action === 'update' ? (
        <div className="px-5 py-3 border-b border-surface-2">
          <p className="text-xs text-fg-subtle mb-1">Prompt</p>
          <p className="text-sm text-fg whitespace-pre-wrap break-words">
            {prompt}
          </p>
        </div>
      ) : null}
    </ApprovalPanel>
  );
}
