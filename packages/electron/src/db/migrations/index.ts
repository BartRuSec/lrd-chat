import type { Migration } from './types.js';

/**
 * Registered migrations, in ascending version order — one file per entry
 * under this directory (e.g. `0002-add-thing.ts`), imported and listed here.
 *
 * No migrations exist yet: the product has no real installs, so there is no
 * historical schema to carry forward (see `schema/baseSchema.ts`). Add the
 * first one here once a real schema change is needed post-launch.
 *
 * Adding a migration FILE without adding it to this array is a silent
 * no-op — the runner (`migrate.ts`) only ever sees what's listed here. The
 * current schema version is derived from this array (see `migrate.ts`), not
 * hand-maintained — bumping it is just adding to MIGRATIONS.
 */
export const MIGRATIONS: Migration[] = [];
