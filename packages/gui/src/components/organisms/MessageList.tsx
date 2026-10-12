import React, { useEffect, useLayoutEffect, useRef, useCallback, useState } from 'react';
import { Box, IconButton, Typography } from '@mui/material';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import MessageBubble from '../molecules/MessageBubble';
import AssistantTurn from '../molecules/AssistantTurn';
import type { Message } from '../../types';
import type { TurnState } from '@lrd-chat/shared/turn';
import { getScrollPosition, setScrollPosition } from '../../utils/scrollMemory';

interface MessageListProps {
  messages: Message[];
  /** The active session's open turn — the one live answer bubble, or none. */
  turn?: TurnState;
  activeSessionId: string | null;
}

/** Distance (px) from the bottom within which a scroll re-latches to "follow". */
const RELATCH_THRESHOLD_PX = 8;
/** Scroll position is saved this long after the last scroll event. */
const SAVE_SCROLL_DEBOUNCE_MS = 150;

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
  // as "the user scrolled away" by handleScroll below. Rather than guessing
  // how long that takes (a `behavior: 'smooth'` scroll's event tail has no
  // fixed duration, and streaming can re-snap faster than any fixed window),
  // track what we last told the element to do and compare against the LIVE
  // position — self-corrects regardless of timing.
  //
  // `animated` matters: an `'auto'` snap is synchronous — the instant it
  // runs, scrollTop IS the target, so there is no "mid-flight" window to
  // wait out, and a later event showing a different position is necessarily
  // a separate, later action (streaming re-snapping to newer content, or a
  // genuine scrollbar drag) rather than this same scroll still in progress.
  // A `'smooth'` scroll, by contrast, animates over real time, so its own
  // tail of scroll events legitimately needs to be waited out.
  const pendingScrollRef = useRef<{ target: number; animated: boolean } | null>(null);

  // Remember where the user was reading, per session, so reopening the window
  // (or restarting) returns there. Debounced; only USER scrolling reaches it
  // (handleScroll ignores our own programmatic scrolls). `null` = at bottom.
  // The session whose saved position has been applied (or found absent). Until
  // then scroll events belong to the switch itself (content swapping under the
  // viewport), not to the user — saving them would clobber the position.
  const restoredForRef = useRef<string | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSessionIdRef = useRef(activeSessionId);
  useLayoutEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);
  const saveScroll = useCallback((scrollTop: number | null) => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || restoredForRef.current !== sessionId) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => setScrollPosition(sessionId, scrollTop), SAVE_SCROLL_DEBOUNCE_MS);
  }, []);
  useEffect(
    () => () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    },
    [],
  );

  // Restore the saved position once, when a session's messages first render.
  // `messages[0].sessionId` guards against a switch still showing the previous
  // session's rows. The auto-follow effect below must not undo it.
  const skipAutoFollowRef = useRef(false);
  const scrolledSessionRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!activeSessionId) {
      restoredForRef.current = null;
      return;
    }
    if (restoredForRef.current === activeSessionId) return;
    if (messages.length === 0 || messages[0].sessionId !== activeSessionId) return;
    restoredForRef.current = activeSessionId;
    const saved = getScrollPosition(activeSessionId);
    const el = messagesContainerRef.current;
    if (saved === null || !el) return;
    skipAutoFollowRef.current = true;
    scrolledSessionRef.current = activeSessionId;
    setStickToBottom(false);
    el.scrollTop = saved;
  }, [activeSessionId, messages]);
  const scrollToBottom = useCallback((behavior: ScrollBehavior) => {
    const el = messagesContainerRef.current;
    if (!el) return;
    pendingScrollRef.current = { target: el.scrollHeight - el.clientHeight, animated: behavior === 'smooth' };
    if (behavior === 'smooth') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  // Re-latches or unsticks based on the user's own scroll position (covers
  // scrollbar-drag, which fires no wheel/touch event).
  const handleScroll = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const pending = pendingScrollRef.current;
    if (pending) {
      const freshTarget = el.scrollHeight - el.clientHeight;
      if (freshTarget > pending.target + RELATCH_THRESHOLD_PX) {
        // Content grew since our last scroll call — this event reflects a
        // now-stale target, not user intent. The streaming effect will issue
        // a fresh scrollToBottom for the new content; leave stickToBottom as-is.
        return;
      }
      if (pending.animated && el.scrollTop < pending.target - RELATCH_THRESHOLD_PX) {
        return; // still catching up to our own smooth-scroll animation
      }
      pendingScrollRef.current = null; // arrived, and no new content since — safe to evaluate
    }
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < RELATCH_THRESHOLD_PX;
    setStickToBottom(atBottom);
    saveScroll(atBottom ? null : el.scrollTop);
  }, [saveScroll]);

  // Any user-initiated upward scroll intent unsticks IMMEDIATELY — no
  // distance threshold to outrun while stream chunks keep re-snapping the
  // view before a threshold-based check would otherwise catch up. Also
  // cancels any in-flight programmatic-scroll tracking so it can't keep
  // ignoring scroll events after the user has taken over.
  const unstick = useCallback(() => {
    pendingScrollRef.current = null;
    setStickToBottom(false);
  }, []);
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
    if (skipAutoFollowRef.current) {
      skipAutoFollowRef.current = false;
      return; // a restored reading position — leave it alone this once
    }
    if (!stickToBottom) return;
    // Opening a session (first rows of a session we have not scrolled yet)
    // JUMPS to the bottom — animating from the top through the whole history
    // is pointless. Smooth scrolling is only for new content arriving in the
    // session already on screen.
    const opening = messages.length > 0 && messages[0].sessionId !== scrolledSessionRef.current;
    if (opening) scrolledSessionRef.current = messages[0].sessionId;
    scrollToBottom(opening ? 'auto' : 'smooth');
  }, [messages, stickToBottom, scrollToBottom]);

  const handleJumpToBottom = useCallback(() => {
    setStickToBottom(true);
    scrollToBottom('smooth');
  }, [scrollToBottom]);

  // The jump button must never show over content with nowhere to scroll to
  // (an empty or short session) — independent of how `stickToBottom` got to
  // `false`.
  const [canScroll, setCanScroll] = useState(false);
  useLayoutEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    setCanScroll(el.scrollHeight > el.clientHeight);
  }, [messages, turn]);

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

      {!stickToBottom && canScroll && (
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
