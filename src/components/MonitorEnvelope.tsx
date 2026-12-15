import { Card } from '@/components/ui/Card';
import type {
  MonitorNoticePayload,
  ParsedWidget,
} from '@/lib/widgets/envelope';

type MonitorWidget = Extract<
  ParsedWidget,
  { kind: 'monitor_check' | 'monitor_notice' | 'monitor_proposal' }
>;

function noticeText({ change }: MonitorNoticePayload): string {
  const { from, to } = change;
  if (to.status) return `Monitor ${to.status}`;
  return `Monitor cadence changed from ${from.cronExpression} to ${to.cronExpression}`;
}

/** A writer-authored monitor entry in its main chat. */
const MonitorEnvelope = ({ widget }: { widget: MonitorWidget }) => {
  if (widget.kind === 'monitor_check') return null;
  return (
    <Card className="my-3 px-3 py-2 text-sm text-fg-muted">
      {widget.kind === 'monitor_notice'
        ? `${noticeText(widget.payload)}: ${widget.payload.reason}`
        : 'The monitor proposed a change that awaits your decision.'}
    </Card>
  );
};

export default MonitorEnvelope;
