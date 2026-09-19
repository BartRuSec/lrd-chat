import type { ApiType } from '../../types';

// AI-powered title generation
export async function generateTitleWithAI(
  userMessage: string,
  apiEndpoint: string,
  model: string,
  systemPrompt?: string,
  temperature?: number,
  maxTokens?: number,
  apiKey?: string,
  apiType?: ApiType,
): Promise<string | null> {
  try {
    const electron = window.electron;
    if (!electron) return null;

    const title = await electron.generateTitle({
      userMessage,
      apiEndpoint,
      model,
      systemPrompt,
      temperature: temperature ?? 0.3,
      maxTokens: maxTokens ?? 30,
      apiKey,
      apiType,
    });

    return title && title.length >= 2 ? title : null;
  } catch {
    return null;
  }
}

// Generate a short session title from the first user message and AI response
// Hybrid approach: heuristic fast path + AI response word enrichment
export async function generateSessionTitle(
  userMessage: string,
  aiResponse: string,
  _apiEndpoint: string,
  _model: string,
): Promise<string> {
  try {
    // Strategy 1: Heuristic fast path — extract key topic from user message
    const trimmedUser = userMessage.trim();
    let title = '';

    const questionPattern = /^(what|how|why|when|where|who|can|should|is|are|do|does)\b/i;
    const imperativePattern = /^(write|create|explain|summarize|translate|convert|fix|debug|list|generate|describe|compare)/i;

    if (questionPattern.test(trimmedUser)) {
      // For questions: extract key terms after the question word
      const words = trimmedUser.split(/\s+/).slice(0, 5).join(' ');
      title = words.replace(/[?].*$/, '').trim();
    } else if (imperativePattern.test(trimmedUser)) {
      // For commands: extract the action + key object
      const words = trimmedUser.split(/\s+/).slice(0, 6).join(' ');
      title = words.replace(/[:;,.].*$/, '').trim();
    } else {
      // General: take first meaningful phrase (up to first punctuation or 6 words)
      const match = trimmedUser.match(/^(\S+(?:\s+\S+){0,5})(?:[.?!,;]|$)/);
      title = match ? match[1].trim() : trimmedUser.slice(0, 40);
    }

    // Strategy 2: If title is too short or generic, use AI response word enrichment
    if (title.length < 4 || isTooShortOrGeneric(title)) {
      // Try heuristic enrichment from AI response context first
      const aiWords = aiResponse.split(/\s+/).filter((w) => w.length > 3).slice(0, 3);
      if (aiWords.length > 0) {
        title = title ? `${title} (${aiWords.slice(0, 2).join(' ')})` : aiWords.join(' ');
      }

      // If still generic after enrichment, fall back to "New Chat"
      if (title.length < 4 || isTooShortOrGeneric(title)) {
        title = 'New Chat';
      }
    }

    // Truncate to reasonable length
    if (title.length > 45) {
      title = title.slice(0, 42) + '...';
    }

    // Final fallback
    if (!title || title.length < 2) {
      title = 'New Chat';
    }

    return title;
  } catch {
    return 'New Chat';
  }
}

export function isTooShortOrGeneric(title: string): boolean {
  const generic = ['new chat', 'chat', 'conversation', 'help', 'hello', 'hi', 'hey'];
  return generic.includes(title.toLowerCase().trim());
}
