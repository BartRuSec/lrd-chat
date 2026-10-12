import type { ChatMessage } from '../types.js';
import { generateCompletion } from '../ai/ai.js';
import { getSettings } from '../settings/settings.js';
import { createLogger } from '../logging/logging.js';

const log = createLogger('sessions');

/**
 * Private: session-title generation — a business decision that merely USES
 * the model, not AI-mechanics itself (see `ai/AGENTS.md`'s scoping note).
 * Only `sessions.ts` imports this.
 */

const TITLE_INSTRUCTION = 'Summarize this chat session as a title. ALWAYS Return ONLY 5-6 words of plain text describing the main topic or the problem it solved. ALWAYS RETURN TITLE. Do NOT answer the question. Use no markdown, no quotes, no bullet points and no sentence punctuation — return just the title.';

/**
 * Derive a session title from raw AI content. Reasoning models often return
 * a full answer instead of a concise title, so we take the first sentence,
 * strip markdown/fences/bullets, and cap at 125 chars. Returns 'New Chat'
 * if empty.
 */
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

/**
 * Generates a session title via a non-streaming LLM call, through the same
 * `ai/ai.ts`'s `generateCompletion` every one-shot generation goes through —
 * one provider-resolution path, not a second hand-rolled request/response
 * shape per backend. Reasoning is explicitly disabled: a hybrid-thinking
 * model can otherwise spend its whole response on reasoning and never reach
 * the actual answer — irrelevant for a normal chat turn (the UI shows the
 * thinking phase), but a title has no UI to show one in and needs the short
 * answer itself.
 */
export const generateSessionTitle = async (params: {
  userMessage: string;
  aiResponse: string;
}): Promise<string> => {
  try {
    const { userMessage, aiResponse } = params;
    // Connection/model settings are main-process-owned — read them here.
    const { apiEndpoint, selectedModel: model, systemPrompt, temperature, maxTokens, apiKey, apiType } = getSettings();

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

    const text = await generateCompletion({
      messages: titleMessages,
      apiEndpoint,
      model,
      apiKey,
      apiType,
      temperature: temperature ?? 0.3,
      maxTokens,
      reasoningEnabled: false,
    });

    return extractTitle(text);
  } catch (error) {
    log.error('Title generation failed:', error);
    throw error;
  }
};

const GENERIC_TITLES = ['new chat', 'chat', 'conversation', 'help', 'hello', 'hi', 'hey'];

/**
 * Heuristic session title from the first user message alone. Used only when
 * AI generation is unavailable or unhelpful, so it must be language-agnostic:
 * the general pattern (first meaningful phrase) works in any language, while
 * the question/imperative patterns only help for English input. Returns
 * 'New Chat' when nothing meaningful can be derived.
 */
export const generateHeuristicTitle = (userMessage: string): string => {
  const trimmedUser = userMessage.trim();
  let title = '';

  const questionPattern = /^(what|how|why|when|where|who|can|should|is|are|do|does)\b/i;
  const imperativePattern = /^(write|create|explain|summarize|translate|convert|fix|debug|list|generate|describe|compare)/i;

  if (questionPattern.test(trimmedUser)) {
    const words = trimmedUser.split(/\s+/).slice(0, 5).join(' ');
    title = words.replace(/[?].*$/, '').trim();
  } else if (imperativePattern.test(trimmedUser)) {
    const words = trimmedUser.split(/\s+/).slice(0, 6).join(' ');
    title = words.replace(/[:;,.].*$/, '').trim();
  } else {
    const match = trimmedUser.match(/^(\S+(?:\s+\S+){0,5})(?:[.?!,;]|$)/);
    title = match ? match[1].trim() : trimmedUser.slice(0, 40);
  }

  if (title.length < 4 || GENERIC_TITLES.includes(title.toLowerCase().trim())) return 'New Chat';
  if (title.length > 45) title = title.slice(0, 42) + '...';
  return title.length < 2 ? 'New Chat' : title;
};
