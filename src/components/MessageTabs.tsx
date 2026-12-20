'use client';

import { getSuggestions } from '@/lib/actions';
import { cn } from '@/lib/utils';
import {
  BookCopy,
  ImagesIcon,
  Layers3,
  Plus,
  Sparkles,
  VideoIcon,
  LoaderCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocalStorageBoolean } from '@/lib/hooks/useLocalStorage';
import { Message } from './ChatWindow';
import MarkdownRenderer from './MarkdownRenderer';
import Copy from './MessageActions/Copy';
import Speak from './MessageActions/Speak';
import ModelInfoButton from './MessageActions/ModelInfo';
import Rewrite from './MessageActions/Rewrite';
import MessageSources from './MessageSources';
import SearchImages from './SearchImages';
import SearchVideos from './SearchVideos';
import MessageBoxLoading from './MessageBoxLoading';
import ComposerOptionRow from './MessageInputActions/ComposerOptionRow';
import { Document } from '@langchain/core/documents';
import { mapOutsideWidgets } from '@/lib/widgets/envelope';

type PanelType = 'sources' | 'images' | 'videos';

interface SearchTabsProps {
  chatHistory: Message[];
  /** The prompt this answers; absent for a writer-authored message. */
  query?: string;
  messageId: string;
  message: Message;
  isLast: boolean;
  loading: boolean;
  rewrite?: (messageId: string) => void;
  sendMessage: (
    message: string,
    options?: {
      messageId?: string;
      rewriteIndex?: number;
      suggestions?: string[];
    },
  ) => void;
  onThinkBoxToggle: (
    messageId: string,
    thinkBoxId: string,
    expanded: boolean,
  ) => void;
  gatheringSources?: Array<{
    searchQuery: string;
    sources: Document[];
  }>;
  isPrivateSession?: boolean;
  searchCapabilities?: {
    web: boolean;
    images: boolean;
    videos: boolean;
    autocomplete: boolean;
  };
}

const MessageTabs = ({
  chatHistory,
  query,
  messageId,
  message,
  isLast,
  loading,
  rewrite,
  sendMessage,
  onThinkBoxToggle,
  gatheringSources,
  isPrivateSession,
  searchCapabilities,
}: SearchTabsProps) => {
  const imagesAvailable = searchCapabilities?.images ?? false;
  const videosAvailable = searchCapabilities?.videos ?? false;
  const [openPanel, setOpenPanel] = useState<PanelType | null>(null);
  const [imageCount, setImageCount] = useState(0);
  const [videoCount, setVideoCount] = useState(0);
  const [imagesOpenedOnce, setImagesOpenedOnce] = useState(false);
  const [videosOpenedOnce, setVideosOpenedOnce] = useState(false);

  const togglePanel = (panel: PanelType) => {
    setOpenPanel((cur) => (cur === panel ? null : panel));
    if (panel === 'images') setImagesOpenedOnce(true);
    if (panel === 'videos') setVideosOpenedOnce(true);
  };
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);

  // Callback functions to update counts
  const updateImageCount = (count: number) => {
    setImageCount(count);
  };

  const updateVideoCount = (count: number) => {
    setVideoCount(count);
  };

  // Load suggestions handling
  const handleLoadSuggestions = useCallback(async () => {
    if (
      loadingSuggestions ||
      (message?.suggestions && message.suggestions.length > 0)
    )
      return;

    setLoadingSuggestions(true);
    try {
      const suggestions = await getSuggestions([...chatHistory, message]);
      // Update the message.suggestions property through parent component
      sendMessage('', { messageId: message.messageId, suggestions });
    } catch (error) {
      console.error('Error loading suggestions:', error);
    } finally {
      setLoadingSuggestions(false);
    }
  }, [loadingSuggestions, message, chatHistory, sendMessage]);

  // Process message content into rendered citations (speech is handled
  // server-side from the raw content by the TTS route).
  const parsedMessage = useMemo(() => {
    const regex = /\[(\d+)\]/g;
    let processedMessage = message.content;

    if (message.role === 'assistant' && processedMessage.includes('<think>')) {
      const openThinkTag = processedMessage.match(/<think>/g)?.length || 0;
      const closeThinkTag = processedMessage.match(/<\/think>/g)?.length || 0;

      if (openThinkTag > closeThinkTag) {
        processedMessage += '</think> <a> </a>'; // The extra <a> </a> is to prevent the think component from looking bad
      }
    }

    if (
      message.role === 'assistant' &&
      message?.sources &&
      message.sources.length > 0
    ) {
      // Widget envelopes are skipped: their payload is one line of JSON, and
      // splicing citation HTML into it destroys the widget. Executor/subagent
      // citations are numbered per-run anyway, so they wouldn't index into this
      // message's merged sources.
      return mapOutsideWidgets(processedMessage, (text) =>
        text.replace(regex, (_, capturedContent: string) => {
          const numbers = capturedContent
            .split(',')
            .map((numStr) => numStr.trim());

          const linksHtml = numbers
            .map((numStr) => {
              const number = parseInt(numStr);

              if (isNaN(number) || number <= 0) {
                return `[${numStr}]`;
              }

              const source = message.sources?.[number - 1];
              const url = source?.metadata?.url;

              if (url) {
                return `<a href="${url}" target="_blank" data-citation="${number}" className="bg-surface px-1 rounded-control ml-1 no-underline text-xs relative hover:bg-surface-2 transition-colors duration-150">${numStr}</a>`;
              } else {
                return `[${numStr}]`;
              }
            })
            .join('');

          return linksHtml;
        }),
      );
    }

    return processedMessage;
  }, [message.content, message.sources, message.role]);

  // Auto-read: when this is the last assistant message and it just finished
  // streaming (loading went true → false), kick off TTS if the user enabled
  // "Auto-read replies". Tracked via the React "adjust state during render"
  // pattern off the loading transition, so opening an existing chat or
  // reloading the page (loading stays false throughout) never auto-plays.
  const [autoReadEnabled] = useLocalStorageBoolean('ttsAutoplay', false);
  const [prevLoading, setPrevLoading] = useState(loading);
  const [autoPlaySpeech, setAutoPlaySpeech] = useState(false);
  if (prevLoading !== loading) {
    setPrevLoading(loading);
    if (prevLoading && !loading && isLast && message.role === 'assistant') {
      // Finished streaming — arm playback if enabled.
      if (autoReadEnabled) setAutoPlaySpeech(true);
    } else if (loading) {
      // A new turn started streaming — clear so the next completion re-arms.
      setAutoPlaySpeech(false);
    }
  }

  // Auto-suggest effect (similar to MessageBox)
  useEffect(() => {
    const autoSuggestions = localStorage.getItem('autoSuggestions');
    if (
      isLast &&
      message.role === 'assistant' &&
      !loading &&
      autoSuggestions === 'true'
    ) {
      void (async () => {
        await handleLoadSuggestions();
      })();
    }
  }, [isLast, loading, message.role, handleLoadSuggestions]);

  const hasSources = !!message.sources && message.sources.length > 0;

  const panelIconBtnClass = (active: boolean) =>
    cn(
      'flex items-center gap-1.5 px-2 py-1.5 rounded-surface border border-transparent text-sm transition-colors duration-150 focus-border-neutral',
      active
        ? 'bg-surface-2 text-accent'
        : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
    );

  return (
    <div className="flex flex-col w-full">
      <div>
        <div className="flex flex-col space-y-4 animate-fadeIn">
          {loading && isLast && (
            <MessageBoxLoading gatheringSources={gatheringSources} />
          )}
          {/* data-answer scopes the open-time scroll anchor (see Chat.tsx) to
              the answer body, so it never lands on the footer below it. */}
          <div data-answer>
            <MarkdownRenderer
              content={parsedMessage}
              className="px-4"
              messageId={message.messageId}
              expandedThinkBoxes={message.expandedThinkBoxes}
              onThinkBoxToggle={onThinkBoxToggle}
              showThinking={true}
              sources={message.sources}
              widgets
            />
          </div>
          {loading && isLast ? null : (
            <div className="flex flex-row items-center justify-between w-full px-4 py-4">
              <div className="flex flex-row items-center space-x-1">
                {rewrite && (
                  <Rewrite rewrite={rewrite} messageId={message.messageId} />
                )}
                {(message.modelStats || message.modelConfig) && (
                  <ModelInfoButton
                    modelStats={message.modelStats ?? null}
                    modelConfig={message.modelConfig}
                  />
                )}
                {hasSources && (
                  <button
                    type="button"
                    onClick={() => togglePanel('sources')}
                    className={panelIconBtnClass(openPanel === 'sources')}
                    title="Sources"
                    aria-pressed={openPanel === 'sources'}
                  >
                    <BookCopy size={18} />
                    <span className="text-xs">{message.sources!.length}</span>
                  </button>
                )}
                {imagesAvailable && query !== undefined && (
                  <button
                    type="button"
                    onClick={() => togglePanel('images')}
                    className={panelIconBtnClass(openPanel === 'images')}
                    title="Images"
                    aria-pressed={openPanel === 'images'}
                  >
                    <ImagesIcon size={18} />
                    {imageCount > 0 && (
                      <span className="text-xs">{imageCount}</span>
                    )}
                  </button>
                )}
                {videosAvailable && query !== undefined && (
                  <button
                    type="button"
                    onClick={() => togglePanel('videos')}
                    className={panelIconBtnClass(openPanel === 'videos')}
                    title="Videos"
                    aria-pressed={openPanel === 'videos'}
                  >
                    <VideoIcon size={18} />
                    {videoCount > 0 && (
                      <span className="text-xs">{videoCount}</span>
                    )}
                  </button>
                )}
              </div>
              <div className="flex flex-row items-center space-x-1">
                <Copy initialMessage={message.content} message={message} />
                <Speak
                  markdown={message.content}
                  messageId={message.messageId}
                  autoPlay={autoPlaySpeech}
                />
              </div>
            </div>
          )}
          {loading && isLast && (
            <div className="pl-3 flex items-center justify-start">
              <div className="flex space-x-1">
                <div className="w-1.5 h-1.5 bg-fg/40 rounded-pill animate-[high-bounce_1s_infinite] [animation-delay:-0.3s]"></div>
                <div className="w-1.5 h-1.5 bg-fg/40 rounded-pill animate-[high-bounce_1s_infinite] [animation-delay:-0.15s]"></div>
                <div className="w-1.5 h-1.5 bg-fg/40 rounded-pill animate-[high-bounce_1s_infinite]"></div>
              </div>
            </div>
          )}

          {openPanel === 'sources' && hasSources && (
            <div className="px-4 pb-4 animate-fadeIn">
              {message.searchQuery && (
                <div className="mb-4 text-sm bg-surface rounded-surface p-3">
                  <span className="font-medium text-fg-subtle">
                    Search query:
                  </span>{' '}
                  {message.searchUrl ? (
                    <a
                      href={message.searchUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:underline"
                    >
                      {message.searchQuery}
                    </a>
                  ) : (
                    <span>{message.searchQuery}</span>
                  )}
                </div>
              )}
              <MessageSources sources={message.sources!} />
            </div>
          )}

          {imagesOpenedOnce && query !== undefined && (
            <div
              className={cn(
                'px-3 pb-3 animate-fadeIn',
                openPanel === 'images' ? 'block' : 'hidden',
              )}
            >
              <SearchImages
                query={query}
                chatHistory={chatHistory}
                messageId={messageId}
                onImagesLoaded={updateImageCount}
                isPrivate={isPrivateSession}
              />
            </div>
          )}

          {videosOpenedOnce && query !== undefined && (
            <div
              className={cn(
                'px-3 pb-3 animate-fadeIn',
                openPanel === 'videos' ? 'block' : 'hidden',
              )}
            >
              <SearchVideos
                query={query}
                chatHistory={chatHistory}
                messageId={messageId}
                onVideosLoaded={updateVideoCount}
                isPrivate={isPrivateSession}
              />
            </div>
          )}

          {isLast && message.role === 'assistant' && !loading && (
            <>
              <div className="border-t border-surface-2 px-4 pt-4 mt-4">
                <div className="flex flex-row items-center space-x-2 mb-3">
                  <Layers3 size={20} />
                  <h3 className="text-xl font-medium">Related</h3>

                  {(!message.suggestions ||
                    message.suggestions.length === 0) && (
                    <button
                      type="button"
                      onClick={handleLoadSuggestions}
                      disabled={loadingSuggestions}
                      className="px-4 py-2 flex flex-row items-center justify-center space-x-2 rounded-surface border border-transparent bg-surface hover:bg-surface-2 transition-colors duration-150 focus-border-neutral"
                    >
                      {loadingSuggestions ? (
                        <LoaderCircle
                          size={16}
                          className="animate-spin text-accent"
                        />
                      ) : (
                        <Sparkles size={16} />
                      )}
                      <span>
                        {loadingSuggestions
                          ? 'Loading suggestions...'
                          : 'Load suggestions'}
                      </span>
                    </button>
                  )}
                </div>

                {message.suggestions && message.suggestions.length > 0 && (
                  <div className="flex flex-col space-y-3 mt-2">
                    {message.suggestions.map((suggestion, i) => (
                      <div className="flex flex-col space-y-3 text-sm" key={i}>
                        <div className="h-px w-full bg-surface-2" />
                        <ComposerOptionRow
                          selected={false}
                          mode="none"
                          label={suggestion}
                          trailing={
                            <Plus size={20} className="shrink-0 text-accent" />
                          }
                          onClick={() => sendMessage(suggestion)}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default MessageTabs;
