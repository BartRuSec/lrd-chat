/* eslint-disable react-hooks/purity */
import React, { useEffect, useRef, useCallback, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import MessageBubble from './MessageBubble';
import ChatInput from './ChatInput';
import StreamingIndicator from './StreamingIndicator';
import ToolCallList from './ToolCallList';
import ArtifactList from './ArtifactList';
import { useChat } from '../hooks/useChat';
import { useChatStore } from '../stores/chatStore';
import { useSessionStore } from '../stores/sessionStore';

const ChatWindow: React.FC<{ onSendError?: (error: string) => void; onModelLoadError?: (error: string) => void }> = ({
  onSendError,
  onModelLoadError,
}) => {
  const { messages, isStreaming, stopGeneration, backgroundGenerationToast } = useChat();
  const streamingText = useChatStore((s) => s.streamingText);
  const isLoading = useChatStore((s) => s.isLoading);
  const isThinking = useChatStore((s) => s.isThinking);
  const toolCalls = useChatStore((s) => s.toolCalls);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  // Per-session generation map — indicator props derive from it (no stale-set dependency).
  const generatingSessions = useChatStore((s) => s.generatingSessions);
  const hasBackgroundGenerating = Array.from(generatingSessions.keys()).some((id) => id !== activeSessionId);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  // Whether the viewport should follow the newest content. Flips to false
  // when the user scrolls up to read history; a new session always starts
  // pinned to the bottom (render-phase reset — the documented pattern for
  // adjusting state when a prop changes).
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
        {toolCalls.length > 0 && <ToolCallList />}
        <ArtifactList />

        <div ref={messagesEndRef} />
      </Box>

      {/* Thinking / loading / generating indicator bar */}
      <StreamingIndicator
        thinking={isThinking}
        generating={isStreaming && !isThinking}
        backgroundGenerating={!isStreaming && hasBackgroundGenerating}
      />

      {/* Background response ready indicator — shows when there's a non-error background toast */}
      {backgroundGenerationToast && !backgroundGenerationToast.isError && (
        <Box
          sx={{
            px: 2,
            py: 0.75,
            backgroundColor: (theme) => alpha(theme.palette.success.main, 0.12),
            borderTop: 1,
            borderColor: 'success.main',
            cursor: 'pointer',
          }}
          onClick={() => {
            handleToastClick();
          }}
        >
          <Typography variant="body2" sx={{ color: 'success.contrastText' }}>
            Background response ready — click to view
          </Typography>
        </Box>
      )}

      <ChatInput
        onSendError={onSendError}
        isStreaming={isStreaming}
        onStop={handleStop}
      />

      {/* Background generation toast */}
      {backgroundGenerationToast && (
        <Box
          sx={{
            px: 2,
            py: 1,
            backgroundColor: backgroundGenerationToast.isError ? '#b71c1c22' : '#1565c022',
            borderTop: '1px solid #333',
            cursor: 'pointer',
          }}
          onClick={handleToastClick}
        >
          <Typography variant="body2" sx={{ color: backgroundGenerationToast.isError ? '#ef9a9a' : '#90caf9' }}>
            {backgroundGenerationToast.isError
              ? `Background generation failed for "${backgroundGenerationToast.sessionName}"`
              : `Response for "${backgroundGenerationToast.sessionName}" is ready. Click to view.`
            }
          </Typography>
        </Box>
      )}
    </Box>
  );
};

export default ChatWindow;
