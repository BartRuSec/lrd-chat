import React, { useCallback } from 'react';
import { Box } from '@mui/material';
import MessageList from './MessageList';
import BackgroundGenerationToast from './BackgroundGenerationToast';
import StreamingIndicator from '../atoms/StreamingIndicator';
import ChatInput from '../molecules/ChatInput';
import { useChat } from '../../hooks/useChat';
import { useChatStore } from '../../stores/chatStore';
import { useSessionStore } from '../../stores/sessionStore';

const ChatWindow: React.FC<{ onSendError?: (error: string) => void; onModelLoadError?: (error: string) => void }> = ({
  onSendError,
  onModelLoadError,
}) => {
  const { messages, isStreaming, stopGeneration, backgroundGenerationToast } = useChat();
  const streamingText = useChatStore((s) => s.streamingText);
  const isLoading = useChatStore((s) => s.isLoading);
  const isThinking = useChatStore((s) => s.isThinking);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  // Per-session generation map — indicator props derive from it (no stale-set dependency).
  const generatingSessions = useChatStore((s) => s.generatingSessions);
  const hasBackgroundGenerating = Array.from(generatingSessions.keys()).some((id) => id !== activeSessionId);

  // Handle background generation toast click.
  // Reads FRESH state inside the handler — never a closure-captured toast
  // (stale-closure fix). Covers toasts cleared/replaced externally since
  // render (deleted-session toasts, which deleteSession now clears, bail out).
  const handleToastClick = useCallback(async () => {
    const chatStore = useChatStore.getState();
    const toast = chatStore.backgroundGenerationToast;
    if (!toast) return;

    if (toast.isError) {
      onModelLoadError?.(`Background generation failed for "${toast.sessionName}": ${toast.content || 'Unknown error'}`);
    }

    // Message is already persisted in handleStreamDone — just switch to session
    useSessionStore.getState().switchSession(toast.sessionId);

    // Clean up pendingResponses entry (so green dot disappears) + clear the toast
    const newPending = new Map(chatStore.pendingResponses);
    newPending.delete(toast.sessionId);
    useChatStore.setState({ pendingResponses: newPending, backgroundGenerationToast: null });
  }, [onModelLoadError]);

  // Stop the active session's generation — the store resolves the target.
  const handleStop = useCallback(() => {
    stopGeneration();
  }, [stopGeneration]);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }}>
      <MessageList
        messages={messages}
        isLoading={isLoading}
        isThinking={isThinking}
        streamingText={streamingText}
        activeSessionId={activeSessionId}
      />

      {/* Thinking / loading / generating indicator bar */}
      <StreamingIndicator
        thinking={isThinking}
        generating={isStreaming && !isThinking}
        backgroundGenerating={!isStreaming && hasBackgroundGenerating}
      />

      {/* Background response ready bar + background generation toast */}
      <BackgroundGenerationToast toast={backgroundGenerationToast} onClick={handleToastClick} />

      <ChatInput
        onSendError={onSendError}
        isStreaming={isStreaming}
        onStop={handleStop}
      />
    </Box>
  );
};

export default ChatWindow;
