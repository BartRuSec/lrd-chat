import React, { useCallback } from 'react';
import { Box, IconButton, Tooltip, Typography } from '@mui/material';
import CallSplitIcon from '@mui/icons-material/CallSplit';
import AltRouteIcon from '@mui/icons-material/AltRoute';
import AttachmentChip from '../atoms/AttachmentChip';
import ChatBubble from '../atoms/ChatBubble';
import MarkdownRenderer from './MarkdownRenderer';
import ToolCallList from './ToolCallList';
import type { Message } from '../../types';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useUiStore } from '../../stores/uiStore';

interface MessageBubbleProps {
  message: Message;
}

const formatTime = (timestamp: number | undefined | null): string => {
  if (!timestamp || isNaN(timestamp)) return '';
  const date = new Date(timestamp);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
};

// Memoized: the live turn re-renders on every chunk and so does the list;
// without memo, every message in history would re-parse its markdown per
// chunk (react-markdown is sync and unmemoized).
const MessageBubble = React.memo(function MessageBubble({ message }: MessageBubbleProps) {
  const isUser = message.role === 'user';
  const isSystem = message.role === 'system';
  const timeString = formatTime(message.createdAt);
  // Per-request model with a fallback to the last configured model, so the
  // label still shows something meaningful for legacy rows (model → NULL).
  const selectedModel = useSettingsStore((s) => s.selectedModel);
  const forkSession = useSessionStore((s) => s.forkSession);
  const showToast = useUiStore((s) => s.showToast);

  const handleFork = useCallback(async () => {
    try {
      await forkSession(message.sessionId, message.id, 'prefix');
    } catch {
      showToast({ severity: 'error', message: 'Failed to fork chat' });
    }
  }, [forkSession, showToast, message.sessionId, message.id]);

  const handleSplit = useCallback(async () => {
    try {
      await forkSession(message.sessionId, message.id, 'suffix');
    } catch {
      showToast({ severity: 'error', message: 'Failed to split chat' });
    }
  }, [forkSession, showToast, message.sessionId, message.id]);

  // System messages (the "⏹ Generation stopped" / "⚠ Generation failed"
  // markers) render as a centered, muted caption — no bubble, no role chip.
  // The actionable detail of a failure lives in its toast, not here.
  if (isSystem) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', width: '100%', my: 0.5 }}>
        <Typography variant="caption" sx={{ color: 'text.secondary', opacity: 0.85 }}>
          {message.content}
        </Typography>
      </Box>
    );
  }

  return (
    <ChatBubble
      variant={isUser ? 'user' : 'assistant'}
      label={isUser ? 'You' : message.model || selectedModel || 'Assistant'}
      time={timeString}
      action={
        isUser ? (
          <Tooltip title="Split to new chat — start a new chat with this message onward">
            <IconButton
              size="small"
              aria-label="Split to new chat"
              onClick={handleSplit}
              sx={{ color: 'inherit', p: 0.25, opacity: 0.7, '&:hover': { opacity: 1 } }}
            >
              <AltRouteIcon sx={{ fontSize: 14 }} />
            </IconButton>
          </Tooltip>
        ) : (
          <Tooltip title="Fork from here — start a new chat with everything up to this point">
            <IconButton
              size="small"
              aria-label="Fork from here"
              onClick={handleFork}
              sx={{ color: 'text.secondary', p: 0.25, opacity: 0.7, '&:hover': { opacity: 1 } }}
            >
              <CallSplitIcon sx={{ fontSize: 14 }} />
            </IconButton>
          </Tooltip>
        )
      }
    >
      {isUser ? (
        <Typography
          variant="body1"
          sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
        >
          {message.content}
        </Typography>
      ) : (
        <>
          {message.toolCalls && message.toolCalls.length > 0 && <ToolCallList toolCalls={message.toolCalls} />}
          <MarkdownRenderer content={message.content} />
        </>
      )}
      {message.attachments && message.attachments.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
          {message.attachments.map((attachment) => (
            <AttachmentChip key={attachment.id} attachment={attachment} />
          ))}
        </Box>
      )}
    </ChatBubble>
  );
});

export default MessageBubble;
