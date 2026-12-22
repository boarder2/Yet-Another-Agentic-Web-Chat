import { Document } from '@langchain/core/documents';
import { useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useLocalStorageBoolean } from '@/lib/hooks/useLocalStorage';
import { cn } from '@/lib/utils';
import { sourceName } from '@/lib/utils/sources';
import MessageSource from './MessageSource';

interface CitationLinkProps {
  number: string;
  source?: Document;
  /** The part of the source closest to the claim. */
  passage?: string;
  url?: string;
}

const CitationLink = ({ number, source, passage, url }: CitationLinkProps) => {
  const [passagesEnabled] = useLocalStorageBoolean(
    'citationPassagesEnabled',
    true,
  );
  const [showTooltip, setShowTooltip] = useState(false);
  const [tooltipPosition, setTooltipPosition] = useState({
    x: 0,
    y: 0,
    below: false,
  });
  const spanRef = useRef<HTMLSpanElement>(null);

  const label = source ? sourceName(source) : number;

  const linkContent = (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${label}, source ${number}`}
      className="inline-block max-w-40 truncate align-middle bg-surface px-1 rounded-control ml-1 no-underline text-xs text-fg-muted relative hover:bg-surface-2 transition-colors duration-150 border border-surface-2"
    >
      {label}
    </a>
  );

  const handleMouseEnter = () => {
    if (spanRef.current) {
      const rect = spanRef.current.getBoundingClientRect();
      const below = rect.top < window.innerHeight / 2;
      setTooltipPosition({
        x: rect.left + rect.width / 2,
        y: below ? rect.bottom + 8 : rect.top - 8,
        below,
      });
      setShowTooltip(true);
    }
  };

  const handleMouseLeave = () => {
    setShowTooltip(false);
  };

  // If we have source data, wrap with tooltip
  if (source) {
    return (
      <>
        <span
          ref={spanRef}
          className="relative inline-block"
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
        >
          {linkContent}
        </span>

        {showTooltip &&
          typeof window !== 'undefined' &&
          createPortal(
            <div
              className="fixed z-50 animate-in fade-in-0 duration-150"
              style={{
                left: tooltipPosition.x,
                top: tooltipPosition.y,
                transform: `translate(-50%, ${tooltipPosition.below ? '0' : '-100%'})`,
              }}
            >
              <div className="bg-surface border rounded-surface border-surface-2 shadow-raised w-96">
                <MessageSource
                  source={source}
                  number={Number(number)}
                  passage={passagesEnabled ? passage : undefined}
                  className="shadow-none border-none bg-transparent hover:bg-transparent cursor-pointer"
                />
              </div>
              {/* Tooltip arrow */}
              <div
                className={cn(
                  'absolute left-1/2 -translate-x-1/2 w-0 h-0 border-4 border-transparent',
                  tooltipPosition.below
                    ? 'bottom-full border-b-surface-2'
                    : 'top-full border-t-surface-2',
                )}
              ></div>
            </div>,
            document.body,
          )}
      </>
    );
  }

  // Otherwise, just return the plain link
  return linkContent;
};

export default CitationLink;
