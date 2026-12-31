# secrets module

Purpose: resolves the API key the main process actually sends — either a
literal secret or an explicit **expression** (`${env:NAME}` / `${file:path}`)
the user chose in the UI (Secret ⇄ Expression checkbox). Leaf module: imports
nothing from other business modules.

## Data model (explicit — no hidden parsing)
- `apiKey` = literal secret. **Never parsed**, even when it looks like
  `${env:X}`; it is sent verbatim.
- `apiKeyExpression` = a separate field (global: `AppSettings`, plain text in
  `settings.json`; per HTTP MCP server: `McpServer`, same). It is a pointer,
  not a secret.
- Precedence: a non-empty `apiKeyExpression` wins; `apiKey` is left untouched
  so the user can switch back without retyping.
- The mode is the user's checkbox (= `apiKeyExpression` non-empty), never
  detected from a value's content.

## Grammar (`@lrd-chat/shared/secretExpression` → `parseExpression`)
The WHOLE value must match `^\$\{(env|file):(.+)\}$` (surrounding whitespace
trimmed). `${env:NAME}` → `process.env[NAME]`; `${file:/abs}` / `${file:~/p}` →
file contents, trimmed (no path allowlist — project convention). No
interpolation inside a larger string, no nesting. Anything else is an error —
never a fallback to a literal.

## Public API (`secrets.ts`)
- `resolveApiKey({ apiKey, apiKeyExpression }): Promise<string | undefined>` —
  resolved at each use (rotating the file/variable needs no edit). A failure
  throws `Failed to resolve API key expression: <reason>` (reason = variable
  name / path only, never a value).
- `checkExpression(expr): Promise<{ ok: true } | { ok: false; reason }>` — for
  the UI status line; never returns the value.
- `SECRETS_EVENTS` — `secrets:checkExpression` (registered in
  `ipc.registry.ts`'s simple group).

## Callers
`ai/ai.ts` (stream turn), `ai/ai.probes.ts` (`getModels`, `testConnection`
— an unresolvable expression returns `auth-required` + the message),
`sessions/sessions.titling.ts`, `embeddings/embeddings.ts` (resolved inside the
`embed` closure) and `mcp/mcp.manager.ts` (`buildHttpHeaders`, async; a failure
becomes the server's `error` status — no silent unauthenticated connect).

## Invariants
- The renderer never receives a resolved secret: `getSettings()`/`settings:*`
  return raw `apiKey` + `apiKeyExpression`; resolution happens only in main.
- Never log a resolved value.
- macOS apps launched from Finder don't inherit the shell env (see `shellenv/`);
  `${file:…}` is the more reliable option — the UI tooltip says so.
