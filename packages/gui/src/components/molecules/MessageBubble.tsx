import React from 'react';
import { Box, Typography } from '@mui/material';
import AttachmentChip from '../atoms/AttachmentChip';
import ChatBubble from '../atoms/ChatBubble';
import MarkdownRenderer from './MarkdownRenderer';
import ToolCallList from './ToolCallList';
import type { Message } from '../../types';
import { useSettingsStore } from '../../stores/settingsStore';

interface MessageBubbleProps {
  message: Message;
}

const formatTime = (timestamp: number | undefined | null): string => {
  if (!timestamp || isNaN(timestamp)) return '';
  const date = new Date(timestamp);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleTimeString();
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
