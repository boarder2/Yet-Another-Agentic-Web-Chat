/* eslint-disable @next/next/no-img-element */
import { PlayCircle } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Message } from './ChatWindow';
import { useImageLightbox } from '@/components/ui/ImageLightboxProvider';
import { videoSlide } from '@/lib/lightbox/slides';
import { DEFAULT_CONTEXT_WINDOW } from '@/lib/models/presets';
import { clientFetch } from '@/lib/api/client';

type Video = {
  url: string;
  img_src: string;
  title: string;
  iframe_src: string;
};

const Searchvideos = ({
  query,
  chatHistory,
  messageId,
  onVideosLoaded,
  isPrivate,
}: {
  query: string;
  chatHistory: Message[];
  messageId: string;
  onVideosLoaded?: (count: number) => void;
  isPrivate?: boolean;
}) => {
  const [videos, setVideos] = useState<Video[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [displayLimit, setDisplayLimit] = useState(10); // Initially show only 10 videos
  const loadedMessageIdsRef = useRef<Set<string>>(new Set());
  const { openImage } = useImageLightbox();

  const slides = useMemo(
    () =>
      (videos ?? []).map((video) =>
        videoSlide({ poster: video.img_src, iframeSrc: video.iframe_src }),
      ),
    [videos],
  );

  // Function to show more videos when the Show More button is clicked
  const handleShowMore = () => {
    // If we're already showing all videos, don't do anything
    if (videos && displayLimit >= videos.length) return;

    // Otherwise, increase the display limit by 10, or show all videos
    setDisplayLimit((prev) =>
      videos ? Math.min(prev + 10, videos.length) : prev,
    );
  };

  useEffect(() => {
    // Skip fetching if videos are already loaded for this message
    if (loadedMessageIdsRef.current.has(messageId)) {
      return;
    }

    const fetchVideos = async () => {
      setLoading(true);

      const chatModelProvider = localStorage.getItem('chatModelProvider');
      const chatModel = localStorage.getItem('chatModel');
      const contextWindowSize = parseInt(
        localStorage.getItem('contextWindowSize') ||
          String(DEFAULT_CONTEXT_WINDOW),
        10,
      );

      // Get selected system prompt IDs from localStorage
      const storedPromptIds = localStorage.getItem('selectedSystemPromptIds');
      let selectedSystemPromptIds: string[] = [];
      if (storedPromptIds) {
        try {
          selectedSystemPromptIds = JSON.parse(storedPromptIds);
        } catch (e) {
          console.error(
            'Failed to parse selectedSystemPromptIds from localStorage',
            e,
          );
        }
      }

      try {
        const res = await clientFetch(`/api/videos`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            query: query,
            chatHistory: chatHistory,
            chatModel:
              chatModelProvider !== null || chatModel !== null
                ? {
                    provider: chatModelProvider ?? '',
                    model: chatModel ?? '',
                    contextWindowSize,
                  }
                : undefined,
            selectedSystemPromptIds: selectedSystemPromptIds,
            isPrivate,
          }),
        });

        const data = await res.json();

        const videos = data.videos ?? [];
        setVideos(videos);
        if (onVideosLoaded && videos.length > 0) {
          onVideosLoaded(videos.length);
        }
        // Mark as loaded to prevent refetching
        loadedMessageIdsRef.current.add(messageId);
      } catch (error) {
        console.error('Error fetching videos:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchVideos();
  }, [query, messageId, chatHistory, onVideosLoaded, isPrivate]);

  return (
    <>
      {loading && (
        <div className="grid grid-cols-2 gap-2">
          {[...Array(4)].map((_, i) => (
            <div
              key={i}
              className="bg-surface-2 h-32 w-full rounded-surface animate-pulse aspect-video object-cover"
            />
          ))}
        </div>
      )}
      {videos !== null && videos.length > 0 && (
        <>
          <div
            className="grid grid-cols-2 gap-2"
            key={`video-results-${messageId}`}
          >
            {videos.slice(0, displayLimit).map((video, i) => (
              <button
                type="button"
                onClick={(event) => {
                  openImage({ slides, index: i, trigger: event.currentTarget });
                }}
                aria-label={`Open video ${video.title}`}
                className="relative cursor-pointer border border-transparent p-0 transition-transform duration-200 active:scale-95 hover:scale-[1.02] focus-border-neutral"
                key={i}
              >
                <img
                  src={video.img_src}
                  alt={video.title}
                  className="relative h-full w-full aspect-video object-cover rounded-surface"
                />
                <div className="absolute bottom-1 right-1 flex flex-row items-center space-x-1 rounded-control bg-bg/70 text-fg-muted px-2 py-1">
                  <PlayCircle size={15} />
                  <p className="text-xs">Video</p>
                </div>
              </button>
            ))}
          </div>
          {videos.length > displayLimit && (
            <div className="flex justify-center mt-4">
              <button
                type="button"
                onClick={handleShowMore}
                className="px-4 py-2 bg-surface hover:bg-surface-2 text-fg-muted hover:text-fg rounded-control transition-colors duration-150 flex items-center space-x-2 border border-surface-2 focus-border-neutral"
              >
                <span>Show More Videos</span>
                <span className="text-sm text-fg-subtle">
                  ({displayLimit} of {videos.length})
                </span>
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
};

export default Searchvideos;
