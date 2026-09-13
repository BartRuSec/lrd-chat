import { useChatStore } from '../stores/chatStore';
import { useSessionStore } from '../stores/sessionStore';

export const useChat = () => {
  const messages = useChatStore((s) => s.messages);
  const isLoading = useChatStore((s) => s.isLoading);
  const isThinking = useChatStore((s) => s.isThinking);
  const streamingText = useChatStore((s) => s.streamingText);
  const loadMessages = useChatStore((s) => s.loadMessages);
  const addMessage = useChatStore((s) => s.addMessage);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const setStreamingText = useChatStore((s) => s.setStreamingText);
  const setIsLoading = useChatStore((s) => s.setIsLoading);
  const setIsThinking = useChatStore((s) => s.setIsThinking);
  const stopGeneration = useChatStore((s) => s.stopGeneration);
  const clearChat = useChatStore((s) => s.clearChat);
  const backgroundGenerationToast = useChatStore((s) => s.backgroundGenerationToast);
  const abortSession = useChatStore((s) => s.abortSession);

  // Derived: the ACTIVE session has an in-flight generation (replaces stored isStreaming).
  const generatingSessions = useChatStore((s) => s.generatingSessions);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const isStreaming = generatingSessions.has(activeSessionId ?? '');

  return {
    messages,
    isLoading,
    isThinking,
    streamingText,
    isStreaming,
    loadMessages,
    addMessage,
    sendMessage,
    setStreamingText,
    setIsLoading,
    setIsThinking,
    stopGeneration,
    clearChat,
    backgroundGenerationToast,
    abortSession,
  };
};
