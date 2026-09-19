import React, { useCallback } from 'react';
import { Box } from '@mui/material';
import MessageList from './MessageList';
import BackgroundGenerationToast from './BackgroundGenerationToast';
import StreamingIndicator from '../atoms/StreamingIndicator';
import ChatInput from '../molecules/ChatInput';
import { useChat } from '../../hooks/useChat';
import { useChatStore } from '../../stores/chatStore';
import { useSessionStore } from '../../stores/sessionStore';

const ChatWindow: React.FC = () => {
  const { messages, turn, isStreaming, isThinking, hasBackgroundGenerating, stopGeneration, backgroundGenerationToast } =
    useChat();
  const activeSessionId = useSessionStore((s) => s.activeSessionId);

  // Handle background generation toast click.
  // Reads FRESH state inside the handler — never a closure-captured toast
  // (stale-closure fix). Covers toasts cleared/replaced externally since
  // render (deleted-session toasts, which deleteSession now clears, bail out).
  const handleToastClick = useCallback(() => {
    const chatStore = useChatStore.getState();
    const toast = chatStore.backgroundGenerationToast;
    if (!toast) return;

    // The message is already persisted — just switch to the session.
    useSessionStore.getState().switchSession(toast.sessionId);

    // Clean up pendingResponses entry (so green dot disappears) + clear the toast
    const newPending = new Map(chatStore.pendingResponses);
    newPending.delete(toast.sessionId);
    useChatStore.setState({ pendingResponses: newPending, backgroundGenerationToast: null });
  }, []);

  // Stop the active session's generation — the store resolves the target.
  const handleStop = useCallback(() => {
    stopGeneration();
  }, [stopGeneration]);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }}>
      <MessageList messages={messages} turn={turn} activeSessionId={activeSessionId} />

      {/* Thinking / loading / generating indicator bar */}
      <StreamingIndicator
        thinking={isThinking}
        generating={isStreaming && !isThinking}
        backgroundGenerating={!isStreaming && hasBackgroundGenerating}
      />

      {/* Background response ready bar */}
      <BackgroundGenerationToast toast={backgroundGenerationToast} onClick={handleToastClick} />

      <ChatInput isStreaming={isStreaming} onStop={handleStop} />
    </Box>
  );
};

export default ChatWindow;
