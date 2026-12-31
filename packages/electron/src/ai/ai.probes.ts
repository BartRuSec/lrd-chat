import type { Model, EndpointCheckResult, ApiType } from '../types.js';
import { DEFAULT_API_ENDPOINT, DEFAULT_API_TYPE, FETCH_TIMEOUT, ANTHROPIC_VERSION } from '@lrd-chat/shared/constants';
import { getSettings } from '../settings/settings.js';
import { resolveApiKey } from '../secrets/secrets.js';

/**
 * Private, genuinely separate concern from the rest of `ai/`: plain HTTP
 * endpoint probes, no `ai` SDK involved.
 *
 * These have no `ai` SDK equivalent: listing a backend's available models is
 * a REST convenience some OpenAI-compatible servers expose at `GET /models`,
 * not part of the SDK's LanguageModel abstraction (a provider only ever
 * constructs a model from an id you already know — `createOpenAICompatible`,
 * `createAnthropic`, etc. have no "list models" method). The streaming turn
 * and one-shot completion go through the SDK (see `ai.ts`/`ai.completion.ts`);
 * `getModels`/`testConnection` stay hand-rolled fetch, same as before the
 * migration. Only `ai.ts` imports this.
 */

const getModelsUrl = (apiEndpoint: string): string => {
  const base = (apiEndpoint || DEFAULT_API_ENDPOINT).replace(/\/+$/, '');
  return `${base}/models`;
};

const fetchWithTimeout = (url: string, options: RequestInit, timeout: number): Promise<Response> => {
  const controller = new AbortController();
  const outerSignal = options.signal;
  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<Response>((_, reject) => {
    timer = setTimeout(() => {
      // Abort the in-flight fetch so the socket is actually released —
      // a bare Promise.race would leave the request hanging.
      controller.abort();
      reject(new Error(`AI endpoint is not reachable at ${url}. Please check the URL and that the server is running.`));
    }, timeout);
  });
  return Promise.race([
    fetch(url, { ...options, signal: controller.signal }),
    timeoutPromise,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  });
};

/**
 * Build the `Authorization` header map for a bearer credential. Returns an
 * empty map (no header) when no apiKey is supplied, so existing behavior for
 * local backends is unchanged. The key is never interpolated into a string.
 */
const authHeaderMap = (apiKey?: string): Record<string, string> => {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
};

/**
 * Auth header map for the Anthropic API — `x-api-key` + `anthropic-version`
 * (NOT `Authorization: Bearer`). Without a key only the version header is
 * sent, so local backends keep working unchanged.
 */
const anthropicAuthHeaders = (apiKey?: string): Record<string, string> => {
  return { 'anthropic-version': ANTHROPIC_VERSION, ...(apiKey ? { 'x-api-key': apiKey } : {}) };
};

const toModel = (m: { id: string; name?: string; owned_by?: string; max_context_tokens?: number }): Model => {
  return {
    id: m.id,
    name: m.name || m.id,
    ownedBy: m.owned_by || '',
    maxContextTokens: m.max_context_tokens,
  };
};

/**
 * Some backends (e.g. multi-instance runtime docks) list the same model id
 * more than once — one row per worker/replica. Keep the first occurrence so
 * the selector never shows duplicate options or multiple "Active" chips for
 * one selected id.
 */
const dedupeModels = (models: Model[]): Model[] => {
  const seen = new Set<string>();
  return models.filter((m) => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
};

// Generic model listing — identical `GET {base}/models` + `data[].id` shape
// for BOTH api types (no Anthropic-specific listing shape); only the auth
// header scheme differs (x-api-key vs Bearer).
export const getModels = async (): Promise<Model[]> => {
  try {
    // Main-process-owned settings — the renderer no longer sends its copy.
    const settings = getSettings();
    const { apiEndpoint, apiType } = settings;
    const apiKey = await resolveApiKey(settings);
    const type: ApiType = apiType || DEFAULT_API_TYPE;
    const auth = type === 'anthropic' ? anthropicAuthHeaders(apiKey) : authHeaderMap(apiKey);
    const options: RequestInit = Object.keys(auth).length > 0 ? { headers: auth } : {};
    const response = await fetchWithTimeout(getModelsUrl(apiEndpoint), options, FETCH_TIMEOUT);
    if (!response.ok) {
      throw new Error(`Failed to fetch models: ${response.status} ${response.statusText}`);
    }
    const data = await response.json();
    return dedupeModels((data.data || []).map(toModel));
  } catch (error) {
    throw new Error(`Failed to fetch models from the AI endpoint: ${error}`);
  }
};

// Authoritative capability probe (F3/F4/F6). The SOLE owner of HTTP-status →
// errorKind categorization.
export const testConnection = async ({ apiEndpoint, apiKey: literalKey, apiKeyExpression, apiType }: { apiEndpoint: string; apiKey?: string; apiKeyExpression?: string; apiType?: ApiType }): Promise<EndpointCheckResult> => {
  // Type guard: a missing/legacy value defaults to openai (backward compat).
  const type: ApiType = apiType || DEFAULT_API_TYPE;
  // (a) URL parse — authoritative invalid-url. No fetch performed.
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(apiEndpoint);
  } catch {
    return { ok: false, compatible: false, errorKind: 'invalid-url' };
  }
  void parsedUrl;
  // An unresolvable expression is a credential problem, not a network one — report it as auth-required.
  let apiKey: string | undefined;
  try {
    apiKey = await resolveApiKey({ apiKey: literalKey, apiKeyExpression });
  } catch (error) {
    return { ok: false, compatible: false, errorKind: 'auth-required', message: error instanceof Error ? error.message : String(error) };
  }
  // Type-aware auth: Anthropic uses x-api-key + anthropic-version; OpenAI
  // uses Authorization: Bearer. The probe shape (GET /models) is identical.
  const headers: Record<string, string> = type === 'anthropic' ? anthropicAuthHeaders(apiKey) : authHeaderMap(apiKey);

  // (b) GET <base>/models with FETCH_TIMEOUT budget.
  let listResp: Response;
  try {
    listResp = await fetchWithTimeout(getModelsUrl(apiEndpoint), Object.keys(headers).length > 0 ? { headers } : {}, FETCH_TIMEOUT);
  } catch {
    return { ok: false, compatible: false, errorKind: 'unreachable' };   // network/timeout
  }
  if (!listResp.ok) {
    const kind: EndpointCheckResult['errorKind'] = listResp.status === 401 || listResp.status === 403 ? 'auth-required' : 'not-compatible';
    return { ok: false, compatible: false, errorKind: kind };
  }

  // (c) Compatible-shaped body check: data[] entries with id.
  let body: { data?: Array<{ id?: unknown; name?: unknown; owned_by?: unknown; max_context_tokens?: unknown }> } | null;
  try {
    body = (await listResp.json()) as { data?: Array<{ id?: unknown; name?: unknown; owned_by?: unknown; max_context_tokens?: unknown }> } | null;
  } catch {
    return { ok: false, compatible: false, errorKind: 'not-compatible' };
  }
  const list = Array.isArray(body?.data) ? body.data : null;
  // A single valid `{ id }` entry is sufficient to prove compatibility (some),
  // so a few id-less entries in the array don't false-flag a real backend.
  if (!list || list.length === 0 || !list.some((m) => typeof m.id === 'string')) {
    return { ok: false, compatible: false, errorKind: 'not-compatible' };
  }
  const models: Model[] = dedupeModels(
    list.map((m) => toModel(m as { id: string; name?: string; owned_by?: string; max_context_tokens?: number })),
  );

  return { ok: true, compatible: true, models };
};
