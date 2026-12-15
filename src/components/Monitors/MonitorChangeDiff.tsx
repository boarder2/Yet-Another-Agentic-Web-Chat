import { DiffTable, computeDiff } from '@/components/ui/DiffTable';
import { changeRows } from '@/lib/monitors/display';
import type { MonitorSettingsPatch } from '@/lib/widgets/envelope';

/** A monitor change as before → after rows, with the prompt as a line diff. */
export default function MonitorChangeDiff({
  change,
  cadence,
}: {
  change: { from: MonitorSettingsPatch; to: MonitorSettingsPatch };
  cadence?: { from: string; to: string };
}) {
  const rows = changeRows(change, cadence);
  return (
    <>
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

      {change.to.prompt !== undefined && (
        <div className="border-b border-surface-2">
          <p className="text-xs text-fg-subtle px-5 pt-2">Prompt</p>
          <DiffTable
            lines={computeDiff(change.from.prompt ?? '', change.to.prompt)}
          />
        </div>
      )}
    </>
  );
}
