import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import db from '@/lib/db';
import { appSettings, widgets } from '@/lib/db/schema';
import {
  importedWidgetRow,
  legacyCacheEntrySchema,
  legacyWidgetSchema,
} from './widgetSchema';

const WIDGETS_KEY = 'yaawc_dashboard_widgets';
const CACHE_KEY = 'yaawc_dashboard_cache';
const LAYOUTS_KEY = 'yaawc_dashboard_layouts';
const DONE_KEY = `${WIDGETS_KEY}.bak`;

function parseJson(raw: string | undefined): unknown {
  try {
    return JSON.parse(raw ?? '');
  } catch {
    return undefined;
  }
}

/**
 * Boot migration: move widgets and their rendered output from the synced
 * settings into the `widgets` table. Renaming the settings row marks it done;
 * an empty table doesn't, since the user may have deleted every widget.
 */
export function migrateDashboardWidgets(): void {
  db.transaction((tx) => {
    const read = (key: string) =>
      tx.select().from(appSettings).where(eq(appSettings.key, key)).get()
        ?.value;

    const saved = read(WIDGETS_KEY);
    if (saved !== undefined && read(DONE_KEY) === undefined) {
      const entries = parseJson(saved);
      if (!Array.isArray(entries)) {
        console.error(
          `[dashboard] "${WIDGETS_KEY}" is not a JSON array; widgets were not migrated`,
        );
        return;
      }
      const cache = z
        .record(z.string(), z.unknown())
        .catch({})
        .parse(parseJson(read(CACHE_KEY)));

      let migrated = 0;
      entries.forEach((entry, index) => {
        const parsed = legacyWidgetSchema.safeParse(entry);
        if (!parsed.success) {
          console.error(
            `[dashboard] Skipped unusable widget ${index + 1}: ${z.prettifyError(parsed.error)}`,
          );
          return;
        }
        const { error, ...widget } = parsed.data;
        const row = importedWidgetRow(widget, index);
        const cached = legacyCacheEntrySchema.safeParse(cache[row.id]).data;
        const { changes } = tx
          .insert(widgets)
          .values({
            ...row,
            lastError: error,
            ...(cached && {
              content: cached.content,
              charts: cached.charts,
              lastUpdatedAt: cached.lastFetched,
              expiresAt: cached.expiresAt,
            }),
          })
          .onConflictDoNothing()
          .run();
        if (changes === 0) {
          console.error(
            `[dashboard] Skipped widget ${index + 1}: duplicate id "${row.id}"`,
          );
        }
        migrated += changes;
      });

      tx.update(appSettings)
        .set({ key: DONE_KEY })
        .where(eq(appSettings.key, WIDGETS_KEY))
        .run();
      console.log(`[dashboard] migrated ${migrated} widget(s) from settings`);
    }

    tx.delete(appSettings)
      .where(inArray(appSettings.key, [CACHE_KEY, LAYOUTS_KEY]))
      .run();
  });
}
