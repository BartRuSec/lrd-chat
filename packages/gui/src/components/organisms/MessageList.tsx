import React, { useEffect, useRef, useCallback, useState } from 'react';
import { Box, IconButton, Typography } from '@mui/material';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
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

/** Distance (px) from the bottom within which a scroll re-latches to "follow". */
const RELATCH_THRESHOLD_PX = 8;
/** Window (ms) during which our own programmatic scrolls are ignored by the
 *  scroll listener — must cover a `behavior: 'smooth'` scroll's event tail,
 *  not just its (synchronous) start. */
const PROGRAMMATIC_SCROLL_SUPPRESS_MS = 150;

/**
 * The scrollable message area: empty state, persisted message bubbles and —
 * while a generation is in flight — the single live `AssistantTurn` bubble,
 * which carries its own tool chips and artifacts. Owns the
 * scroll-to-bottom logic: `stickToBottom` flips to false the moment the user
 * scrolls up (wheel/touch/keyboard, or the scrollbar) to read history, and
 * back to true once they manually scroll back near the bottom, or via the
 * floating jump-to-bottom button; a new session always starts pinned to the
 * bottom (render-phase reset — the documented pattern for adjusting state
 * when a prop changes).
 */
const MessageList: React.FC<MessageListProps> = ({ messages, turn, activeSessionId }) => {
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const [stickToBottom, setStickToBottom] = useState(true);
  const [prevSessionId, setPrevSessionId] = useState(activeSessionId);
  if (prevSessionId !== activeSessionId) {
    setPrevSessionId(activeSessionId);
    setStickToBottom(true);
  }
  // A new OUTGOING user message always resumes following (you just sent it —
  // show it, and the response that follows, even if you were reading
  // history). Render-phase adjustment, like the session-id reset above.
  const lastMessage = messages[messages.length - 1];
  const lastMessageId = lastMessage?.id ?? null;
  const [prevLastMessageId, setPrevLastMessageId] = useState(lastMessageId);
  if (lastMessageId !== prevLastMessageId) {
    setPrevLastMessageId(lastMessageId);
    if (lastMessage?.role === 'user') {
      setStickToBottom(true);
    }
  }

  // Scroll events caused by OUR OWN programmatic scrolling must not be read
  // as "the user scrolled away" by handleScroll below. A boolean flag can't
  // do this reliably — `behavior: 'smooth'` spreads its scroll events out
  // over time — so we suppress for a short window instead.
  const suppressUntilRef = useRef(0);
  const scrollToBottom = useCallback((behavior: ScrollBehavior) => {
    const el = messagesContainerRef.current;
    if (!el) return;
    suppressUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_SUPPRESS_MS;
    if (behavior === 'smooth') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  // Re-latches or unsticks based on the user's own scroll position (covers
  // scrollbar-drag, which fires no wheel/touch event); ignored during our
  // own programmatic scrolls above.
  const handleScroll = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    if (performance.now() < suppressUntilRef.current) return;
    setStickToBottom(el.scrollHeight - el.scrollTop - el.clientHeight < RELATCH_THRESHOLD_PX);
  }, []);

  // Any user-initiated upward scroll intent unsticks IMMEDIATELY — no
  // distance threshold to outrun while stream chunks keep re-snapping the
  // view before a threshold-based check would otherwise catch up.
  const unstick = useCallback(() => setStickToBottom(false), []);
  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      if (e.deltaY < 0) unstick();
    },
    [unstick],
  );
  const touchStartYRef = useRef<number | null>(null);
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  }, []);
  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      const startY = touchStartYRef.current;
      const currentY = e.touches[0]?.clientY;
      if (startY == null || currentY == null) return;
      // Finger moving down the screen scrolls content up (toward the top).
      if (currentY - startY > 0) unstick();
      touchStartYRef.current = currentY;
    },
    [unstick],
  );
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home') unstick();
    },
    [unstick],
  );

  // While streaming, follow the bottom INSTANTLY on each chunk — smooth
  // scroll animations restarting per chunk fight each other and make the
  // viewport visibly jitter. Only follow while the user is near the bottom
  // (scrolling up to read history must not yank the viewport down).
  useEffect(() => {
    if (turn && stickToBottom) scrollToBottom('auto');
  }, [turn, stickToBottom, scrollToBottom]);

  // Structural changes smooth-scroll to the latest content, but only while
  // following the bottom (the render-phase adjustment above already covers
  // a new outgoing user message) — a completed generation must not yank a
  // user who scrolled up to read history.
  useEffect(() => {
    if (stickToBottom) scrollToBottom('smooth');
  }, [messages, stickToBottom, scrollToBottom]);

  const handleJumpToBottom = useCallback(() => {
    setStickToBottom(true);
    scrollToBottom('smooth');
  }, [scrollToBottom]);

  return (
    <Box sx={{ position: 'relative', flexGrow: 1, minHeight: 0, display: 'flex' }}>
      <Box
        ref={messagesContainerRef}
        onScroll={handleScroll}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onKeyDown={handleKeyDown}
        data-testid="messages-container"
        sx={{
          flex: 1,
          minHeight: 0,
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
      </Box>

      {!stickToBottom && (
        <IconButton
          onClick={handleJumpToBottom}
          aria-label="Jump to latest message"
          size="small"
          sx={{
            position: 'absolute',
            bottom: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            bgcolor: 'background.paper',
            opacity: 0.85,
            boxShadow: 2,
            '&:hover': { opacity: 1, bgcolor: 'background.paper' },
          }}
        >
          <KeyboardArrowDownIcon fontSize="small" />
        </IconButton>
      )}
    </Box>
  );
};

export default MessageList;
