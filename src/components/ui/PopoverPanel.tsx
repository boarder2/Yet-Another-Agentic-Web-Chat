import {
  PopoverPanel as HeadlessPopoverPanel,
  type PopoverPanelProps,
} from '@headlessui/react';
import { cn } from '@/lib/utils';

/**
 * Headless UI's panel that fades in. It closes instantly because its own
 * transitions deadlock when a panel closes mid-enter, stranding an invisible
 * copy (tailwindlabs/headlessui#3892).
 */
export default function PopoverPanel({
  className,
  ...props
}: Omit<PopoverPanelProps, 'className'> & {
  className?: string;
  transition?: never;
}) {
  return (
    <HeadlessPopoverPanel
      className={cn(
        'transition-opacity duration-150 starting:opacity-0',
        className,
      )}
      {...props}
    />
  );
}
