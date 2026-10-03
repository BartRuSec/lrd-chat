import type { Session, Category, CategoryContentInput, ClassifyAllResult, ClassifySessionResult, EmbeddingsConfig, LocalEmbeddingModelStatus, EmbedDownloadProgress, Message, FileData, AttachmentMeta, SessionSearchHit, LRDChatAPI, CalibrationEligibility, CalibrationOutcome } from '../types';

function getElectron(): LRDChatAPI | undefined {
  return typeof window !== 'undefined' ? (window as unknown as { electron: LRDChatAPI }).electron : undefined;
}

function checkElectron(): LRDChatAPI {
  const electron = getElectron();
  if (!electron) {
    throw new Error(
      'LRD Chat: Electron API not available. This app requires Electron to run. ' +
      'Start with: pnpm dev (runs both GUI + Electron)'
    );
  }
  return electron;
}

export async function getAllSessions(): Promise<Session[]> {
  const electron = checkElectron();
  return electron.getAllSessions();
}

export async function reorderSessions(orderedIds: string[]): Promise<void> {
  const electron = checkElectron();
  return electron.reorderSessions(orderedIds);
}

export async function createSession(session: {
  id: string;
  name: string;
  model: string;
  systemPrompt?: string;
}): Promise<Session> {
  const electron = checkElectron();
  return electron.createSession(session.name, session.model, session.systemPrompt);
}

export async function forkSession(
  sourceSessionId: string,
  anchorMessageId: string,
  mode: 'prefix' | 'suffix',
  newName: string
): Promise<Session> {
  const electron = checkElectron();
  return electron.forkSession(sourceSessionId, anchorMessageId, mode, newName);
}

export async function deleteSession(id: string): Promise<void> {
  const electron = checkElectron();
  return electron.deleteSession(id);
}

export async function renameSession(id: string, name: string): Promise<void> {
  const electron = checkElectron();
  return electron.renameSession(id, name);
}

export async function getSession(id: string): Promise<Session | null> {
  const electron = checkElectron();
  return electron.getSession(id);
}

export async function getMessages(sessionId: string): Promise<Message[]> {
  const electron = checkElectron();
  return electron.getMessages(sessionId);
}

export async function searchSessions(query: string): Promise<SessionSearchHit[]> {
  const electron = checkElectron();
  return electron.searchSessions(query);
}

export async function getCategories(): Promise<Category[]> {
  const electron = checkElectron();
  return electron.getCategories();
}

export async function createCategory(name: string): Promise<Category> {
  const electron = checkElectron();
  return electron.createCategory(name);
}

export async function renameCategory(id: string, name: string): Promise<void> {
  const electron = checkElectron();
  return electron.renameCategory(id, name);
}

export async function deleteCategory(id: string, mode: 'with-sessions' | 'only'): Promise<void> {
  const electron = checkElectron();
  return electron.deleteCategory(id, mode);
}

export async function reorderCategories(orderedIds: string[]): Promise<void> {
  const electron = checkElectron();
  return electron.reorderCategories(orderedIds);
}

export async function setCategoryCollapsed(id: string, collapsed: boolean): Promise<void> {
  const electron = checkElectron();
  return electron.setCategoryCollapsed(id, collapsed);
}

export async function setCategoryContent(id: string, content: CategoryContentInput): Promise<Category> {
  const electron = checkElectron();
  return electron.setCategoryContent(id, content);
}

export async function classifySession(
  params: { sessionId: string; userMsg: string; aiMsg: string } & EmbeddingsConfig,
): Promise<ClassifySessionResult> {
  const electron = checkElectron();
  return electron.classifySession(params);
}

export async function classifyAll(
  limit?: number,
  embeddingsConfig?: EmbeddingsConfig,
): Promise<ClassifyAllResult> {
  const electron = checkElectron();
  return electron.classifyAll(limit, embeddingsConfig);
}

export async function checkCalibrationEligibility(): Promise<CalibrationEligibility> {
  const electron = checkElectron();
  return electron.checkCalibrationEligibility();
}

export async function calibrateMatching(embeddingsConfig: EmbeddingsConfig): Promise<CalibrationOutcome> {
  const electron = checkElectron();
  return electron.calibrateMatching(embeddingsConfig);
}

export async function refreshCentroids(embeddingsConfig: EmbeddingsConfig): Promise<void> {
  const electron = checkElectron();
  return electron.refreshCentroids(embeddingsConfig);
}

export async function listLocalEmbeddingModels(): Promise<LocalEmbeddingModelStatus[]> {
  const electron = checkElectron();
  return electron.listLocalEmbeddingModels();
}

export async function isLocalEmbeddingModelReady(modelId: string): Promise<boolean> {
  const electron = checkElectron();
  return electron.isLocalEmbeddingModelReady(modelId);
}

export async function downloadLocalEmbeddingModel(modelId: string): Promise<void> {
  const electron = checkElectron();
  return electron.downloadLocalEmbeddingModel(modelId);
}

export async function deleteLocalEmbeddingModel(modelId: string): Promise<void> {
  const electron = checkElectron();
  return electron.deleteLocalEmbeddingModel(modelId);
}

export function onEmbedDownloadProgress(cb: (progress: EmbedDownloadProgress) => void): () => void {
  const electron = checkElectron();
  return electron.onEmbedDownloadProgress(cb);
}

export function onCentroidRebuildStatus(cb: (status: { pendingCount: number }) => void): () => void {
  const electron = checkElectron();
  return electron.onCentroidRebuildStatus(cb);
}

export async function setSessionCategory(
  sessionId: string,
  categoryId: string | null,
  embeddingsConfig?: EmbeddingsConfig,
): Promise<Session> {
  const electron = checkElectron();
  return electron.setSessionCategory(sessionId, categoryId, embeddingsConfig);
}

export async function addMessage(message: Omit<Message, 'createdAt'>): Promise<Message> {
  const electron = checkElectron();
  const persisted = await electron.addMessage(message);
  return { ...message, createdAt: persisted.createdAt || Date.now() };
}

export async function deleteMessagesFrom(sessionId: string, anchorMessageId: string): Promise<void> {
  const electron = checkElectron();
  return electron.deleteMessagesFrom(sessionId, anchorMessageId);
}

export async function addAttachment(messageId: string, file: FileData): Promise<AttachmentMeta> {
  const electron = checkElectron();
  return electron.addAttachment(messageId, file);
}

export async function getFile(attachmentId: string): Promise<{ data: Uint8Array; mime: string }> {
  const electron = checkElectron();
  return electron.getFile(attachmentId);
}

export function closeDb(): void {
  // No-op in GUI context
}
