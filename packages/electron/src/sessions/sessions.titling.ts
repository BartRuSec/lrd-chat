import { DEFAULT_CONTEXT_TOKENS, computeInputBudget, estimateTokens } from '@lrd-chat/shared/tokenBudget';
import type { ChatMessage, Message } from '../types.js';
import { generateCompletion, getModels } from '../ai/ai.js';
import { getSettings } from '../settings/settings.js';
import { resolveApiKey } from '../secrets/secrets.js';
import { createLogger } from '../logging/logging.js';

const log = createLogger('sessions');

/**
 * Private: session-title generation — a business decision that merely USES
 * the model, not AI-mechanics itself (see `ai/AGENTS.md`'s scoping note).
 * Only `sessions.ts` imports this.
 */

const TITLE_INSTRUCTION = 'Summarize the chat session above as a title. ALWAYS Return ONLY 5-6 words of plain text describing the main topic or the problem it solved. Write the title in the same language as the user messages in the chat (the main language of the chat), not in English unless the chat is in English. ALWAYS RETURN TITLE. Do NOT answer the question. Use no markdown, no quotes, no bullet points and no sentence punctuation — return just the title.';

/** Post-turn titling only needs the gist of the opening exchange — keep it cheap. */
const INITIAL_TRANSCRIPT_TOKENS = 2000;
/** Tool results can be huge (`MCP_TOOL_RESULT_CAP`); the title only needs a hint of what came back. */
const TOOL_RESULT_PREVIEW_CHARS = 200;
/** Tokens reserved for the transcript wrapper tags around the conversation. */
const WRAPPER_TOKENS = 32;

const preview = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > TOOL_RESULT_PREVIEW_CHARS ? `${flat.slice(0, TOOL_RESULT_PREVIEW_CHARS)}…` : flat;
};

/**
 * One message as transcript text. Tool calls and attachments are rendered
 * too: a turn that opens with MCP tool calls often has NO final assistant
 * text, so they are the only signal of what the session is about.
 */
const renderMessage = (message: Message): string => {
  const lines: string[] = [];
  const text = message.content.trim();
  const label = message.role === 'user' ? 'User' : 'Assistant';
  if (text) lines.push(`${label}: ${text}`);
  for (const attachment of message.attachments ?? []) {
    lines.push(`[attachment: ${attachment.filename}]`);
  }
  for (const call of message.toolCalls ?? []) {
    const outcome = call.error ? `error: ${preview(call.error)}` : call.result ? `result: ${preview(call.result)}` : call.status;
    lines.push(`[tool ${call.serverName}/${call.toolName} — ${outcome}]`);
  }
  return lines.join('\n');
};

const clip = (block: string, tokens: number): string =>
  estimateTokens(block) <= tokens ? block : `${block.slice(0, Math.max(tokens, 1) * 4)}…`;

/**
 * Renders a chat as plain text for the title model. Without a budget every
 * message is included. With one, the opening message is always kept (it states
 * the intent) plus as many of the NEWEST messages as fit; the gap is marked.
 * A single oversized message is clipped rather than dropped.
 */
export const buildTitleTranscript = (messages: Message[], budgetTokens?: number): string => {
  const blocks = messages.filter((m) => m.role !== 'system').map(renderMessage).filter((b) => b !== '');
  if (budgetTokens === undefined || blocks.length === 0) return blocks.join('\n\n');

  const head = clip(blocks[0], Math.max(Math.floor(budgetTokens / 4), 1));
  let remaining = budgetTokens - estimateTokens(head);
  const tail: string[] = [];
  let i = blocks.length - 1;
  for (; i >= 1; i--) {
    const cost = estimateTokens(blocks[i]);
    if (cost > remaining) {
      if (tail.length === 0 && remaining > 0) {
        tail.unshift(clip(blocks[i], remaining));
        i--;
      }
      break;
    }
    remaining -= cost;
    tail.unshift(blocks[i]);
  }
  const omitted = i >= 1;
  return [head, ...(omitted ? ['[…earlier messages omitted…]'] : []), ...tail].join('\n\n');
};

/**
 * Token budget for the transcript of a full-chat title: the model's context
 * window (user override first, then the backend's reported size) minus what
 * the request already spends on the answer, system prompt and instruction.
 */
const fullTranscriptBudget = async (): Promise<number> => {
  const { contextTokens, selectedModel, maxTokens, systemPrompt } = getSettings();
  let ctx = contextTokens;
  if (ctx === undefined) {
    try {
      ctx = (await getModels()).find((model) => model.id === selectedModel)?.maxContextTokens;
    } catch {
      // Backend unreachable for /models — the default window is a safe floor.
    }
  }
  const fixed = estimateTokens(systemPrompt ?? '') + estimateTokens(TITLE_INSTRUCTION) + WRAPPER_TOKENS;
  return Math.max(computeInputBudget(ctx ?? DEFAULT_CONTEXT_TOKENS, maxTokens) - fixed, 256);
};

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
  messages: Message[];
  /** `initial`: a capped look at the opening exchange (post-turn). `full`: the whole chat, trimmed to the context window (regenerate). */
  mode: 'initial' | 'full';
}): Promise<string> => {
  try {
    const { messages, mode } = params;
    const transcript = buildTitleTranscript(
      messages,
      mode === 'full' ? await fullTranscriptBudget() : INITIAL_TRANSCRIPT_TOKENS,
    );
    // Connection/model settings are main-process-owned — read them here.
    const { apiEndpoint, selectedModel: model, systemPrompt, temperature, maxTokens, apiKey, apiKeyExpression, apiType } = getSettings();

    const titleMessages: ChatMessage[] = [];
    if (systemPrompt) {
      titleMessages.push({ role: 'system', content: systemPrompt });
    }
    // One user message, instruction LAST: with the conversation as separate
    // user/assistant turns the model tends to continue it instead of titling it.
    titleMessages.push({
      role: 'user',
      content: `<chat>\n${transcript}\n</chat>\n\n${TITLE_INSTRUCTION}`,
    });

    const text = await generateCompletion({
      messages: titleMessages,
      apiEndpoint,
      model,
      apiKey: await resolveApiKey({ apiKey, apiKeyExpression }),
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
