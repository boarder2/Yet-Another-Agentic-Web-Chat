'use client';

import Lightbox, {
  IconButton,
  type ControllerRef,
  type Slide,
  type ZoomRef,
} from 'yet-another-react-lightbox';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import 'yet-another-react-lightbox/styles.css';
import { cn } from '@/lib/utils';
import {
  actualSizeZoom,
  clickAction,
  MAX_ZOOM_PIXEL_RATIO,
  formatZoomPercent,
  isDeliberateClick,
  zoomToggleLabel,
} from '@/lib/lightbox/zoom';

/** Viewer controls float over arbitrary imagery, so they sit on the caption's
 *  scrim — bare `text-on-overlay` vanishes over light images. */
const overlayChip = 'rounded-control bg-overlay-strong text-on-overlay';

type ImageLightboxProps = {
  open: boolean;
  slides: readonly Slide[];
  /** Slide to open on. */
  index?: number;
  onClose: () => void;
  /** Fires once the library has finished closing, for focus restore. */
  onExited?: () => void;
};

export default function ImageLightbox({
  open,
  slides,
  index = 0,
  onClose,
  onExited,
}: ImageLightboxProps) {
  const [zoom, setZoom] = useState(1);
  const [activeIndex, setActiveIndex] = useState(index);
  // The plugin hands its zoom state over only through `render.buttonZoom`,
  // while the click rule lives out here with the Lightbox props.
  const zoomControls = useRef<ZoomRef | null>(null);
  // Closing has to go through the library: calling `onClose` straight would
  // unmount the portal, skipping the exit animation, `on.exited` and the focus
  // restore it drives.
  const controller = useRef<ControllerRef>(null);
  const videoRefs = useRef<(HTMLIFrameElement | null)[]>([]);
  // `on.click` is handed only an index, and the Zoom plugin guards pointer
  // events rather than the click the browser still emits, so a pan-release and
  // the second half of a double-click arrive here indistinguishably. The gesture
  // facts that tell them apart are captured alongside instead.
  const gesture = useRef({ travelPx: 0, clickCount: 1 });

  useEffect(() => {
    if (!open) return;
    let downX = 0;
    let downY = 0;
    const recordDown = (event: PointerEvent) => {
      downX = event.clientX;
      downY = event.clientY;
      gesture.current.travelPx = 0;
    };
    const recordUp = (event: PointerEvent) => {
      gesture.current.travelPx = Math.hypot(
        event.clientX - downX,
        event.clientY - downY,
      );
    };
    const recordClick = (event: MouseEvent) => {
      gesture.current.clickCount = event.detail;
    };
    // Capture phase, so each fact is recorded before the library dispatches its
    // own handlers.
    document.addEventListener('pointerdown', recordDown, true);
    document.addEventListener('pointerup', recordUp, true);
    document.addEventListener('click', recordClick, true);
    return () => {
      document.removeEventListener('pointerdown', recordDown, true);
      document.removeEventListener('pointerup', recordUp, true);
      document.removeEventListener('click', recordClick, true);
    };
  }, [open]);

  return (
    <Lightbox
      open={open}
      close={onClose}
      slides={slides}
      index={index}
      // The library defaults this off; every other overlay here closes on an
      // outside click, and its own handler already ignores a drag that ends
      // somewhere other than where it started.
      controller={{ ref: controller, closeOnBackdropClick: true }}
      plugins={[Zoom]}
      carousel={{ imageFit: 'contain' }}
      // `actualSizeZoom` divides the plugin's ceiling by this same constant to
      // find actual size, so the two must never disagree.
      zoom={{ scrollToZoom: true, maxZoomPixelRatio: MAX_ZOOM_PIXEL_RATIO }}
      on={{
        view: ({ index: viewed }) => {
          videoRefs.current[activeIndex]?.contentWindow?.postMessage(
            '{"event":"command","func":"pauseVideo","args":""}',
            '*',
          );
          setActiveIndex(viewed);
        },
        zoom: ({ zoom: level }) => setZoom(level),
        click: () => {
          const { travelPx, clickCount } = gesture.current;
          if (!isDeliberateClick(travelPx, clickCount)) return;
          const ref = zoomControls.current;
          if (!ref) return;
          const actual = actualSizeZoom(ref.maxZoom);
          // A click on the image never closes: it only ever takes the image to
          // actual size, and does nothing when it is already there.
          if (clickAction(ref.zoom, actual) === 'zoom') ref.changeZoom(actual);
        },
        exited: onExited,
      }}
      render={{
        slide: ({ slide }) => {
          if (slide.type !== 'video-slide') return undefined;
          return (
            <div className="flex h-full w-full flex-row items-center justify-center">
              <iframe
                src={`${slide.iframe_src}${slide.iframe_src.includes('?') ? '&' : '?'}enablejsapi=1`}
                ref={(el) => {
                  if (el) videoRefs.current[slides.indexOf(slide)] = el;
                }}
                className="aspect-video max-h-[95vh] w-[95vw] rounded-floating md:w-[80vw]"
                allowFullScreen
                allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture"
              />
            </div>
          );
        },
        slideHeader: ({ slide }) =>
          slide.type === 'video-slide' || !slide.alt ? null : (
            <div className="absolute inset-x-0 bottom-0 truncate bg-overlay-strong px-4 py-2 text-xs text-on-overlay">
              {slide.alt}
            </div>
          ),
        controls:
          slides.length > 1
            ? () => (
                <div
                  className={cn(
                    overlayChip,
                    'absolute left-4 top-4 px-2 py-1 text-xs',
                  )}
                >
                  {activeIndex + 1} / {slides.length}
                </div>
              )
            : undefined,
        buttonZoom: (controls) => {
          zoomControls.current = controls;
          // Zoom is unavailable on a video slide, and meaningless when the
          // image already fits — actual size is then no zoom at all.
          if (controls.disabled || controls.maxZoom <= 1) return null;

          const actual = actualSizeZoom(controls.maxZoom);
          const label = zoomToggleLabel(zoom, actual);
          const toggleTarget = label === '1:1' ? actual : controls.minZoom;

          return (
            <div className={cn(overlayChip, 'flex items-center p-0.5')}>
              <IconButton
                label="Zoom out"
                icon={ZoomOut}
                disabled={zoom <= controls.minZoom}
                onClick={controls.zoomOut}
              />
              <span className="px-1 text-xs tabular-nums">
                {formatZoomPercent(zoom, actual)}
              </span>
              <button
                type="button"
                onClick={() => controls.changeZoom(toggleTarget)}
                className="rounded-control border border-transparent px-1.5 text-xs text-on-overlay transition-colors duration-150 hover:text-accent focus-border-neutral"
              >
                {label}
              </button>
              <IconButton
                label="Zoom in"
                icon={ZoomIn}
                disabled={zoom >= controls.maxZoom}
                onClick={controls.zoomIn}
              />
            </div>
          );
        },
      }}
    />
  );
}
