import { z } from 'zod';
import { parseBody, route } from '@/lib/api/route';
import { getRequestClock } from '@/lib/clock';
import { refreshWidget } from '@/lib/dashboard/widgetService';
import { DEFAULT_WIDGET_THEME } from '@/lib/widgets/widgetTheme';
import type { WidgetTheme } from '@/lib/types/widget';

const colorKeys = Object.keys(DEFAULT_WIDGET_THEME.colors) as Array<
  keyof WidgetTheme['colors']
>;

const refreshSchema = z.object({
  force: z.boolean().optional(),
  theme: z
    .object({
      mode: z.enum(['light', 'dark']),
      colors: z.record(z.enum(colorKeys), z.string()),
    })
    .optional(),
  location: z.string().optional(),
});

export const POST = route(
  'Failed to refresh widget',
  async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const options = await parseBody(req, refreshSchema);
    const widget = await refreshWidget(id, {
      ...options,
      clock: getRequestClock(req),
    });
    return Response.json({ widget });
  },
);
