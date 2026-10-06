import { eventsChannel } from '../../utils/eventsChannel';

// AI-powered title generation. The assistant's answer is the primary basis for
// the title; the user's message is passed along as context. Connection/model
// settings are main-process-owned — only the turn content crosses IPC.
export async function generateTitleWithAI(
  userMessage: string,
  aiResponse: string,
): Promise<string | null> {
  try {
    const electron = eventsChannel();

    const title = await electron.generateTitle({
      userMessage,
      aiResponse,
    });

    return title && title.length >= 2 ? title : null;
  } catch {
    return null;
  }
}

// Heuristic session title from the first user message alone. Used only when
// AI generation is unavailable or unhelpful, so it must be language-agnostic:
// the general pattern (first meaningful phrase) works in any language, while
// the question/imperative patterns only help for English input.
export async function generateSessionTitle(userMessage: string): Promise<string> {
  try {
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

    if (title.length < 4 || isTooShortOrGeneric(title)) {
      title = 'New Chat';
    }

    if (title.length > 45) {
      title = title.slice(0, 42) + '...';
    }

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
