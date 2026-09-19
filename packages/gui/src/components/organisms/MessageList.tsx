import React, { useEffect, useRef, useCallback, useState } from 'react';
import { Box, Typography } from '@mui/material';
import MessageBubble from '../molecules/MessageBubble';
import AssistantTurn from '../molecules/AssistantTurn';
import type { Message } from '../../types';
import type { TurnState } from '../../utils/turnReducer';

interface MessageListProps {
  messages: Message[];
  /** The active session's open turn — the one live answer bubble, or none. */
  turn?: TurnState;
  activeSessionId: string | null;
}

/**
 * The scrollable message area: empty state, persisted message bubbles and —
 * while a generation is in flight — the single live `AssistantTurn` bubble,
 * which carries its own tool chips and artifacts. Owns the
 * scroll-to-bottom logic: `stickToBottom` flips to false when the user
 * scrolls up to read history; a new session always starts pinned to the
 * bottom (render-phase reset — the documented pattern for adjusting state
 * when a prop changes).
 */
const MessageList: React.FC<MessageListProps> = ({ messages, turn, activeSessionId }) => {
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
    if (turn && stickToBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turn, stickToBottom]);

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
  }, [messages, stickToBottom]);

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
      {messages.length === 0 && !turn && (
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

      {/* The one live answer bubble — open across every agentic round, and
          carrying the turn's tool chips and produced files. */}
      {turn && <AssistantTurn turn={turn} />}

      <div ref={messagesEndRef} />
    </Box>
  );
};

export default MessageList;
