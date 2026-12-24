import { defineConfig } from 'drizzle-kit';
import { DB_PATH } from './src/lib/dataDir';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/lib/db/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url: DB_PATH,
  },
  // Owned by LangGraph's SqliteSaver, not schema.ts — without this, push drops
  // them and any in-flight run's checkpoint with them.
  tablesFilter: ['!checkpoints', '!writes'],
});
