import { ipcMain } from 'electron';
import { generateText } from 'ai';
import type { ChatMessage, ApiType } from '../types.js';
import { STREAM_EVENT_CHANNEL } from '@lrdchat/stream';
import { DEFAULT_API_TYPE } from '@lrdchat/constants';
import { runStreamTurn, abortTurn, toModelMessages, buildLanguageModel } from '../ai/ai.js';

const TITLE_INSTRUCTION = 'Summarize this chat session as a title. ALWAYS Return ONLY 5-6 words of plain text describing the main topic or the problem it solved. ALWAYS RETURN TITLE. Do NOT answer the question. Use no markdown, no quotes, no bullet points and no sentence punctuation — return just the title.';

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

  // Derive a session title from raw AI content. Reasoning models often return
  // a full answer instead of a concise title, so we take the first sentence,
  // strip markdown/fences/bullets, and cap at 125 chars. Returns 'New Chat'
  // if empty.
  const extractTitle = (raw: string): string => {
    if (!raw) return 'New Chat';
    const text = raw
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\n/g, ' ')
      .replace(/\*\*[^*]*\*\*/g, '')
      .replace(/`[^`]*`/g, '')
      .replace(/^\s*#{1,6}\s*/g, '')
      .replace(/^\s*[-*+>\s]+/g, '');
    const firstSentence = text.split(/[.!?]/)[0] ?? text;
    const cleaned = firstSentence.replace(/^["']/, '').replace(/["']$/, '').trim();
    if (cleaned.length > 125) {
      const cut = cleaned.slice(0, 125).lastIndexOf(' ');
      return (cut > 0 ? cleaned.slice(0, cut) : cleaned).trim() || 'New Chat';
    }
    return cleaned || 'New Chat';
  };

  // Generate session title via a non-streaming LLM call, through the same
  // `buildLanguageModel` the chat stream uses — one provider-resolution path
  // for every kind of generation, not a second hand-rolled request/response
  // shape per backend.
  ipcMain.handle('ai:generateTitle', async (_event, params: {
    userMessage: string;
    aiResponse: string;
    apiEndpoint: string;
    model: string;
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    apiKey?: string;
    apiType?: ApiType;
  }): Promise<string> => {
    try {
      const { userMessage, aiResponse, apiEndpoint, model, systemPrompt, temperature, maxTokens, apiKey } = params;
      const type: ApiType = params.apiType || DEFAULT_API_TYPE;

      const titleMessages: ChatMessage[] = [];
      if (systemPrompt) {
        titleMessages.push({ role: 'system', content: systemPrompt });
      }
      titleMessages.push({ role: 'system', content: TITLE_INSTRUCTION });
      if (userMessage) {
        titleMessages.push({ role: 'user', content: userMessage });
      }
      if (aiResponse) {
        titleMessages.push({ role: 'assistant', content: aiResponse });
      }

      const result = await generateText({
        model: buildLanguageModel(type, apiEndpoint, apiKey, model),
        messages: toModelMessages(titleMessages),
        allowSystemInMessages: true,
        temperature: temperature ?? 0.3,
        maxOutputTokens: maxTokens ?? 4096,
        // A hybrid-thinking model can otherwise spend its whole response on
        // reasoning and never reach the actual answer — irrelevant for a
        // normal chat turn (the UI shows the thinking phase), but a title has
        // no UI to show one in and needs the short answer itself. Anthropic
        // has a native `thinking` provider option for this; OpenAI-compatible
        // reasoning backends/proxies conventionally key it off `enable_thinking`
        // in the request body, forwarded verbatim via `providerOptions`.
        providerOptions:
          type === 'anthropic'
            ? { anthropic: { thinking: { type: 'disabled' } } }
            : { lrdChat: { enable_thinking: false } },
      });

      return extractTitle(result.text);
    } catch (error) {
      console.error('Title generation failed:', error);
      throw error;
    }
  });
}
