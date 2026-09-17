/* eslint-disable react-hooks/purity */
import React, { useEffect, useRef, useCallback, useState } from 'react';
import { Box, Typography } from '@mui/material';
import MessageBubble from '../molecules/MessageBubble';
import ToolCallList from '../molecules/ToolCallList';
import ArtifactList from '../molecules/ArtifactList';
import type { Message } from '../../types';

interface MessageListProps {
  messages: Message[];
  /** REQUIRED — the empty state renders only when messages.length === 0 && !isLoading. */
  isLoading: boolean;
  isThinking: boolean;
  streamingText: string;
  activeSessionId: string | null;
}

/**
 * The scrollable message area: empty state, message bubbles, the
 * thinking/streaming bubble and the ToolCallList/ArtifactList (which
 * self-read the chat store, so they take no props here). Owns the
 * scroll-to-bottom logic: `stickToBottom` flips to false when the user
 * scrolls up to read history; a new session always starts pinned to the
 * bottom (render-phase reset — the documented pattern for adjusting state
 * when a prop changes).
 */
const MessageList: React.FC<MessageListProps> = ({
  messages,
  isLoading,
  isThinking,
  streamingText,
  activeSessionId,
}) => {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const [stickToBottom, setStickToBottom] = useState(true);
  const [prevSessionId, setPrevSessionId] = useState(activeSessionId);
  if (prevSessionId !== activeSessionId) {
    setPrevSessionId(activeSessionId);
    setStickToBottom(true);
  }

  const handleScroll = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    setStickToBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  }, []);

  // While streaming, follow the bottom INSTANTLY on each chunk — smooth
  // scroll animations restarting per chunk fight each other and make the
  // viewport visibly jitter. Only follow while the user is near the bottom
  // (scrolling up to read history must not yank the viewport down).
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    if (streamingText && stickToBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [streamingText, stickToBottom]);

  // Structural changes smooth-scroll to the latest content: a new USER
  // message always (you just sent it — show it even while reading history),
  // anything else only while following the bottom. A completed generation
  // must not yank a user who scrolled up to read history.
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const lastMessage = messages[messages.length - 1];
    if (lastMessage?.role === 'user' || stickToBottom) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, [messages, isThinking, stickToBottom]);

  return (
    <Box
      ref={messagesContainerRef}
      onScroll={handleScroll}
      data-testid="messages-container"
      sx={{
        flexGrow: 1,
        overflow: 'auto',
         px: { xs: 1.5, sm: 2.5 },
         py: 2,
        display: 'flex',
        flexDirection: 'column',
          gap: 2,
        minWidth: 0,
      }}
    >
      {messages.length === 0 && !isLoading && (
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flexGrow: 1, opacity: 0.5 }}>
          <Typography variant="h5" color="text.secondary">
            Start a conversation
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            Send a message to begin
          </Typography>
        </Box>
      )}

      {messages.map((message) => (
        <MessageBubble key={message.id} message={message} />
      ))}

      {/* During thinking phase: show only the Thinking indicator inline */}
      {isThinking && !streamingText && (
        <MessageBubble
          message={{
            id: 'thinking',
            sessionId: activeSessionId || '',
            role: 'assistant',
            content: '',
            createdAt: Date.now(),
          }}
          isStreaming
        />
      )}

      {/* After thinking: show streaming response */}
      {!isThinking && streamingText && (
        <MessageBubble
          message={{
            id: 'streaming',
            sessionId: activeSessionId || '',
            role: 'assistant',
            content: streamingText,
            createdAt: Date.now(),
          }}
          isStreaming
        />
      )}

      {/* Tool usage chips during agentic generation (transient) */}
      <ToolCallList />
      <ArtifactList />

      <div ref={messagesEndRef} />
    </Box>
  );
};

export default MessageList;
