import type { WidgetConfig } from '@/lib/types/widget';

const requestLocation = (): Promise<string | undefined> =>
  new Promise((resolve) => {
    if (!navigator.geolocation) {
      console.warn('Geolocation is not supported by this browser');
      return resolve(undefined);
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve(
          `${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}`,
        ),
      (error) => {
        console.warn('Location access denied or failed:', error.message);
        resolve(undefined);
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 300_000 },
    );
  });

function usesLocation(widget: WidgetConfig): boolean {
  if (widget.widgetType === 'llm')
    return widget.prompt.includes('{{location}}');
  // Whole word, outside comments, so neither the template's docs nor
  // "allocation" prompts the user.
  const code = widget.code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  return /\blocation\b/.test(code);
}

/** The browser's position if the widget uses it; asks for permission only then. */
export const widgetLocation = async (
  widget: WidgetConfig,
): Promise<string | undefined> =>
  usesLocation(widget) ? requestLocation() : undefined;
