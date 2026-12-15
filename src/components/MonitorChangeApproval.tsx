'use client';

import { useState, useCallback } from 'react';
import { Button } from '@/components/ui/Button';
import ApprovalPanel, { ApprovalChip } from '@/components/ui/ApprovalPanel';
import { DiffTable, computeDiff } from '@/components/ui/DiffTable';
import { Check, Radar } from 'lucide-react';
import type { PendingMonitorChangeApproval } from '@/lib/streaming/chatState';

const STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  paused: 'Paused',
  completed: 'Completed',
};

const cadenceLine = (cron?: string, summary?: string) =>
  !summary || summary === cron ? cron : `${summary} (${cron})`;

export function MonitorChangeApproval({
  approval,
  onDecide,
  onDismiss,
}: {
  approval: PendingMonitorChangeApproval;
  onDecide: (
    approvalId: string,
    decision: 'accept' | 'reject',
    freeformText?: string,
  ) => void;
  onDismiss?: () => void;
}) {
  const [submitted, setSubmitted] = useState(false);
  const { approvalId, title, reason, cadence } = approval;
  const { from, to } = approval.change;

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

  const rows: { label: string; from?: string; to?: string }[] = [];
  if (to.cronExpression !== undefined)
    rows.push({
      label: 'Cadence',
      from: cadenceLine(from.cronExpression, cadence?.from),
      to: cadenceLine(to.cronExpression, cadence?.to),
    });
  if (to.timezone !== undefined)
    rows.push({ label: 'Timezone', from: from.timezone, to: to.timezone });
  if (to.status !== undefined)
    rows.push({
      label: 'Status',
      from: from.status && STATUS_LABELS[from.status],
      to: STATUS_LABELS[to.status],
    });

  return (
    <ApprovalPanel
      icon={Radar}
      title="Change monitor"
      chips={<ApprovalChip>{title}</ApprovalChip>}
      onDismiss={() => handleDecide('reject')}
      rejection={{ onSubmit: (text) => handleDecide('reject', text) }}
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
      <p className="px-5 py-3 text-sm text-fg-muted border-b border-surface-2">
        {reason}
      </p>

      {rows.length > 0 && (
        <dl className="px-5 py-3 border-b border-surface-2 space-y-1">
          {rows.map((row) => (
            <div key={row.label} className="flex items-baseline gap-2 text-sm">
              <dt className="text-xs text-fg-subtle w-24 shrink-0">
                {row.label}
              </dt>
              <dd className="text-fg">
                <span className="text-fg-muted">{row.from}</span> → {row.to}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {to.prompt !== undefined && (
        <div className="border-b border-surface-2">
          <p className="text-xs text-fg-subtle px-5 pt-2">Prompt</p>
          <DiffTable lines={computeDiff(from.prompt ?? '', to.prompt)} />
        </div>
      )}
    </ApprovalPanel>
  );
}
