import React, { useCallback } from 'react';
import { Box } from '@mui/material';
import MessageList from './MessageList';
import StreamingIndicator from '../atoms/StreamingIndicator';
import ChatInput from '../molecules/ChatInput';
import { useActiveTurn, useChat } from '../../hooks/useChat';
import { useMessages } from '../../hooks/useMessages';
import { useSessionStore } from '../../stores/sessionStore';

const ChatWindow: React.FC = () => {
  const turn = useActiveTurn();
  const { isStreaming, isThinking, hasBackgroundGenerating, stopGeneration } = useChat();
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  // The persisted rows of the active session — the TanStack Query cache,
  // refreshed by the main process's `data:changed` broadcast.
  const { messages } = useMessages(activeSessionId);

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

      <ChatInput isStreaming={isStreaming} onStop={handleStop} />
    </Box>
  );
};

export default ChatWindow;