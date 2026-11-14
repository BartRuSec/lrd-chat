import type { Migration } from './types.js';
import { migration0002 } from './0002-add-message-tool-calls.js';
import { migration0003 } from './0003-mcp-servers-config-json.js';
import { migration0004 } from './0004-add-category-keyword-filter.js';
import { migration0005 } from './0005-embedding-category-classification.js';
import { migration0006 } from './0006-category-embedding-centroid.js';
import { migration0007 } from './0007-drop-mcp-servers.js';
import { migration0008 } from './0008-add-session-pinned.js';

/**
 * Registered migrations, in ascending version order — one file per entry
 * under this directory (e.g. `0002-add-thing.ts`), imported and listed here.
 *
 * Every entry here must have an identical counterpart already folded into
 * `schema/baseSchema.ts` (with `BASE_VERSION` bumped to match) — see the
 * "Schema Migrations" convention in `docs/CONVENTIONS.md`. A migration exists
 * only to carry EXISTING installs forward; fresh installs get the same
 * change straight from the base schema and never run these `up()`s.
 *
 * Adding a migration FILE without adding it to this array is a silent
 * no-op — the runner (`migrate.ts`) only ever sees what's listed here. The
 * current schema version is derived from this array (see `migrate.ts`), not
 * hand-maintained — bumping it is just adding to MIGRATIONS.
 */
export const MIGRATIONS: Migration[] = [migration0002, migration0003, migration0004, migration0005, migration0006, migration0007, migration0008];
