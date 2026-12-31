import type {
  ApiType,
  AttachmentMeta,
  CalibrationEligibility,
  CalibrationOutcome,
  Category,
  CategoryContentInput,
  ChatMessage,
  ClassifyAllResult,
  ConnectionState,
  EndpointCheckResult,
  FileData,
  LocalEmbeddingModelStatus,
  McpServerStatus,
  McpServerView,
  Message,
  NewMcpServerInput,
  PrepareAttachmentsRequest,
  PreparedAttachment,
  RendererLogEntry,
  Session,
  SessionSearchHit,
} from './types.js';
import type { AppSettings, SettingsSnapshot } from './settings.js';
import type { PreparedTool } from './turn.js';

/**
 * The typed IPC channel map — the ONE place a request/response channel's name,
 * wire arguments and result are declared. Three consumers derive from it:
 *
 * - the preload (`ipc.preload.ts`) calls channels through a typed `invoke`
 *   helper, so a renderer-facing method cannot send the wrong args or
 *   mis-type the result;
 * - every module's `*_EVENTS` array is wrapped in `defineEvents`, so a
 *   handler's real signature is checked against this map;
 * - `LRDChatAPI` (= `typeof lrdChatApi`) is therefore constrained by it.
 *
 * `args` is the WIRE shape (what `ipcRenderer.invoke` sends), which can differ
 * from the preload method's own parameters (e.g. `testConnection` packs three
 * positionals into one object). Fire-and-forget channels (`ipcMain.on`) are in
 * `IpcSendMap`; main→renderer pushes keep their `*_CHANNEL` constants in
 * `constants.ts` / `stream.ts`.
 *
 * Error contract: an invoke handler REJECTS on failure (the renderer toasts)
 * with a user-facing `Failed to X: …` message owned by its module. The only
 * deliberate swallowers are background channels the GUI fires and forgets
 * (`categor:refreshCentroids`): they log and resolve.
 */
export interface IpcInvokeMap {
  // sessions
  'session:create': { args: [name: string, model: string, systemPrompt?: string]; result: Session };
  'session:delete': { args: [id: string]; result: void };
  'session:rename': { args: [id: string, name: string]; result: void };
  'session:regenerateTitle': { args: [id: string]; result: string };
  'session:get': { args: [id: string]; result: Session | null };
  'session:getAll': { args: []; result: Session[] };
  'session:fork': {
    args: [sourceSessionId: string, anchorMessageId: string, mode: 'prefix' | 'suffix', newName: string];
    result: Session;
  };
  'session:reorder': { args: [orderedIds: string[]]; result: void };
  'session:search': { args: [query: string]; result: SessionSearchHit[] };
  'session:setCategory': { args: [sessionId: string, categoryId: string | null]; result: Session };
  'session:setPinned': { args: [sessionId: string, pinned: boolean]; result: Session };
  // categories + classification
  'categor:list': { args: []; result: Category[] };
  'categor:create': { args: [name: string]; result: Category };
  'categor:rename': { args: [id: string, name: string]; result: Category };
  'categor:delete': { args: [id: string, mode: 'with-sessions' | 'only']; result: void };
  'categor:reorder': { args: [orderedIds: string[]]; result: void };
  'categor:setCollapsed': { args: [id: string, collapsed: boolean]; result: void };
  'categor:setContent': { args: [id: string, content: CategoryContentInput]; result: Category };
  'categor:classifyAll': { args: [limit?: number]; result: ClassifyAllResult };
  'categor:checkCalibrationEligibility': { args: []; result: CalibrationEligibility };
  'categor:calibrateMatching': { args: []; result: CalibrationOutcome };
  'categor:refreshCentroids': { args: []; result: void };
  // embeddings
  'embed:listModels': { args: []; result: LocalEmbeddingModelStatus[] };
  'embed:downloadModel': { args: [modelId: string]; result: void };
  'embed:deleteModel': { args: [modelId: string]; result: void };
  // messages
  'messages:get': { args: [sessionId: string]; result: Message[] };
  'messages:add': { args: [message: Omit<Message, 'createdAt'>]; result: Message };
  'messages:deleteFrom': { args: [sessionId: string, anchorMessageId: string]; result: void };
  // files
  'files:addAttachment': { args: [messageId: string, file: FileData]; result: AttachmentMeta };
  'files:getFile': { args: [attachmentId: string]; result: { data: Uint8Array; mime: string } | null };
  'files:prepare': { args: [req: PrepareAttachmentsRequest]; result: PreparedAttachment[] };
  'files:saveArtifact': { args: [filePath: string, suggestedName: string]; result: boolean };
  'files:saveTextFile': { args: [contents: string, suggestedName: string]; result: boolean };
  'files:openTextFile': { args: []; result: { path: string; contents: string } | null };
  'files:readArtifact': { args: [filePath: string]; result: FileData | null };
  // settings
  'settings:get': { args: []; result: SettingsSnapshot };
  'settings:update': { args: [partial: Partial<AppSettings>]; result: SettingsSnapshot };
  'settings:reset': { args: []; result: SettingsSnapshot };
  // ai
  'ai:testConnection': {
    args: [params: { apiEndpoint: string; apiKey?: string; apiKeyExpression?: string; apiType?: ApiType }];
    result: EndpointCheckResult;
  };
  'ai:connectionState': { args: []; result: ConnectionState };
  'ai:checkConnection': { args: []; result: ConnectionState };
  // secrets
  'secrets:checkExpression': { args: [expression: string]; result: { ok: true } | { ok: false; reason: string } };
  // mcp
  'mcp:list': { args: []; result: McpServerView[] };
  'mcp:add': { args: [input: NewMcpServerInput]; result: McpServerView };
  'mcp:import': { args: [contents: string]; result: McpServerView[] };
  'mcp:update': { args: [id: string, input: NewMcpServerInput]; result: McpServerView };
  'mcp:export': { args: []; result: string };
  'mcp:delete': { args: [id: string]; result: void };
  'mcp:reorder': { args: [orderedIds: string[]]; result: void };
  'mcp:setEnabled': { args: [id: string, enabled: boolean]; result: void };
  'mcp:status': { args: []; result: McpServerStatus[] };
  'mcp:connect': { args: [id: string]; result: McpServerStatus };
  'mcp:listTools': { args: [id: string]; result: McpServerStatus };
  'mcp:acceptCert': { args: [id: string, fingerprint: string]; result: McpServerStatus };
  'mcp:rejectCert': { args: [id: string]; result: void };
  'mcp:trustCert': { args: [id: string]; result: McpServerStatus };
  // logging
  'log:write': { args: [entry: RendererLogEntry]; result: void };
}

/** Fire-and-forget renderer→main channels (`ipcRenderer.send` / `ipcMain.on`) — no reply. */
export interface IpcSendMap {
  'ai:stream': {
    args: [params: {
        sessionId: string;
        turnId: string;
        messages: ChatMessage[];
        reasoningEnabled?: boolean;
        /** Tool calls that ran before the stream opened (`files:prepare`) — persisted with the answer. */
        preparedTools?: PreparedTool[];
      }];
  };
  'ai:abortStream': { args: [params: { sessionId: string }] };
}

export type IpcInvokeChannel = keyof IpcInvokeMap;
export type IpcSendChannel = keyof IpcSendMap;

/** A handler for invoke channel `C`: the wire args in, the result (or a promise of it) out. */
export type IpcHandler<C extends IpcInvokeChannel> = (
  ...args: IpcInvokeMap[C]['args']
) => IpcInvokeMap[C]['result'] | Promise<IpcInvokeMap[C]['result']>;

/**
 * One registration whose handler is checked against the map.
 *
 * `errorContext` is the module-owned, user-facing phrase for a failure
 * ("create session"): the registry's `wrapIpc` turns any throw into
 * `Failed to <errorContext>: <message>` for the renderer toast and logs the
 * original error (with stack) in main. Omit it for a handler whose own error
 * text is already complete.
 */
export type IpcEventOf = {
  [C in IpcInvokeChannel]: { channel: C; handler: IpcHandler<C>; errorContext?: string };
}[IpcInvokeChannel];

/**
 * Identity helper that type-checks a module's `*_EVENTS` array against
 * `IpcInvokeMap`: every `channel` must exist in the map and its `handler`
 * must accept the map's wire args and return the map's result.
 */
export const defineEvents = <const E extends readonly IpcEventOf[]>(events: E): E => events;
