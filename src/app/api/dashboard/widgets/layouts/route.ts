import { z } from 'zod';
import { parseBody, route } from '@/lib/api/route';
import { widgetLayoutSchema } from '@/lib/dashboard/widgetSchema';
import { updateWidgetLayouts } from '@/lib/dashboard/widgetService';

const layoutsSchema = z.object({
  surface: z.enum(['home', 'dashboard']),
  layouts: z.array(widgetLayoutSchema.extend({ id: z.string() })),
});

export const PUT = route(
  'Failed to save widget layouts',
  async (req: Request) => {
    const { surface, layouts } = await parseBody(req, layoutsSchema);
    updateWidgetLayouts(surface, layouts);
    return new Response(null, { status: 204 });
  },
);
