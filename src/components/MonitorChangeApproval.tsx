'use client';

import { useState, useCallback } from 'react';
import { Button } from '@/components/ui/Button';
import ApprovalPanel, { ApprovalChip } from '@/components/ui/ApprovalPanel';
import MonitorChangeDiff from '@/components/Monitors/MonitorChangeDiff';
import { Check, Radar } from 'lucide-react';
import type { PendingMonitorChangeApproval } from '@/lib/streaming/chatState';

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
  const { approvalId, title } = approval;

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

  return (
    <ApprovalPanel
      icon={Radar}
      title={approval.op === 'create' ? 'Create monitor' : 'Change monitor'}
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
        {approval.op === 'create'
          ? `Checks run with ${approval.chatModel.name}; the first one starts once you accept.`
          : approval.reason}
      </p>

      {approval.op === 'create' ? (
        <MonitorChangeDiff
          change={{
            from: {},
            to: {
              cronExpression: approval.cronExpression,
              timezone: approval.timezone,
              ...(approval.oneOffChecks && { oneOffChecks: true }),
              prompt: approval.prompt,
            },
          }}
        />
      ) : (
        <MonitorChangeDiff
          change={approval.change}
          cadence={approval.cadence}
        />
      )}
    </ApprovalPanel>
  );
}
