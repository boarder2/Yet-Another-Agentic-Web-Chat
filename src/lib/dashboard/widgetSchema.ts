import { z } from 'zod';
import { ChartSpecSchema } from '@/lib/chart/chartSpec';
import type { widgets } from '@/lib/db/schema';
import { legacyLayout } from './placement';
import { MAX_SOURCES_PER_WIDGET } from './sources';

export const MAX_CODE_CHARS = 50_000;

const configBase = {
  title: z.string(),
  sources: z
    .array(
      z.object({ url: z.string(), type: z.enum(['Web Page', 'HTTP Data']) }),
    )
    .default([]),
  refreshFrequency: z.number(),
  refreshUnit: z.enum(['minutes', 'hours']),
};

const storedConfigSchema = z.discriminatedUnion('widgetType', [
  z.object({
    ...configBase,
    widgetType: z.literal('llm'),
    prompt: z.string(),
    provider: z.string(),
    model: z.string(),
    tool_names: z.array(z.string()).optional(),
  }),
  z.object({
    ...configBase,
    widgetType: z.literal('code'),
    code: z.string(),
  }),
]);

/** The `config` column: a widget's definition without its id or placement. */
export type StoredWidgetConfig = z.infer<typeof storedConfigSchema>;

/** A config sent by a client. Looser rows from before these limits stay readable. */
export const widgetConfigSchema = storedConfigSchema.superRefine(
  (config, ctx) => {
    const reject = (field: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [field], message });

    if (!config.title.trim()) reject('title', 'Title is required.');
    if (config.sources.length > MAX_SOURCES_PER_WIDGET)
      reject('sources', `At most ${MAX_SOURCES_PER_WIDGET} sources allowed.`);
    if (config.refreshFrequency <= 0)
      reject('refreshFrequency', 'Refresh frequency must be positive.');
    if (config.widgetType === 'llm') {
      if (!config.prompt.trim()) reject('prompt', 'Prompt is required.');
    } else if (!config.code.trim()) {
      reject('code', 'Code is required.');
    } else if (config.code.length > MAX_CODE_CHARS) {
      reject('code', `Code exceeds ${MAX_CODE_CHARS} characters.`);
    }
  },
);

export const widgetLayoutSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  static: z.boolean().optional(),
});

export const widgetPlacementSchema = z.object({
  showOnHome: z.boolean().optional(),
  showOnDashboard: z.boolean().optional(),
});

export const newWidgetSchema = widgetConfigSchema.and(
  widgetPlacementSchema.extend({
    layout: widgetLayoutSchema.optional(),
    homeLayout: widgetLayoutSchema.optional(),
  }),
);
export type NewWidget = z.infer<typeof newWidgetSchema>;

const chartsSchema = z.record(z.string(), ChartSpecSchema);

const withLegacyType = (entry: unknown) =>
  typeof entry === 'object' && entry !== null
    ? {
        ...entry,
        widgetType: (entry as { widgetType?: unknown }).widgetType || 'llm',
      }
    : entry;

/** One entry of an exported dashboard. */
export const importedWidgetSchema = z.preprocess(
  withLegacyType,
  widgetConfigSchema.and(
    z.object({
      id: z.string().nullish(),
      showOnHome: z.boolean().nullish(),
      showOnDashboard: z.boolean().nullish(),
      layout: widgetLayoutSchema.nullish(),
      homeLayout: widgetLayoutSchema.nullish(),
      content: z.string().nullish(),
      charts: chartsSchema.nullish(),
      lastUpdated: z.coerce.date().nullish(),
    }),
  ),
);
export type ImportedWidget = z.infer<typeof importedWidgetSchema>;

/**
 * One entry of the old synced setting. Only an unusable definition rejects it:
 * a bad position or output is dropped instead of losing the widget.
 */
export const legacyWidgetSchema = z.preprocess(
  withLegacyType,
  storedConfigSchema.and(
    z.object({
      id: z.string().nullish(),
      showOnHome: z.boolean().nullish().catch(null),
      showOnDashboard: z.boolean().nullish().catch(null),
      layout: widgetLayoutSchema.nullish().catch(null),
      homeLayout: widgetLayoutSchema.nullish().catch(null),
      content: z.string().nullish().catch(null),
      charts: chartsSchema.nullish().catch(null),
      lastUpdated: z.coerce.date().nullish().catch(null),
      error: z.string().nullish().catch(null),
    }),
  ),
);

/** An entry of the old rendered-output cache, keyed by widget id. */
export const legacyCacheEntrySchema = z.object({
  content: z.string(),
  charts: chartsSchema.nullish().catch(null),
  lastFetched: z.coerce.date().nullish().catch(null),
  expiresAt: z.coerce.date().nullish().catch(null),
});

/** The row for the `index`th widget of an import or migration, already expired. */
export function importedWidgetRow(
  entry: ImportedWidget,
  index: number,
): typeof widgets.$inferInsert {
  const {
    id,
    showOnHome,
    showOnDashboard,
    layout,
    homeLayout,
    content,
    charts,
    lastUpdated,
    ...config
  } = entry;
  return {
    id: id || crypto.randomUUID(),
    config,
    showOnHome: showOnHome ?? false,
    showOnDashboard: showOnDashboard ?? true,
    layout: layout ?? legacyLayout(index),
    homeLayout,
    content,
    charts,
    lastUpdatedAt: lastUpdated,
  };
}
