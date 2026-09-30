export const DEFAULT_API_ENDPOINT = 'http://localhost:8000/v1';
export const DEFAULT_MODEL = 'qwen/qwen3.6-35b-a3b';
export const FETCH_TIMEOUT = 15000;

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
 * fact (see `prepareStep` in `ipc/ai.ts`).
 */
export const mcpToolCallLimitHint = (limit: number): string =>
  ` (Note: at most ${limit} call${limit === 1 ? '' : 's'} to this MCP server are allowed per turn, across all its tools — plan your calls accordingly and avoid requesting more than that at once, including in parallel.)`;
/** Maximum characters of a single tool result fed back to the model. */
export const MCP_TOOL_RESULT_CAP = 20000;
/** GUI status polling while any server status is `connecting`. */
export const MCP_SETTLE_POLL_INTERVAL_MS = 1500;
/** Maximum duration of a GUI status settle-poll (bounded, single-flight). */
export const MCP_SETTLE_POLL_CAP_MS = 20000;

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

/** Maximum characters of a single attachment's text fed to the model. */
export const ATTACHMENT_TEXT_CHAR_CAP = 12000;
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
 * Decision rule for `pickBestCategory` (see
 * `packages/electron/src/db/embeddingClassifier.ts`): the top-scoring
 * category is assigned only when its cosine similarity clears this floor AND
 * beats the runner-up by at least `EMBEDDING_MATCH_MARGIN`. A floor alone
 * would reintroduce the exact failure this replaced the keyword filter to
 * fix — an overly-broad category sits moderately close to everything, so an
 * absolute threshold lets it win everything again. The margin requirement
 * specifically defeats that: a too-broad category drags its runner-up scores
 * up with it, collapsing the margin, so the session correctly stays
 * uncategorized instead of being force-assigned to a poor fit.
 *
 * Both constants are STILL PLACEHOLDERS, now informed by one real data point
 * rather than a guess: a Phase-0 spike with `Xenova/multilingual-e5-small`
 * (fp32, `packages/electron/scripts/spike-embeddings.mjs`) measured a
 * Gmail-category-description vs. a real matching email session at **0.9124**,
 * vs. its best mismatch (a crypto session) at **0.8638** — a margin of only
 * **0.0486**, which the OLD `MARGIN = 0.05` would have rejected. E5 scores
 * for short-text comparisons sit in a narrow high band (mismatches commonly
 * 0.85+), so `FLOOR` does little discriminative work on its own — `MARGIN` is
 * the real gate. Lowered `MARGIN` to comfortably clear that one measured
 * case; `FLOOR` lowered to stay well clear of the whole observed band without
 * being the binding constraint. Both still need a REAL rerun once
 * category-centroid embeddings (seed + real assigned sessions, not just a
 * bare description) are in use — a centroid should measurably widen this
 * margin, since real content is a stronger signal than a hand-written
 * description; `[classify:session]`/`[classify:bulk]` (`ipc/categories.ts`)
 * keep logging `{ top1, top2, margin, outcome }` on every attempt for
 * exactly that recalibration.
 */
export const EMBEDDING_MATCH_FLOOR = 0.4;
export const EMBEDDING_MATCH_MARGIN = 0.03;

/**
 * Below this many unassigned sessions, "Execute filter" applies immediately
 * with no confirmation step — a single bulk-classify run over this many rows
 * finishes fast enough not to need a heads-up. Above it, we confirm first and
 * show progress, since embedding that many sessions takes a noticeable
 * moment. Purely a performance threshold — the operation itself is
 * non-destructive (only assigns currently-uncategorized sessions).
 */
export const CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD = 50;

/**
 * Chunk size the renderer uses when driving a confirmed bulk-classify through
 * repeated `classifyUnassigned(categoryId, limit)` calls so it can show real
 * per-batch progress, and the batch size passed to `embedMany` per call — a
 * single huge batch risks a provider's per-request input/token cap. Each
 * batch is its own complete DB transaction (never held open across an
 * `await`), so batches run sequentially with no concurrency risk.
 */
export const CATEGORY_CLASSIFY_APPLY_BATCH_SIZE = 25;

/**
 * The curated list of local embedding models offered in Settings (Local
 * mode) — deliberately small and hand-picked, NOT the chat connection's own
 * `/models` list (that was tried and rejected: a typical local server's
 * `/models` lists chat models only, none of them embedding-capable, so
 * offering that list as "pick your embeddings model" is actively
 * misleading). Every entry must be loadable by `@huggingface/transformers`'s
 * `pipeline('feature-extraction', id, { device: 'cpu' })` — see the Phase 0
 * spike findings in the plan for why `device: 'cpu'` (native
 * `onnxruntime-node`), not `'wasm'`. `id` doubles as the HuggingFace repo id
 * Transformers.js downloads from. The E5 family (multilingual-e5-small)
 * needs the `"query: "` text prefix applied in `embeddingClassifier.ts` —
 * if a non-E5 model is ever added here, that prefixing logic must become
 * model-aware.
 */
export interface LocalEmbeddingModelOption {
  id: string;
  label: string;
  approxSizeMb: number;
  languageNote: string;
}

export const LOCAL_EMBEDDING_MODELS: LocalEmbeddingModelOption[] = [
  {
    id: 'Xenova/multilingual-e5-small',
    label: 'Multilingual (recommended)',
    approxSizeMb: 118,
    languageNote: '~100 languages',
  },
  {
    id: 'Xenova/all-MiniLM-L6-v2',
    label: 'English (smallest, fastest)',
    approxSizeMb: 23,
    languageNote: 'English-optimized',
  },
];

export const DEFAULT_LOCAL_EMBEDDING_MODEL_ID = 'Xenova/multilingual-e5-small';

/**
 * How many of a category's most-recently-active sessions get re-embedded
 * when its centroid needs a full rebuild (`ensureCategoryEmbeddings` in
 * `ipc/categories.ts`) — a category can accumulate hundreds of sessions
 * over time, and re-embedding every single one on every rebuild (a content
 * edit, or a switched embeddings model/provider) would make that action
 * scale with the category's whole history instead of being a bounded,
 * roughly-constant-time operation. Deliberately small: the rebuild is meant
 * to re-anchor the centroid quickly from *current* signal, not preserve
 * every session that ever passed through — older members' contribution was
 * already folded in once (`foldSessionIntoCategoryCentroid`) and doesn't
 * need to be replayed.
 */
export const CATEGORY_CENTROID_REBUILD_MEMBER_LIMIT = 1;

/** Main→renderer push channel for `embed:downloadModel` progress (mirrors `STREAM_EVENT_CHANNEL`'s pattern — see `@lrdchat/stream`). */
export const EMBED_DOWNLOAD_PROGRESS_CHANNEL = 'embed:download-progress';
