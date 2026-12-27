import type { LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/Badge';
import { filterChipClasses } from '@/components/ui/FilterChip';

export interface TabItem {
  key: string;
  label: string;
  icon?: LucideIcon;
  href?: string;
  /** Compact count pill after the label, shown when greater than zero. */
  badge?: number;
  /** Replace (rather than push) the history entry, so toggling tabs doesn't stack up. */
  replace?: boolean;
  onClick?: () => void;
}

export function Tabs({
  items,
  activeKey,
  'aria-label': ariaLabel,
  className,
}: {
  items: TabItem[];
  activeKey: string;
  'aria-label'?: string;
  className?: string;
}) {
  if (items.length === 0) return null;

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn('flex items-center gap-2', className)}
    >
      {items.map((item) => {
        const active = item.key === activeKey;
        const cls = filterChipClasses(active, 'md');
        const content = (
          <>
            {item.icon && <item.icon size={15} />}
            {item.label}
            {item.badge != null && item.badge > 0 && (
              <Badge tone="accent" size="compact">
                {item.badge}
              </Badge>
            )}
          </>
        );

        if (item.href) {
          return (
            <Link
              key={item.key}
              href={item.href}
              replace={item.replace}
              role="tab"
              aria-selected={active}
              aria-current={active ? 'page' : undefined}
              className={cls}
            >
              {content}
            </Link>
          );
        }
        return (
          <button
            key={item.key}
            type="button"
            onClick={item.onClick}
            role="tab"
            aria-selected={active}
            className={cls}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
}
