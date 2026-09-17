import React, { useState } from 'react';
import { Box } from '@mui/material';
import { useChatStore } from '../../stores/chatStore';
import ToolCallChip from '../atoms/ToolCallChip';

/**
 * Transient tool-usage chips shown inline during agentic generation.
 * Read from `chatStore.toolCalls` — cleared by the store on generation end,
 * so this component simply returns null when the list is empty.
 *
 * Chips: calling (primary) / done (success) / error (error). Clicking a
 * done/error chip with detail expands a result/error preview; previews over
 * 500 chars are truncated with a "show more" toggle (atoms/ToolCallChip).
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
      {toolCalls.map((tc) => (
        <ToolCallChip
          key={tc.callId}
          toolCall={tc}
          isExpanded={expanded.has(tc.callId)}
          isFullyShown={fullyShown.has(tc.callId)}
          onToggle={toggleExpanded}
          onShowFull={showFull}
        />
      ))}
    </Box>
  );
};

export default ToolCallList;
