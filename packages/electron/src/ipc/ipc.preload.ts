import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Session, Category, CategoryContentInput, ClassifyAllResult, ClassifySessionResult, Message, Model, EndpointCheckResult, ChatMessage, AttachmentMeta, ApiType, SessionSearchHit, LocalEmbeddingModelStatus, EmbedDownloadProgress, CalibrationEligibility, CalibrationOutcome, ConnectionState } from '../types.js';
import type { AppSettings, SettingsSnapshot } from '../settings/settings.types.js';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types.js';
import type { StreamEnvelope } from '@lrdchat/stream';
import { STREAM_EVENT_CHANNEL } from '@lrdchat/stream';
import { EMBED_DOWNLOAD_PROGRESS_CHANNEL, CENTROID_REBUILD_STATUS_CHANNEL, DATA_CHANGED_CHANNEL, type DataChangedPayload } from '@lrdchat/constants';
import type { FileData, PrepareAttachmentsRequest, PreparedAttachment } from '../types.js';

const dataChangedCallbacks = new Set<(payload: DataChangedPayload) => void>();
const dataChangedHandler = (_event: Electron.IpcRendererEvent, payload: DataChangedPayload): void => {
  dataChangedCallbacks.forEach((cb) => cb(payload));
};

const lrdChatApi = {
  createSession: (name: string, model: string, systemPrompt?: string): Promise<Session> =>
    ipcRenderer.invoke('session:create', name, model, systemPrompt),
  deleteSession: (id: string): Promise<void> =>
    ipcRenderer.invoke('session:delete', id),
  renameSession: (id: string, name: string): Promise<void> =>
    ipcRenderer.invoke('session:rename', id, name),
  getSession: (id: string): Promise<Session | null> =>
    ipcRenderer.invoke('session:get', id),
  getAllSessions: (): Promise<Session[]> =>
    ipcRenderer.invoke('session:getAll'),
  forkSession: (sourceSessionId: string, anchorMessageId: string, mode: 'prefix' | 'suffix', newName: string): Promise<Session> =>
    ipcRenderer.invoke('session:fork', sourceSessionId, anchorMessageId, mode, newName),
  reorderSessions: (orderedIds: string[]): Promise<void> =>
    ipcRenderer.invoke('session:reorder', orderedIds),
  searchSessions: (query: string): Promise<SessionSearchHit[]> =>
    ipcRenderer.invoke('session:search', query),
  getCategories: (): Promise<Category[]> =>
    ipcRenderer.invoke('categor:list'),
  createCategory: (name: string): Promise<Category> =>
    ipcRenderer.invoke('categor:create', name),
  renameCategory: (id: string, name: string): Promise<void> =>
    ipcRenderer.invoke('categor:rename', id, name),
  deleteCategory: (id: string, mode: 'with-sessions' | 'only'): Promise<void> =>
    ipcRenderer.invoke('categor:delete', id, mode),
  reorderCategories: (orderedIds: string[]): Promise<void> =>
    ipcRenderer.invoke('categor:reorder', orderedIds),
  setCategoryCollapsed: (id: string, collapsed: boolean): Promise<void> =>
    ipcRenderer.invoke('categor:setCollapsed', id, collapsed),
  setCategoryContent: (id: string, content: CategoryContentInput): Promise<Category> =>
    ipcRenderer.invoke('categor:setContent', id, content),
  classifySession: (
    params: { sessionId: string; userMsg: string; aiMsg: string },
  ): Promise<ClassifySessionResult> =>
    ipcRenderer.invoke('categor:classifySession', params),
  classifyAll: (limit?: number): Promise<ClassifyAllResult> =>
    ipcRenderer.invoke('categor:classifyAll', limit),
  checkCalibrationEligibility: (): Promise<CalibrationEligibility> =>
    ipcRenderer.invoke('categor:checkCalibrationEligibility'),
  calibrateMatching: (): Promise<CalibrationOutcome> =>
    ipcRenderer.invoke('categor:calibrateMatching'),
  refreshCentroids: (): Promise<void> =>
    ipcRenderer.invoke('categor:refreshCentroids'),
  listLocalEmbeddingModels: (): Promise<LocalEmbeddingModelStatus[]> =>
    ipcRenderer.invoke('embed:listModels'),
  isLocalEmbeddingModelReady: (modelId: string): Promise<boolean> =>
    ipcRenderer.invoke('embed:isModelReady', modelId),
  downloadLocalEmbeddingModel: (modelId: string): Promise<void> =>
    ipcRenderer.invoke('embed:downloadModel', modelId),
  deleteLocalEmbeddingModel: (modelId: string): Promise<void> =>
    ipcRenderer.invoke('embed:deleteModel', modelId),
  onEmbedDownloadProgress: (cb: (progress: EmbedDownloadProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: EmbedDownloadProgress) => cb(progress);
    ipcRenderer.on(EMBED_DOWNLOAD_PROGRESS_CHANNEL, handler);
    return () => ipcRenderer.removeListener(EMBED_DOWNLOAD_PROGRESS_CHANNEL, handler);
  },
  onCentroidRebuildStatus: (cb: (status: { pendingCount: number }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: { pendingCount: number }) => cb(status);
    ipcRenderer.on(CENTROID_REBUILD_STATUS_CHANNEL, handler);
    return () => ipcRenderer.removeListener(CENTROID_REBUILD_STATUS_CHANNEL, handler);
  },
  /**
   * The ONE backend-data-change subscription. The main process broadcasts
   * `{ domain, sessionId? }` here after every write to a backend-owned
   * domain, so every window's read caches refresh from the single source of
   * truth — no polling, no drift between windows.
   */
  onDataChanged: (cb: (payload: DataChangedPayload) => void): (() => void) => {
    dataChangedCallbacks.add(cb);
    // One ipcRenderer listener fans out to every subscriber — a listener per
    // hook instance trips Node's MaxListeners (10) warning.
    if (dataChangedCallbacks.size === 1) ipcRenderer.on(DATA_CHANGED_CHANNEL, dataChangedHandler);
    return () => {
      dataChangedCallbacks.delete(cb);
      if (dataChangedCallbacks.size === 0) ipcRenderer.removeListener(DATA_CHANGED_CHANNEL, dataChangedHandler);
    };
  },
  setSessionCategory: (sessionId: string, categoryId: string | null): Promise<Session> =>
    ipcRenderer.invoke('session:setCategory', sessionId, categoryId),
  getMessages: (sessionId: string): Promise<Message[]> =>
    ipcRenderer.invoke('messages:get', sessionId),
  addMessage: (message: Omit<Message, 'createdAt'>): Promise<Message> =>
    ipcRenderer.invoke('messages:add', message),
  deleteMessagesFrom: (sessionId: string, anchorMessageId: string): Promise<void> =>
    ipcRenderer.invoke('messages:deleteFrom', sessionId, anchorMessageId),
  // Connection/generation settings are main-process-owned — the stream call
  // carries only the turn identity and the pre-built context window.
  streamMessage: (sessionId: string, turnId: string, messages: ChatMessage[], reasoningEnabled?: boolean): void =>
    ipcRenderer.send('ai:stream', { sessionId, turnId, messages, reasoningEnabled }),
  /**
   * The ONE streaming subscription. Every kind of progress report — text,
   * thinking, tool calls, artifacts, completion, failure — arrives here as a
   * discriminated `StreamEvent` inside a session/turn/round envelope.
   */
  onStreamEvent: (cb: (envelope: StreamEnvelope) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, envelope: StreamEnvelope) => cb(envelope);
    ipcRenderer.on(STREAM_EVENT_CHANNEL, handler);
    return () => ipcRenderer.removeListener(STREAM_EVENT_CHANNEL, handler);
  },
  addAttachment: (messageId: string, file: FileData): Promise<AttachmentMeta> =>
    ipcRenderer.invoke('files:addAttachment', messageId, file),
  getFile: (attachmentId: string): Promise<{ data: Uint8Array; mime: string }> =>
    ipcRenderer.invoke('files:getFile', attachmentId),
  prepareAttachments: (req: PrepareAttachmentsRequest): Promise<PreparedAttachment[]> =>
    ipcRenderer.invoke('files:prepare', req),
  /**
   * The real on-disk path of a File the user just picked. Lets an MCP tool be
   * pointed at the actual file instead of a copy. Returns '' when the runtime
   * will not provide it, in which case the main process falls back to the
   * stored bytes.
   */
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  // App settings — the main process is the single owner; the renderer reads
  // them through `useBackendSettings` (every write round-trips through
  // settings:update).
  getSettings: (): Promise<SettingsSnapshot> =>
    ipcRenderer.invoke('settings:get'),
  updateSettings: (partial: Partial<AppSettings>): Promise<SettingsSnapshot> =>
    ipcRenderer.invoke('settings:update', partial),
  resetSettings: (): Promise<SettingsSnapshot> =>
    ipcRenderer.invoke('settings:reset'),
  // Zero-arg — the main process reads its OWN apiEndpoint/apiKey/apiType
  // from the settings store (testConnection below stays explicit-param: it
  // probes unsaved draft values from the Settings panel).
  getAvailableModels: (): Promise<Model[]> =>
    ipcRenderer.invoke('ai:getModels'),
  generateTitle: (params: {
    userMessage: string;
    aiResponse: string;
  }): Promise<string> =>
    ipcRenderer.invoke('ai:generateTitle', params),
  testConnection: (apiEndpoint: string, apiKey?: string, apiType?: ApiType): Promise<EndpointCheckResult> =>
    ipcRenderer.invoke('ai:testConnection', { apiEndpoint, apiKey, apiType }),
  // The main process's OWNED connection state (`{ status, models }`) — a
  // cheap cache read; `checkConnection` triggers a fresh probe and resolves
  // with the state once it settles.
  getConnectionState: (): Promise<ConnectionState> =>
    ipcRenderer.invoke('ai:connectionState'),
  checkConnection: (): Promise<ConnectionState> =>
    ipcRenderer.invoke('ai:checkConnection'),
  abortStream: (sessionId: string): void =>
    ipcRenderer.send('ai:abortStream', { sessionId }),
  // MCP (Model Context Protocol) server management.
  mcpList: (): Promise<McpServer[]> =>
    ipcRenderer.invoke('mcp:list'),
  mcpAdd: (input: NewMcpServerInput): Promise<McpServer> =>
    ipcRenderer.invoke('mcp:add', input),
  mcpImport: (contents: string): Promise<McpServer[]> =>
    ipcRenderer.invoke('mcp:import', contents),
  mcpUpdate: (id: string, input: NewMcpServerInput): Promise<McpServer> =>
    ipcRenderer.invoke('mcp:update', id, input),
  mcpDelete: (id: string): Promise<void> =>
    ipcRenderer.invoke('mcp:delete', id),
  mcpSetEnabled: (id: string, enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('mcp:setEnabled', id, enabled),
  mcpStatus: (): Promise<McpServerStatus[]> =>
    ipcRenderer.invoke('mcp:status'),
  mcpConnect: (id: string): Promise<McpServerStatus> =>
    ipcRenderer.invoke('mcp:connect', id),
  mcpDisconnect: (id: string): Promise<void> =>
    ipcRenderer.invoke('mcp:disconnect', id),
  saveArtifact: (filePath: string, suggestedName: string): Promise<boolean> =>
    ipcRenderer.invoke('files:saveArtifact', filePath, suggestedName),
  saveTextFile: (contents: string, suggestedName: string): Promise<boolean> =>
    ipcRenderer.invoke('files:saveTextFile', contents, suggestedName),
  openTextFile: (): Promise<{ path: string; contents: string } | null> =>
    ipcRenderer.invoke('files:openTextFile'),
  readArtifact: (filePath: string): Promise<FileData | null> =>
    ipcRenderer.invoke('files:readArtifact', filePath),
};

contextBridge.exposeInMainWorld('electron', lrdChatApi);

export type LRDChatAPI = typeof lrdChatApi;
