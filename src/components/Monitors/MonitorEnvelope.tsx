'use client';

import Link from 'next/link';
import { Check, Radar, Undo2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import Badge from '@/components/ui/Badge';
import MonitorChangeDiff from './MonitorChangeDiff';
import {
  useMonitor,
  useMonitorChecks,
  useMonitorProposal,
  useMonitorRevisions,
  useResolveMonitorProposal,
  useRevertMonitorRevision,
} from '@/lib/hooks/api/useMonitors';
import {
  monitorChatHref,
  noticeHeadline,
  noticeState,
} from '@/lib/monitors/display';
import type {
  MonitorCheckPayload,
  MonitorNoticePayload,
  MonitorProposalPayload,
  ParsedWidget,
} from '@/lib/widgets/envelope';

type MonitorWidget = Extract<
  ParsedWidget,
  { kind: 'monitor_check' | 'monitor_notice' | 'monitor_proposal' }
>;

const linkClass =
  'border border-transparent text-xs text-fg-subtle hover:text-accent transition-colors duration-150 focus-border-neutral';

/** A link to a check's transcript, or a note once it has been purged. */
function CheckTranscriptLink({
  monitorId,
  checkId,
}: {
  monitorId: string;
  checkId: string;
}) {
  const { data: monitor } = useMonitor(monitorId);
  const { data: checks } = useMonitorChecks(monitorId);
  if (!monitor || !checks) return null;
  const check = checks.find((c) => c.id === checkId);
  if (!check?.chatId || !check.chatExists)
    return <span className="text-xs text-fg-subtle">Transcript purged</span>;
  return (
    <Link
      href={monitorChatHref(check.chatId, monitor.workspaceId)}
      className={linkClass}
    >
      View check transcript
    </Link>
  );
}

function MonitorCheck({ id, monitorId }: MonitorCheckPayload) {
  return (
    <div className="my-3 flex items-center gap-1.5 text-fg-subtle">
      <Radar size={14} className="shrink-0" aria-hidden />
      <CheckTranscriptLink monitorId={monitorId} checkId={id} />
    </div>
  );
}

function MonitorNotice({
  monitorId,
  revision,
  change,
  reason,
  checkId,
}: MonitorNoticePayload) {
  const { data: monitor } = useMonitor(monitorId);
  const { data: revisions } = useMonitorRevisions(monitorId);
  const revert = useRevertMonitorRevision();
  const state =
    monitor &&
    noticeState(
      revision,
      monitor.revision,
      revisions?.find((r) => r.revision === revision + 1)?.source,
    );

  return (
    <Card className="my-3 px-4 py-3 space-y-2" data-monitor-notice>
      <div className="flex items-center gap-2 text-sm font-medium">
        <Radar size={16} className="shrink-0 text-accent" aria-hidden />
        {noticeHeadline(change)}
      </div>
      <p className="text-sm text-fg-muted">{reason}</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {checkId ? (
          <CheckTranscriptLink monitorId={monitorId} checkId={checkId} />
        ) : (
          <span />
        )}
        {state === 'undone' ? (
          <Badge>Undone</Badge>
        ) : (
          <div className="flex items-center gap-2">
            {state === 'superseded' && (
              <span className="text-xs text-fg-subtle">
                A later change replaced this one.
              </span>
            )}
            <Button
              size="sm"
              icon={Undo2}
              disabled={state !== 'latest'}
              loading={revert.isPending}
              onClick={() =>
                revert.mutate(
                  { id: monitorId, revision },
                  { onError: (err) => toast.error(err.message) },
                )
              }
            >
              Undo
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

const PROPOSAL_STATES = {
  accepted: { label: 'Accepted', tone: 'success' },
  declined: { label: 'Declined', tone: 'default' },
  stale: { label: 'Outdated', tone: 'warning' },
} as const;

function MonitorProposal({ id, monitorId }: MonitorProposalPayload) {
  const { data } = useMonitorProposal(monitorId, id);
  const resolve = useResolveMonitorProposal();
  if (!data) return null;

  const { proposal, change, cadence, currentRevision } = data;
  const status =
    proposal.status === 'pending' && currentRevision !== proposal.baseRevision
      ? 'stale'
      : proposal.status;
  const decide = (decision: 'accept' | 'decline') =>
    resolve.mutate(
      { id: monitorId, proposalId: id, decision },
      { onError: (err) => toast.error(err.message) },
    );

  return (
    <Card className="my-3 overflow-hidden" data-monitor-proposal>
      <div className="flex items-center gap-2 px-5 py-3 border-b border-surface-2 text-sm font-medium">
        <Radar size={16} className="shrink-0 text-accent" aria-hidden />
        <span className="flex-1">Proposed monitor change</span>
        {status !== 'pending' && (
          <Badge tone={PROPOSAL_STATES[status].tone}>
            {PROPOSAL_STATES[status].label}
          </Badge>
        )}
      </div>
      <p className="px-5 py-3 text-sm text-fg-muted border-b border-surface-2">
        {proposal.reason}
      </p>
      <MonitorChangeDiff change={change} cadence={cadence} />
      <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-3">
        {status === 'stale' && (
          <span className="mr-auto text-xs text-fg-subtle">
            The monitor changed since this was proposed.
          </span>
        )}
        {status === 'pending' && (
          <>
            <Button
              size="sm"
              variant="ghost"
              icon={X}
              disabled={resolve.isPending}
              onClick={() => decide('decline')}
            >
              Decline
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={Check}
              loading={resolve.isPending}
              onClick={() => decide('accept')}
            >
              Accept
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}

/** A writer-authored monitor entry in its main chat. */
const MonitorEnvelope = ({ widget }: { widget: MonitorWidget }) => {
  switch (widget.kind) {
    case 'monitor_check':
      return <MonitorCheck {...widget.payload} />;
    case 'monitor_notice':
      return <MonitorNotice {...widget.payload} />;
    case 'monitor_proposal':
      return <MonitorProposal {...widget.payload} />;
  }
};

export default MonitorEnvelope;
