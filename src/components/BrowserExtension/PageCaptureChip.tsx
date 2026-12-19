import { Globe, X } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import { cn } from '@/lib/utils';

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** An attached browser page: on a user message, or pending in the composer. */
export default function PageCaptureChip({
  url,
  title,
  truncated,
  onRemove,
}: {
  url: string;
  title: string;
  truncated: boolean;
  onRemove?: () => void;
}) {
  return (
    <div
      data-testid="page-capture-chip"
      className={cn(
        'flex min-w-0 items-center gap-2 rounded-control border border-surface-2 bg-surface-2 py-0.5 pl-2 text-xs text-fg-muted',
        !onRemove && 'pr-2',
      )}
    >
      <Globe size={12} className="shrink-0 text-accent" aria-hidden />
      <span className="min-w-0 truncate text-fg" title={url}>
        {title}
      </span>
      <span className="shrink-0 text-fg-subtle">{hostOf(url)}</span>
      {truncated && <span className="shrink-0 text-fg-subtle">truncated</span>}
      {onRemove && (
        <IconButton
          icon={X}
          iconSize={12}
          label="Remove attached page"
          onClick={onRemove}
        />
      )}
    </div>
  );
}
