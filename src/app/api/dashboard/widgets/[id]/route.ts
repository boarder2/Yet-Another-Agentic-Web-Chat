import { z } from 'zod';
import { parseBody, route } from '@/lib/api/route';
import {
  widgetConfigSchema,
  widgetPlacementSchema,
} from '@/lib/dashboard/widgetSchema';
import {
  deleteWidget,
  setWidgetPlacement,
  updateWidgetConfig,
} from '@/lib/dashboard/widgetService';

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = widgetPlacementSchema
  .extend({
    revision: z.number().int().optional(),
    config: widgetConfigSchema.optional(),
  })
  .refine(({ revision, config, showOnHome, showOnDashboard }) => {
    const placing = showOnHome !== undefined || showOnDashboard !== undefined;
    const editing = revision !== undefined && config !== undefined;
    return editing
      ? !placing
      : placing && revision === undefined && config === undefined;
  }, 'Send either revision and config, or showOnHome and/or showOnDashboard.');

/** Either a full config replacement or a change of placement. */
export const PATCH = route(
  'Failed to update widget',
  async (req: Request, { params }: Ctx) => {
    const { id } = await params;
    const { revision, config, ...placement } = await parseBody(
      req,
      patchSchema,
    );
    const widget =
      config && revision !== undefined
        ? updateWidgetConfig(id, revision, config)
        : setWidgetPlacement(id, placement);
    return Response.json({ widget });
  },
);

export const DELETE = route(
  'Failed to delete widget',
  async (_req: Request, { params }: Ctx) => {
    deleteWidget((await params).id);
    return new Response(null, { status: 204 });
  },
);
