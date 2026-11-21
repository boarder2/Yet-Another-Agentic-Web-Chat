import { Globe, MessageCircle, Pencil } from 'lucide-react';
import {
  Popover,
  PopoverButton,
  PopoverPanel,
  Transition,
} from '@headlessui/react';
import { Fragment } from 'react';
import { focusModes as focusModeDefinitions } from '@/lib/focusModes';
import ComposerActionButton from '@/components/MessageInputActions/ComposerActionButton';
import ComposerOptionRow from '@/components/MessageInputActions/ComposerOptionRow';
import ComposerPopover from '@/components/MessageInputActions/ComposerPopover';
import { swivelTransition } from '@/lib/motion';

const focusModes = focusModeDefinitions.map((mode) => ({
  ...mode,
  icon:
    mode.key === 'webSearch' ? (
      <Globe size={20} className="text-accent" />
    ) : mode.key === 'chat' ? (
      <MessageCircle size={20} className="text-accent" />
    ) : (
      <Pencil size={20} className="text-accent" />
    ),
}));

const Focus = ({
  focusMode,
  setFocusMode,
}: {
  focusMode: string;
  setFocusMode: (mode: string) => void;
}) => {
  const currentMode = focusModes.find((mode) => mode.key === focusMode);

  return (
    <Popover className="relative">
      {({ open }) => (
        <>
          <PopoverButton
            as={ComposerActionButton}
            geometry="compact"
            configured={focusMode !== 'webSearch'}
            open={open}
            title="Focus Mode"
            aria-label="Focus mode"
          >
            {currentMode?.icon ?? <Globe size={18} />}
          </PopoverButton>
          <Transition as={Fragment} {...swivelTransition}>
            <PopoverPanel className="absolute left-0 z-20 w-72 transform bottom-full mb-2 overflow-hidden">
              <ComposerPopover
                title="Focus Mode"
                description="Choose how to search"
              >
                <div className="max-h-60 overflow-y-auto p-1.5">
                  {focusModes.map((mode) => (
                    <ComposerOptionRow
                      key={mode.key}
                      selected={focusMode === mode.key}
                      mode="radio"
                      leading={mode.icon}
                      label={mode.title}
                      description={mode.description}
                      onClick={() => setFocusMode(mode.key)}
                    />
                  ))}
                </div>
              </ComposerPopover>
            </PopoverPanel>
          </Transition>
        </>
      )}
    </Popover>
  );
};

export default Focus;
