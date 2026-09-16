import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Session, Message, Model, EndpointCheckResult, ChatMessage, AttachmentMeta, ApiType } from './types.js';
import type { McpServer, McpServerStatus, NewMcpServerInput, ToolCallEvent, ArtifactEvent } from './types.js';
import type { FileData, PrepareAttachmentsRequest, PreparedAttachment } from './types.js';

type StreamChunkCallback = (data: { sessionId: string; chunk: string }) => void;
type StreamDoneCallback = (data: { sessionId: string; content: string; model?: string }) => void;
type StreamErrorCallback = (data: { sessionId: string; error: string }) => void;
type StreamThinkingCallback = (data: { sessionId: string }) => void;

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
  getMessages: (sessionId: string): Promise<Message[]> =>
    ipcRenderer.invoke('messages:get', sessionId),
  addMessage: (message: Omit<Message, 'createdAt'>): Promise<Message> =>
    ipcRenderer.invoke('messages:add', message),
  // apiType is optional — a required parameter may not follow `apiKey?`; the
  // main process guards a missing value with DEFAULT_API_TYPE.
  streamMessage: (sessionId: string, messages: ChatMessage[], apiEndpoint: string, temperature?: number, maxTokens?: number, model?: string, apiKey?: string, apiType?: ApiType): void =>
    ipcRenderer.send('ai:stream', { sessionId, messages, apiEndpoint, temperature, maxTokens, model, apiKey, apiType }),
  onStreamChunk: (cb: StreamChunkCallback): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; chunk: string }) => cb(data);
    ipcRenderer.on('ai:stream-chunk', handler);
    return () => ipcRenderer.removeListener('ai:stream-chunk', handler);
  },
  onStreamDone: (cb: StreamDoneCallback): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; content: string; model?: string }) => cb(data);
    ipcRenderer.on('ai:stream-done', handler);
    return () => ipcRenderer.removeListener('ai:stream-done', handler);
  },
  onStreamError: (cb: StreamErrorCallback): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; error: string }) => cb(data);
    ipcRenderer.on('ai:stream-error', handler);
    return () => ipcRenderer.removeListener('ai:stream-error', handler);
  },
  onStreamThinking: (cb: StreamThinkingCallback): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string }) => cb(data);
    ipcRenderer.on('ai:stream-thinking', handler);
    return () => ipcRenderer.removeListener('ai:stream-thinking', handler);
  },
  onStreamThinkingDone: (cb: StreamThinkingCallback): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string }) => cb(data);
    ipcRenderer.on('ai:stream-thinking-done', handler);
    return () => ipcRenderer.removeListener('ai:stream-thinking-done', handler);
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
  loadApiKey: (): Promise<string | null> =>
    ipcRenderer.invoke('settings:loadApiKey'),
  saveApiKey: (apiKey: string): Promise<void> =>
    ipcRenderer.invoke('settings:saveApiKey', apiKey),
  getAvailableModels: (apiEndpoint: string, apiKey?: string, apiType?: ApiType): Promise<Model[]> =>
    ipcRenderer.invoke('ai:getModels', apiEndpoint, apiKey, apiType),
  generateTitle: (params: {
    userMessage: string;
    apiEndpoint: string;
    model: string;
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    apiKey?: string;
    apiType?: ApiType;
  }): Promise<string> =>
    ipcRenderer.invoke('ai:generateTitle', params),
  testConnection: (apiEndpoint: string, apiKey?: string, apiType?: ApiType): Promise<EndpointCheckResult> =>
    ipcRenderer.invoke('ai:testConnection', { apiEndpoint, apiKey, apiType }),
  abortStream: (sessionId: string): void =>
    ipcRenderer.send('ai:abortStream', { sessionId }),
  // MCP (Model Context Protocol) server management.
  mcpList: (): Promise<McpServer[]> =>
    ipcRenderer.invoke('mcp:list'),
  mcpAdd: (input: NewMcpServerInput): Promise<McpServer> =>
    ipcRenderer.invoke('mcp:add', input),
  mcpUpdate: (id: string, input: NewMcpServerInput): Promise<McpServer> =>
    ipcRenderer.invoke('mcp:update', id, input),
  mcpDelete: (id: string): Promise<void> =>
    ipcRenderer.invoke('mcp:delete', id),
  mcpSetAllowAttachments: (id: string, allow: boolean): Promise<void> =>
    ipcRenderer.invoke('mcp:setAllowAttachments', id, allow),
  mcpSetEnabled: (id: string, enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('mcp:setEnabled', id, enabled),
  mcpStatus: (): Promise<McpServerStatus[]> =>
    ipcRenderer.invoke('mcp:status'),
  mcpConnect: (id: string): Promise<McpServerStatus> =>
    ipcRenderer.invoke('mcp:connect', id),
  mcpDisconnect: (id: string): Promise<void> =>
    ipcRenderer.invoke('mcp:disconnect', id),
  onStreamToolCall: (cb: (data: ToolCallEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: ToolCallEvent) => cb(data);
    ipcRenderer.on('ai:stream-tool-call', handler);
    return () => ipcRenderer.removeListener('ai:stream-tool-call', handler);
  },
  onStreamArtifact: (cb: (data: ArtifactEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: ArtifactEvent) => cb(data);
    ipcRenderer.on('ai:stream-artifact', handler);
    return () => ipcRenderer.removeListener('ai:stream-artifact', handler);
  },
  saveArtifact: (filePath: string, suggestedName: string): Promise<boolean> =>
    ipcRenderer.invoke('files:saveArtifact', filePath, suggestedName),
  readArtifact: (filePath: string): Promise<FileData | null> =>
    ipcRenderer.invoke('files:readArtifact', filePath),
  onStreamToolResult: (cb: (data: ToolCallEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, data: ToolCallEvent) => cb(data);
    ipcRenderer.on('ai:stream-tool-result', handler);
    return () => ipcRenderer.removeListener('ai:stream-tool-result', handler);
  },
};

contextBridge.exposeInMainWorld('electron', lrdChatApi);

export type LRDChatAPI = typeof lrdChatApi;
