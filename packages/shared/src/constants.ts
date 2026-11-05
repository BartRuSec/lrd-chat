export const DEFAULT_API_ENDPOINT = 'http://localhost:8000/v1';
export const FETCH_TIMEOUT = 15000;
/**
 * Default time (seconds) a streaming turn waits for the backend's first
 * content chunk of each step. Generous because a local backend processes the
 * whole prompt before it emits anything, which takes minutes on a long
 * conversation. User-editable (`AppSettings.firstChunkTimeoutSeconds`).
 */
export const DEFAULT_FIRST_CHUNK_TIMEOUT_SECONDS = 300;

/**
 * Default `mcpEnvBlocklist`: process environment variables withheld from stdio
 * MCP servers — credentials and the Electron runtime's own switches. A
 * comma-separated list of case-insensitive names where `*` matches any run of
 * characters.
 */
export const DEFAULT_MCP_ENV_BLOCKLIST = [
  '*TOKEN*',
  '*SECRET*',
  '*PASSWORD*',
  '*PASSWD*',
  '*PASSPHRASE*',
  '*CREDENTIAL*',
  '*PRIVATE_KEY*',
  '*API_KEY*',
  '*APIKEY*',
  '*ACCESS_KEY*',
  '*_KEY',
  'AWS_*',
  'AZURE_*',
  'GH_*',
  'GITHUB_*',
  'GITLAB_*',
  'ELECTRON_*',
  'NODE_OPTIONS',
  'SSH_AUTH_SOCK',
].join(', ');
/** Upper bound accepted for `firstChunkTimeoutSeconds` (one hour). */
export const MAX_FIRST_CHUNK_TIMEOUT_SECONDS = 3600;

/** Default API type — OpenAI-compatible is fully backward compatible. */
export const DEFAULT_API_TYPE = 'openai' as const;

/** Anthropic API version header value (`anthropic-version`). */
export const ANTHROPIC_VERSION = '2023-06-01';

/** Ceiling for an explicitly-enabled reasoning turn's thinking budget. */
export const DEFAULT_REASONING_BUDGET_TOKENS = 4096;
/**
 * Anthropic requires `thinking.budgetTokens < maxOutputTokens`. Leaves at
 * least this many tokens of `maxOutputTokens` for the actual answer, so the
 * budget never crowds out the response.
 */
const REASONING_BUDGET_RESERVED_OUTPUT_TOKENS = 1024;
/** Thinking budget for an explicitly-enabled reasoning turn, capped by the turn's own `maxOutputTokens`. */
export const computeReasoningBudget = (maxOutputTokens: number): number =>
  Math.max(1, Math.min(DEFAULT_REASONING_BUDGET_TOKENS, maxOutputTokens - REASONING_BUDGET_RESERVED_OUTPUT_TOKENS));

// ── MCP (Model Context Protocol) ─────────────────────────────────────────────
/** Timeout for connecting to an MCP server (connect + listTools). */
export const MCP_CONNECT_TIMEOUT = 15000;
/** Timeout for a single MCP tool call. */
export const MCP_TOOL_CALL_TIMEOUT = 60000;
/** Default cap of MCP tool calls a server may run per chat turn (0 stored = unlimited). */
export const MCP_DEFAULT_TOOL_CALLS_PER_TURN = 8;
/** The standard error text the agentic loop feeds back when a server's per-turn limit is reached. */
export const mcpToolCallLimitMessage = (serverName: string, limit: number): string =>
  `MCP tool-call limit for server "${serverName}" reached (${limit} per turn)`;
/**
 * Appended to a tool's description (when its server has a finite limit) so
 * the model knows the budget upfront, before deciding how many calls to
 * make — including how many to batch in parallel within a single step,
 * which the per-turn limit's enforcement cannot fully prevent after the
 * fact (see `prepareStep` in `ai/ai.ts`).
 */
export const mcpToolCallLimitHint = (limit: number): string =>
  ` (Note: at most ${limit} call${limit === 1 ? '' : 's'} to this MCP server are allowed per turn, across all its tools — plan your calls accordingly and avoid requesting more than that at once, including in parallel.)`;
/** Maximum characters of a single tool result fed back to the model. */
export const MCP_TOOL_RESULT_CAP = 20000;

// ── Attachments ──────────────────────────────────────────────────────────────
/**
 * Extension → MIME map, used when the browser reports an empty or generic
 * type. Chromium leaves `File.type` empty for `.md` and many source formats,
 * which used to make those attachments indistinguishable from binaries.
 */
export const ATTACHMENT_EXTENSION_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.log': 'text/plain',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.xml': 'application/xml',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.json': 'application/json',
  '.ndjson': 'application/x-ndjson',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.cjs': 'application/javascript',
  '.jsx': 'application/javascript',
  '.ts': 'application/typescript',
  '.tsx': 'application/typescript',
  '.py': 'text/x-python',
  '.rb': 'text/plain',
  '.go': 'text/plain',
  '.rs': 'text/plain',
  '.java': 'text/plain',
  '.c': 'text/plain',
  '.h': 'text/plain',
  '.cpp': 'text/plain',
  '.sh': 'application/x-sh',
  '.zsh': 'application/x-sh',
  '.sql': 'text/plain',
  '.toml': 'text/plain',
  '.ini': 'text/plain',
  '.env': 'text/plain',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.rtf': 'application/rtf',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.epub': 'application/epub+zip',
  '.zip': 'application/zip',
};

/**
 * Resolves a MIME type from a filename. A specific type reported by the
 * browser always wins; the extension map only fills in for an empty or
 * `application/octet-stream` value.
 */
export const mimeFromFilename = (filename: string, reported?: string): string => {
  if (reported && reported !== 'application/octet-stream') return reported;
  const dot = filename.lastIndexOf('.');
  const ext = dot >= 0 ? filename.slice(dot).toLowerCase() : '';
  return ATTACHMENT_EXTENSION_MIME[ext] ?? reported ?? 'application/octet-stream';
};

/** Largest file produced by a tool that is offered back to the user. */
export const ATTACHMENT_ARTIFACT_MAX_BYTES = 25 * 1024 * 1024;
/** Maximum inline images kept in one turn when the context budget is tight. */
export const ATTACHMENT_MAX_INLINE_IMAGES = 4;

// ── Category embedding classification ──────────────────────────────────────
/**
 * Hard cap on how many categories may have auto-classify active at once. The
 * per-session classification compares against one cached vector per active
 * category — this bounds worst-case comparison count regardless of how many
 * categories exist. A local desktop app realistically never approaches this;
 * it exists to stop a pathological configuration from making classification
 * noticeably slower.
 */
export const MAX_ACTIVE_CLASSIFY_CATEGORIES = 100;

/**
 * Decision rule for `pickBestCategory`: the top-scoring category is assigned
 * only when its cosine similarity clears the floor AND beats the runner-up by
 * at least `EMBEDDING_MATCH_MARGIN`. A floor alone would let an overly-broad
 * category sit moderately close to everything and win by default; the margin
 * catches that, since a too-broad category drags its runner-up's score up
 * with it. `EMBEDDING_MATCH_FLOOR` is the default floor — Settings can
 * override it per user (`EmbeddingsConfig.matchThreshold`).
 *
 * `MARGIN` was recalibrated against a real multilingual-e5-small production
 * DB (Polish short-form chat text): every category — related or not — scored
 * within a tight ~0.83–0.90 band, and a genuinely correct top match beat its
 * runner-up by only ~0.006. The old 0.03 (from a single Gmail-vs-crypto
 * spike measurement) never cleared in practice, so real matches were
 * silently rejected and sessions stayed uncategorized. `FLOOR` raised to 0.8
 * as an explicit safety floor against a random/unrelated assignment — on
 * that same real DB every observed score already sat at 0.83+, so `MARGIN`
 * remains the actual discriminator day to day; `FLOOR` is the backstop for
 * a source (a different model, a near-empty category) whose scores don't
 * cluster that high.
 */
export const EMBEDDING_MATCH_FLOOR = 0.8;
export const EMBEDDING_MATCH_MARGIN = 0.005;

/**
 * Minimum data for the "suggest threshold/margin from my data" calibration test to run — below
 * these, the leave-one-out sample is too small/thin for the suggestion to mean anything. Checked
 * with a cheap COUNT query before any embedding model is touched.
 */
export const CALIBRATION_MIN_ACTIVE_CATEGORIES = 2;
export const CALIBRATION_MIN_SESSIONS_PER_CATEGORY = 3;
export const CALIBRATION_MIN_TOTAL_SESSIONS = 15;

/**
 * The labeled set (sessions already sitting in a category) has no negative examples — nothing
 * that SHOULD be rejected — so the floor can't be chosen by maximizing accuracy the way the
 * margin can. Instead it's the Nth percentile of good matches' own-category score: "reject at
 * most 5% of sessions that are genuinely well-matched."
 */
export const CALIBRATION_FLOOR_PERCENTILE = 0.05;

/** Weight on a wrong top-1 assignment vs. a correct one when picking the best margin — a wrong pick between two categories costs more than leaving a session unclassified. */
export const CALIBRATION_WRONG_PENALTY = 2;

/**
 * Caps how many texts `runCalibration` sends to the embeddings backend in one `embed()` call.
 * Deliberately smaller than `CATEGORY_CLASSIFY_APPLY_BATCH_SIZE` (25): that constant batches
 * ACROSS separate IPC calls (one Autoclassify batch per renderer round-trip), while this one runs
 * several batches back-to-back inside a SINGLE IPC call with no pause between them. On the local
 * CPU backend, onnxruntime-node's memory arena pools allocations across `Run()` calls rather than
 * releasing them, so several same-process calls in a tight sequence can each grow the arena further
 * — observed crashing the whole Electron process with `EXC_BREAKPOINT`/`SIGTRAP` inside
 * `BFCArena::Extend` (Chromium's allocator deliberately crashes on a failed malloc instead of
 * continuing with a null pointer). A smaller batch bounds how much any single `Run()` needs to
 * allocate at once.
 */
export const CALIBRATION_EMBED_BATCH_SIZE = 8;

/**
 * Below this many unassigned sessions, "Autoclassify" applies immediately
 * with no confirmation step. Above it, we confirm first and show progress,
 * since embedding that many sessions takes a noticeable moment. Purely a
 * performance threshold — the operation itself is non-destructive (only
 * assigns currently-uncategorized sessions).
 */
export const CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD = 50;

/**
 * Below this many sessions already sitting in an active auto-classify category, switching the
 * local embedding model (or model id, or Local/API provider) applies immediately. Above it, we
 * confirm first — a switch invalidates every existing category's centroid (different
 * model/dtype/provider = a different, incomparable vector space, by the same `embedding_model`
 * mismatch rule that already gates classification), and every one of those sessions gets
 * silently re-embedded in the BACKGROUND afterward (`ensureCategoryEmbeddings`'s
 * `CentroidRebuildScheduler`) the next time a chat or Autoclassify run touches that category —
 * worth a heads-up once there's real work behind it, same reasoning as
 * `CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD`.
 */
export const EMBEDDINGS_MODEL_SWITCH_CONFIRM_THRESHOLD = 50;

/**
 * Chunk size the renderer uses when driving a confirmed bulk-classify through
 * repeated `classifyAll(limit)` calls so it can show real per-batch progress,
 * and the batch size passed to `embedMany` per call — a single huge batch
 * risks a provider's per-request input/token cap.
 */
export const CATEGORY_CLASSIFY_APPLY_BATCH_SIZE = 25;

/**
 * Curated local embedding models offered in Settings — not the chat
 * connection's own `/models` list (a typical local server's `/models` lists
 * only non-embedding-capable chat models). Every entry must be loadable via
 * `pipeline('feature-extraction', id, { device: 'cpu' })`; `id` doubles as
 * the HuggingFace repo id. Sizes are the actual `model_quantized.onnx`
 * download size (the variant `localEmbeddings.ts` fetches). The
 * `multilingual-e5-*` models need the `"query: "`/`"passage: "` prefix
 * convention — see `isE5Model` in `embeddingClassifier.ts`.
 */
export interface LocalEmbeddingModelOption {
  id: string;
  label: string;
  approxSizeMb: number;
  languageNote: string;
}

/**
 * The quantized variant (`model_quantized.onnx`, ~1/4 the size of the full-precision
 * `model.onnx`) — `LOCAL_EMBEDDING_MODELS`' `approxSizeMb` values are already sized for this
 * file, not the full-precision one. Passed as `dtype` to `pipeline(...)` in `localEmbeddings.ts`.
 * Included in the `embedding_model` cache key (`local:<modelId>:<dtype>`) so changing it
 * invalidates every existing category centroid the same way switching model or provider already
 * does — the two precisions are NOT numerically interchangeable, so a centroid built from one
 * must never be compared against a session vector built from the other under the same key.
 */
export const LOCAL_EMBEDDING_DTYPE = 'q8';

export const LOCAL_EMBEDDING_MODELS: LocalEmbeddingModelOption[] = [
  {
    id: 'Xenova/multilingual-e5-small',
    label: 'Multilingual — balanced (recommended)',
    approxSizeMb: 118,
    languageNote: '~100 languages',
  },
  {
    id: 'Xenova/multilingual-e5-base',
    label: 'Multilingual — higher quality',
    approxSizeMb: 266,
    languageNote: '~100 languages',
  },
  {
    id: 'Xenova/all-MiniLM-L6-v2',
    label: 'English only — fastest',
    approxSizeMb: 23,
    languageNote: 'English-optimized',
  },
];

export const DEFAULT_LOCAL_EMBEDDING_MODEL_ID = 'Xenova/multilingual-e5-small';

/**
 * Caps how many of a category's most-recently-active member sessions feed
 * its centroid (full rebuild, or before folding/unfolding incrementally
 * stops being exact) — bounds re-embedding cost for a category that
 * accumulates hundreds of sessions. See `categoryCentroid.ts`.
 */
export const CATEGORY_CENTROID_MAX_MEMBERS = 50;

/** Main→renderer push channel for `embed:downloadModel` progress (mirrors `STREAM_EVENT_CHANNEL`'s pattern — see `@lrd-chat/shared/stream`). */
export const EMBED_DOWNLOAD_PROGRESS_CHANNEL = 'embed:download-progress';

/**
 * Main→renderer push channel for `CentroidRebuildScheduler`'s pending-rebuild count — fires on
 * every schedule/completion so the renderer can show a lightweight "re-indexing" indicator
 * (background rebuilds have no other visible progress: a model/provider/dtype switch, or an
 * `ensureCategoryEmbeddings` run, can silently queue several of these).
 */
export const CENTROID_REBUILD_STATUS_CHANNEL = 'categor:centroid-rebuild-status';

// ── Backend data-change push ─────────────────────────────────────────────────
/**
 * The single main→renderer push channel by which every backend-owned read
 * cache learns its copy may be stale. One channel, a discriminated payload —
 * a domain that can change in the background gets a value added to
 * `DataChangedDomain`, never a new channel (the same rule as
 * `STREAM_EVENT_CHANNEL`). Broadcast to EVERY open window after each write
 * (not just the writer's), so a second window never drifts from the first.
 */
export const DATA_CHANGED_CHANNEL = 'data:changed';

/** Which backend-owned domain was written. */
export type DataChangedDomain = 'sessions' | 'categories' | 'mcp' | 'settings' | 'models' | 'messages';

/** `data:changed` payload; `sessionId` narrows the invalidation for per-session domains. */
export interface DataChangedPayload {
  domain: DataChangedDomain;
  sessionId?: string;
}

/** History marker (a persisted `system` row) for a generation the user stopped. */
export const STOPPED_MARKER = '⏹ Generation stopped';
/** History marker (a persisted `system` row) for a generation that failed. */
export const FAILED_MARKER = '⚠ Generation failed';

/**
 * True for sessions eligible for AI/heuristic auto-naming: the deferred
 * 'New Chat' session and numbered "+" chats. Doubles as the "this is still
 * the first exchange" gate for post-turn titling and classification.
 */
export const isNewChatName = (name: string): boolean =>
  name === 'New Chat' || /^New Chat #\d+$/.test(name);
