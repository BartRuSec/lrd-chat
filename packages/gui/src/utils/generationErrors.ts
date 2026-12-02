import type { GenerationErrorKind } from '@lrd-chat/shared/stream';

/**
 * Non-technical messages for failed AI generations.
 *
 * This module does NOT classify. The main process owns the error → kind
 * mapping (it is where the HTTP status and the thrown error live) and sends a
 * structured `{ kind, status }` on the stream; this module only turns that
 * into a sentence — the same ownership split `formatEndpointError` has with
 * `ai:testConnection`. It used to regex `/returned (\d{3})/` out of a
 * formatted error string, which broke silently whenever the main process
 * reworded a message.
 *
 * English only for now — localization is planned but not implemented yet.
 */

/** User-facing message for each error kind. */
const KIND_MESSAGES: Record<GenerationErrorKind, string> = {
  unauthorized: 'Authentication failed. Check your API key.',
  forbidden: 'Access denied. Check your API key.',
  'not-found': 'Model not found. Check the selected model.',
  'rate-limited': 'Rate limit exceeded. Please wait and try again.',
  unreachable: 'AI server is not running. Start it and check the endpoint.',
  'no-response': 'The server returned no response.',
  timeout:
    'The AI server did not start responding in time. Raise the response timeout in Settings → Connection, or shorten the conversation.',
  'empty-response': 'The model stopped without giving an answer. Try again.',
  truncated: 'The answer was cut off because the model hit its output limit. Raise the max tokens in Settings or try again.',
  'empty-messages': 'There are no messages to send.',
  'no-model': 'No model selected. Choose a model and try again.',
  aborted: 'Generation stopped.',
  other: 'Something went wrong. Please try again.',
};

/**
 * A non-technical message for a failed generation, keeping the HTTP status
 * when the backend reported one.
 */
export const formatGenerationError = (kind: GenerationErrorKind, status?: number): string => {
  const message = KIND_MESSAGES[kind] ?? KIND_MESSAGES.other;
  return status ? `Error ${status}: ${message}` : message;
};
