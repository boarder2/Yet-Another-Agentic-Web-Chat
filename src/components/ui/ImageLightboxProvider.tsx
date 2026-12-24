'use client';

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Slide } from 'yet-another-react-lightbox';
import ImageLightbox from './ImageLightbox';

export type OpenImageOptions = {
  /** Slides to page through, in document order. */
  slides: readonly Slide[];
  /** Slide to open on; defaults to the first. */
  index?: number;
  /** Element to hand focus back to when the viewer closes. */
  trigger?: HTMLElement | null;
};

interface ImageLightboxContextValue {
  openImage: (options: OpenImageOptions) => void;
}

const ImageLightboxContext = createContext<ImageLightboxContextValue | null>(
  null,
);

// Renderers used outside the provider (isolated unit renders, the static-markup
// paths) get a no-op opener rather than a thrown error.
const UNMOUNTED: ImageLightboxContextValue = { openImage: () => {} };

/**
 * Mounts a single app-wide image viewer and exposes {@link useImageLightbox} so
 * any image can open it without owning viewer state. The trigger element is
 * remembered because the library only restores the `relatedTarget` it happened
 * to see, which a mouse activation never provides on Safari.
 */
export default function ImageLightboxProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [slides, setSlides] = useState<readonly Slide[]>([]);
  const [index, setIndex] = useState(0);
  const [deck, setDeck] = useState(0);
  const trigger = useRef<HTMLElement | null>(null);

  const openImage = useCallback(
    ({ slides: next, index: start = 0, trigger: source }: OpenImageOptions) => {
      trigger.current = source ?? null;
      setSlides(next);
      setIndex(start);
      setDeck((count) => count + 1);
      setOpen(true);
    },
    [],
  );

  const close = useCallback(() => setOpen(false), []);

  const handleExited = useCallback(() => {
    trigger.current?.focus();
  }, []);

  const value = useMemo(() => ({ openImage }), [openImage]);

  return (
    <ImageLightboxContext.Provider value={value}>
      {children}
      {/* Remounted per open so the viewer's zoom and counter are seeded from the
          deck it is handed: the plugin resets both silently when it opens. */}
      <ImageLightbox
        key={deck}
        open={open}
        slides={slides}
        index={index}
        onClose={close}
        onExited={handleExited}
      />
    </ImageLightboxContext.Provider>
  );
}

export function useImageLightbox() {
  return useContext(ImageLightboxContext) ?? UNMOUNTED;
}
