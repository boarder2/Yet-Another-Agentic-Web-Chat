import { z } from 'zod';
import { parseBody, route } from '@/lib/api/route';
import {
  importedWidgetSchema,
  newWidgetSchema,
} from '@/lib/dashboard/widgetSchema';
import {
  createWidget,
  importWidgets,
  listWidgets,
} from '@/lib/dashboard/widgetService';

const createSchema = z.object({
  config: newWidgetSchema,
  surface: z.enum(['home', 'dashboard']),
});
const importSchema = z.object({ widgets: z.array(importedWidgetSchema) });

export const GET = route('Failed to load widgets', async () =>
  Response.json({ widgets: listWidgets() }),
);

export const POST = route('Failed to create widget', async (req: Request) => {
  const { config, surface } = await parseBody(req, createSchema);
  return Response.json(
    { widget: createWidget(config, surface) },
    { status: 201 },
  );
});

/** Import: replaces every widget. */
export const PUT = route('Failed to import widgets', async (req: Request) => {
  const { widgets } = await parseBody(req, importSchema);
  return Response.json({ widgets: importWidgets(widgets) });
});
