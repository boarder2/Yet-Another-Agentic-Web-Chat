import type {
  GenericSlide,
  SlideImage,
  VideoSlide,
} from 'yet-another-react-lightbox';

declare module 'yet-another-react-lightbox' {
  export interface VideoSlide extends GenericSlide {
    type: 'video-slide';
    src: string;
    iframe_src: string;
  }

  interface SlideTypes {
    'video-slide': VideoSlide;
  }
}

/** One image the viewer pages through. `alt` is both the accessible name and
 *  the caption the viewer prints underneath. */
export type LightboxImage = { src: string; alt?: string };

/** A video slide carries the poster as its `src`; the viewer embeds
 *  `iframeSrc` instead of playing the poster. */
export type LightboxVideo = { poster: string; iframeSrc: string };

export function imageSlide({ src, alt }: LightboxImage): SlideImage {
  return { src, alt };
}

/** Builds a deck for an ordered set of images — the viewer pages in array order. */
export function imageSlides(images: readonly LightboxImage[]): SlideImage[] {
  return images.map(imageSlide);
}

export function videoSlide({ poster, iframeSrc }: LightboxVideo): VideoSlide {
  return { type: 'video-slide', src: poster, iframe_src: iframeSrc };
}
