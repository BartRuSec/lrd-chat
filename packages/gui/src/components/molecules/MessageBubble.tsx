import React, { useCallback, useState } from 'react';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, Tooltip, Typography } from '@mui/material';
import CallSplitIcon from '@mui/icons-material/CallSplit';
import SplitIcon from '@mui/icons-material/Splitscreen';
import UndoIcon from '@mui/icons-material/Undo';
import AttachmentChip from '../atoms/AttachmentChip';
import ChatBubble from '../atoms/ChatBubble';
import MarkdownRenderer from './MarkdownRenderer';
import ToolCallList from './ToolCallList';
import type { Message } from '../../types';
import { useBackendSettings } from '../../hooks/useBackendSettings';
import { useSessionStore } from '../../stores/sessionStore';
import { useChatStore } from '../../stores/chatStore';
import { useUiStore } from '../../stores/uiStore';
import { isTurnActive } from '../../utils/turnReducer';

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
  const selectedModel = useBackendSettings().settings?.selectedModel ?? '';
  const forkSession = useSessionStore((s) => s.forkSession);
  const showToast = useUiStore((s) => s.showToast);
  const revertToMessage = useChatStore((s) => s.revertToMessage);
  // Revert mutates this session's messages in place (unlike fork/split's
  // non-destructive copy) — blocked while a turn is in flight to avoid
  // racing the generation lifecycle's own writes to the same rows.
  const isSessionStreaming = useChatStore((s) => isTurnActive(s.turns.get(message.sessionId)));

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

  // Deleting a message onward is not undoable, so the icon only opens a
  // confirmation — same reasoning as `DeleteCategoryDialog`. Error toast on
  // a failed confirm lives inside `revertToMessage` itself (it also needs
  // to succeed-with-no-thrown-error on the no-op streaming guard).
  const [confirmRevertOpen, setConfirmRevertOpen] = useState(false);
  const handleRevertClick = useCallback(() => setConfirmRevertOpen(true), []);
  const handleCancelRevert = useCallback(() => setConfirmRevertOpen(false), []);
  const handleConfirmRevert = useCallback(() => {
    setConfirmRevertOpen(false);
    void revertToMessage(message);
  }, [revertToMessage, message]);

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
    <>
    <ChatBubble
      variant={isUser ? 'user' : 'assistant'}
      label={isUser ? 'You' : message.model || selectedModel || 'Assistant'}
      time={timeString}
      action={
        isUser ? (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
            <Tooltip
              title={
                isSessionStreaming
                  ? 'Revert — wait for the current response to finish'
                  : 'Revert to here — delete this message onward and restore it to the composer'
              }
            >
              <span>
                <IconButton
                  size="small"
                  aria-label="Revert to here"
                  onClick={handleRevertClick}
                  disabled={isSessionStreaming}
                  sx={{ color: 'inherit', p: 0.25, opacity: 0.7, '&:hover': { opacity: 1 } }}
                >
                  <UndoIcon sx={{ fontSize: 14 }} />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title="Split to new chat — start a new chat with this message onward">
              <IconButton
                size="small"
                aria-label="Split to new chat"
                onClick={handleSplit}
                sx={{ color: 'inherit', p: 0.25, opacity: 0.7, '&:hover': { opacity: 1 } }}
              >
                <SplitIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Tooltip>
          </Box>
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
    {isUser && (
      <Dialog open={confirmRevertOpen} onClose={handleCancelRevert} maxWidth="sm" fullWidth>
        <DialogTitle>Revert to here?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            This deletes this message and everything after it from this chat, then puts its
            text back in the composer to edit. Attachments on those messages are deleted too
            and are not restored. This cannot be undone.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleCancelRevert}>Cancel</Button>
          <Button onClick={handleConfirmRevert} variant="contained" color="error" data-testid="confirm-revert">
            Revert
          </Button>
        </DialogActions>
      </Dialog>
    )}
    </>
  );
});

export default MessageBubble;
