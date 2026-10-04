import { ipcMain } from 'electron';
import type { ChatMessage, ApiType } from '../types.js';
import { STREAM_EVENT_CHANNEL } from '@lrdchat/stream';
import { runStreamTurn, abortTurn } from '../ai/ai.js';
import { generateSessionTitle } from '../sessions/sessions.js';

export function registerAIHandlers(): void {
  ipcMain.on('ai:stream', async (event, params: {
    sessionId: string;
    turnId: string;
    messages: ChatMessage[];
    apiEndpoint: string;
    temperature?: number;
    maxTokens?: number;
    model?: string;
    apiKey?: string;
    apiType?: ApiType;
    reasoningEnabled?: boolean;
  }) => {
    await runStreamTurn(params, (envelope) => {
      // A closed/hidden window destroys the sender mid-stream; guard every send.
      if (!event.sender.isDestroyed()) {
        event.sender.send(STREAM_EVENT_CHANNEL, envelope);
      }
    });
  });

  // Abort stream event handler — GUI fires this when user clicks Stop.
  ipcMain.on('ai:abortStream', (_event, { sessionId }: { sessionId: string }) => {
    abortTurn(sessionId);
  });

  ipcMain.handle('ai:generateTitle', (_event, params: {
    userMessage: string;
    aiResponse: string;
    apiEndpoint: string;
    model: string;
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    apiKey?: string;
    apiType?: ApiType;
  }): Promise<string> => generateSessionTitle(params));
}
