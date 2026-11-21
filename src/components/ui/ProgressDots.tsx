import { cn } from '@/lib/utils';

/**
 * Indeterminate progress: five dots stream across the track. The dot size is
 * the track height; color is `currentColor` (default accent). Size the width
 * with `className`.
 */
export function ProgressDots({
  label = 'Working',
  className,
}: {
  label?: string;
  className?: string;
}) {
  return (
    <span
      role="progressbar"
      aria-label={label}
      className={cn(
        'relative block h-1 overflow-hidden text-accent',
        className,
      )}
    >
      {[0, 1, 2, 3, 4].map((i) => (
        <span
          key={i}
          className="progress-dot"
          style={{ animationDelay: `${i * 0.14}s` }}
        />
      ))}
    </span>
  );
}
