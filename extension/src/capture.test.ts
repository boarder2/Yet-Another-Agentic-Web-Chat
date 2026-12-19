import { describe, expect, it } from 'vitest';
import {
  FULL_PAGE_MAX_HEIGHT,
  SCREENSHOT_MAX_WIDTH,
  screenshotOptions,
} from './capture.ts';

const page = (over: object = {}) => ({
  url: 'https://a.test/',
  title: 'A',
  viewportWidth: 1000,
  scrollWidth: 1000,
  scrollHeight: 3000,
  ...over,
});

describe('screenshotOptions', () => {
  it('captures the viewport at CSS-pixel size', () => {
    expect(screenshotOptions(page(), false)).toEqual({
      options: { format: 'jpeg', quality: 80, scale: 1 },
      cropped: false,
    });
  });

  it('scales wide pages down to the width cap', () => {
    const { options } = screenshotOptions(page({ viewportWidth: 2560 }), false);
    expect(options.scale * 2560).toBe(SCREENSHOT_MAX_WIDTH);
  });

  it('captures the whole page, cut at the height cap', () => {
    expect(screenshotOptions(page(), true)).toEqual({
      options: {
        format: 'jpeg',
        quality: 80,
        scale: 1,
        rect: { x: 0, y: 0, width: 1000, height: 3000 },
      },
      cropped: false,
    });
    const long = screenshotOptions(page({ scrollHeight: 20_000 }), true);
    expect(long.options).toMatchObject({
      rect: { height: FULL_PAGE_MAX_HEIGHT },
    });
    expect(long.cropped).toBe(true);
  });
});
