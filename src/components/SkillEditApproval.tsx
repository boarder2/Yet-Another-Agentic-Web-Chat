'use client';

import { useState, useCallback } from 'react';
import { Button } from '@/components/ui/Button';
import ApprovalPanel, { ApprovalChip } from '@/components/ui/ApprovalPanel';
import { DiffTable, computeDiff } from '@/components/ui/DiffTable';
import { BookOpen, Check } from 'lucide-react';

export type { PendingSkillEditApproval } from '@/lib/streaming/chatState';

export function SkillEditApproval({
  approvalId,
  action,
  name,
  oldDescription,
  newDescription,
  oldContent,
  newContent,
  scope,
  newScope,
  oldDisableModelInvocation,
  disableModelInvocation,
  onDecide,
  onDismiss,
}: {
  approvalId: string;
  action: 'create' | 'update' | 'delete';
  name: string;
  oldDescription: string;
  newDescription: string;
  oldContent: string;
  newContent: string;
  scope: 'global' | 'workspace';
  newScope?: 'global' | 'workspace';
  oldDisableModelInvocation?: boolean;
  disableModelInvocation?: boolean;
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

  const actionLabel =
    action === 'create'
      ? 'Create skill'
      : action === 'update'
        ? 'Update skill'
        : 'Delete skill';

  const showDiff =
    action !== 'delete' &&
    (oldContent !== newContent || oldDescription !== newDescription);

  // Not every skill edit is a text edit: a scope move or an auto-invocation
  // flip leaves both diffs empty, so they get spelled out as their own rows —
  // otherwise the panel asks for approval of nothing visible.
  const invocationLabel = (disabled?: boolean) =>
    disabled ? 'slash command only' : 'model + slash command';
  const changes: { label: string; value: string }[] = [];
  if (action !== 'delete') {
    if (newScope && newScope !== scope)
      changes.push({ label: 'Scope', value: `${scope} → ${newScope}` });
    if (
      oldDisableModelInvocation !== undefined &&
      disableModelInvocation !== undefined &&
      oldDisableModelInvocation !== disableModelInvocation
    )
      changes.push({
        label: 'Invocation',
        value: `${invocationLabel(oldDisableModelInvocation)} → ${invocationLabel(disableModelInvocation)}`,
      });
  }

  return (
    <ApprovalPanel
      icon={BookOpen}
      title={actionLabel}
      chips={
        <>
          <ApprovalChip>{name}</ApprovalChip>
          <span className="shrink-0 text-xs text-fg-subtle bg-surface-2 px-2 py-0.5 rounded-pill">
            {scope}
          </span>
        </>
      }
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
          This will permanently delete the skill <strong>{name}</strong>.
        </div>
      ) : null}

      {changes.length > 0 && (
        <dl className="px-5 py-3 border-b border-surface-2 space-y-1">
          {changes.map(({ label, value }) => (
            <div key={label} className="flex items-baseline gap-2 text-sm">
              <dt className="text-xs text-fg-subtle w-20 shrink-0">{label}</dt>
              <dd className="text-fg">{value}</dd>
            </div>
          ))}
        </dl>
      )}

      {action !== 'delete' && !showDiff && changes.length === 0 && (
        <div className="px-5 py-4 text-sm text-fg-muted border-b border-surface-2">
          No changes — <strong className="text-fg">{name}</strong> already
          matches this proposal.
        </div>
      )}

      {action !== 'delete' && showDiff ? (
        <div className="border-b border-surface-2">
          {oldDescription !== newDescription && (
            <div className="px-5 py-2 border-b border-surface-2">
              <p className="text-xs text-fg-subtle mb-1">Description</p>
              <DiffTable lines={computeDiff(oldDescription, newDescription)} />
            </div>
          )}
          {oldContent !== newContent && (
            <div>
              <p className="text-xs text-fg-subtle px-5 pt-2">Content</p>
              <DiffTable lines={computeDiff(oldContent, newContent)} />
            </div>
          )}
        </div>
      ) : null}
    </ApprovalPanel>
  );
}
