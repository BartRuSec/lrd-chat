import React, { useState } from 'react';
import { Box, Chip, Typography } from '@mui/material';
import CheckIcon from '@mui/icons-material/Check';
import ErrorIcon from '@mui/icons-material/Error';
import PendingActionsIcon from '@mui/icons-material/PendingActions';
import { useChatStore } from '../stores/chatStore';

/** Result previews longer than this are truncated until "show more" is clicked. */
const RESULT_VISIBLE_CHARS = 500;

/**
 * Transient tool-usage chips shown inline during agentic generation.
 * Read from `chatStore.toolCalls` — cleared by the store on generation end,
 * so this component simply returns null when the list is empty.
 *
 * Chips: calling (primary) / done (success) / error (error). Clicking a
 * done/error chip with detail expands a result/error preview; previews over
 * 500 chars are truncated with a "show more" toggle.
 */
const ToolCallList: React.FC = () => {
  const toolCalls = useChatStore((s) => s.toolCalls);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [fullyShown, setFullyShown] = useState<Set<string>>(new Set());

  if (toolCalls.length === 0) return null;

  const toggleExpanded = (callId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(callId)) {
        next.delete(callId);
      } else {
        next.add(callId);
      }
      return next;
    });
  };

  const showFull = (callId: string) => {
    setFullyShown((prev) => new Set(prev).add(callId));
  };

  return (
    <Box sx={{ px: 2, py: 0.5, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
      {toolCalls.map((tc) => {
        const icon =
          tc.status === 'calling' ? <PendingActionsIcon /> : tc.status === 'done' ? <CheckIcon /> : <ErrorIcon />;
        const color = tc.status === 'calling' ? ('primary' as const) : tc.status === 'done' ? ('success' as const) : ('error' as const);
        const detailText = tc.status === 'error' ? tc.error ?? '' : tc.result ?? '';
        const canExpand = detailText.length > 0;
        const isExpanded = expanded.has(tc.callId);
        const isFullyShown = fullyShown.has(tc.callId);

        return (
          <Box key={tc.callId}>
            <Chip
              icon={icon}
              label={`${tc.serverName}/${tc.toolName}`}
              color={color}
              variant="outlined"
              size="small"
              clickable={canExpand}
              onClick={() => {
                if (canExpand) toggleExpanded(tc.callId);
              }}
              data-testid={`tool-call-${tc.callId}`}
            />
            {canExpand && isExpanded && (
              <Box sx={{ mt: 0.5, ml: 1 }}>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                >
                  {isFullyShown || detailText.length <= RESULT_VISIBLE_CHARS
                    ? detailText
                    : detailText.slice(0, RESULT_VISIBLE_CHARS)}
                </Typography>
                {detailText.length > RESULT_VISIBLE_CHARS && !isFullyShown && (
                  <Typography
                    variant="caption"
                    color="primary"
                    sx={{ cursor: 'pointer' }}
                    onClick={() => showFull(tc.callId)}
                    data-testid={`tool-call-more-${tc.callId}`}
                  >
                    show more
                  </Typography>
                )}
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
};

export default ToolCallList;
