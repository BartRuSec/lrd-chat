import React from 'react';
import { Paper, Box, Typography } from '@mui/material';

interface ChatBubbleProps {
  variant: 'user' | 'assistant';
  /** Header label — "You", or the model that produced the answer. */
  label: string;
  /** Formatted time, omitted when there is nothing meaningful to show. */
  time?: string;
  /** Optional header action (e.g. fork/split trigger) — MessageBubble-only; AssistantTurn never passes this. */
  action?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * The bubble shell: geometry, colors and the label/time header.
 *
 * Shared by `MessageBubble` (persisted history) and `AssistantTurn` (the
 * live turn) so the answer does not visibly change shape the moment it is
 * written to the database.
 */
const ChatBubble: React.FC<ChatBubbleProps> = ({ variant, label, time, action, children }) => {
  const isUser = variant === 'user';

  return (
    <Box sx={{ display: 'flex', justifyContent: isUser ? 'flex-end' : 'flex-start', width: '100%' }}>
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
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.5 }}>
          <Typography variant="caption" sx={{ opacity: 0.7, fontWeight: 600, mr: 0.75 }}>
            {label}
          </Typography>
          {time && (
            <Typography variant="caption" sx={{ opacity: 0.6 }}>
              {time}
            </Typography>
          )}
          {action}
        </Box>
        {children}
      </Paper>
    </Box>
  );
};

export default ChatBubble;
