import React from 'react';
import { Paper, Box, Typography } from '@mui/material';
import AttachmentChip from '../atoms/AttachmentChip';
import MarkdownRenderer from './MarkdownRenderer';
import type { Message } from '../../types';
import { useSettingsStore } from '../../stores/settingsStore';

interface MessageBubbleProps {
  message: Message;
  isStreaming?: boolean;
}

const formatTime = (timestamp: number | undefined | null): string => {
  if (!timestamp || isNaN(timestamp)) return '';
  const date = new Date(timestamp);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleTimeString();
};

// Memoized: during streaming, `streamingText` changes on every chunk and
// ChatWindow re-renders; without memo, every message in history would
// re-parse its markdown per chunk (react-markdown is sync and unmemoized).
const MessageBubble = React.memo(function MessageBubble({ message, isStreaming = false }: MessageBubbleProps) {
  const isUser = message.role === 'user';
  const isSystem = message.role === 'system';
  const timeString = formatTime(message.createdAt);
  // Per-request model with a fallback to the last configured model, so the
  // label still shows something meaningful for legacy rows (model → NULL).
  const selectedModel = useSettingsStore((s) => s.selectedModel);

  // System messages (e.g. the "⏹ Generation stopped" marker) render as a
  // centered, muted caption — no bubble, no role chip.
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
    <Box
      sx={{
        display: 'flex',
        justifyContent: isUser ? 'flex-end' : 'flex-start',
        width: '100%',
      }}
    >
        <Paper
        elevation={1}
        sx={{
           ...(isUser
             ? { display: 'inline-block', width: 'auto', maxWidth: '75%' }
             : { display: 'block', width: '100%', maxWidth: '100%' }),
           px: isUser ? 2 : 2.5,
           py: isUser ? 1.5 : 2,
            backgroundColor: isUser ? 'primary.main' : 'background.default',
            color: isUser ? 'primary.contrastText' : 'text.primary',
            border: isUser ? 0 : 1,
            borderColor: 'divider',
           borderRadius: isUser ? '10px 10px 3px 10px' : '10px 10px 10px 3px',
        }}
      >
          <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
          <Typography variant="caption" sx={{ opacity: 0.7, fontWeight: 600, mr: 0.75 }}>
            {isUser ? 'You' : message.model || selectedModel || 'Assistant'}
          </Typography>
          {timeString && (
            <Typography variant="caption" sx={{ opacity: 0.6 }}>
              {timeString}
            </Typography>
          )}
        </Box>
        {isUser ? (
          <Typography
            variant="body1"
            sx={{
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontSize: '0.875rem',
              lineHeight: 1.5,
            }}
          >
            {message.content}
            {isStreaming && '▊'}
          </Typography>
        ) : (
          <MarkdownRenderer
            content={message.content + (isStreaming ? '▊' : '')}
            streaming={isStreaming}
          />
        )}
        {message.attachments && message.attachments.length > 0 && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
            {message.attachments.map((attachment) => (
              <AttachmentChip key={attachment.id} attachment={attachment} />
            ))}
          </Box>
        )}
      </Paper>
    </Box>
  );
});

export default MessageBubble;
