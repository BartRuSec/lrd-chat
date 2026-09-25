import React from 'react';
import { Box, Chip, Typography } from '@mui/material';
import CheckIcon from '@mui/icons-material/Check';
import ErrorIcon from '@mui/icons-material/Error';
import BlockIcon from '@mui/icons-material/Block';
import PendingActionsIcon from '@mui/icons-material/PendingActions';
import type { ToolCallDisplay } from '../../utils/turnReducer';

/** Result previews longer than this are truncated until "show more" is clicked. */
const RESULT_VISIBLE_CHARS = 500;

interface ToolCallChipProps {
  toolCall: ToolCallDisplay;
  isExpanded: boolean;
  isFullyShown: boolean;
  onToggle: (callId: string) => void;
  onShowFull: (callId: string) => void;
}

/**
 * One tool-usage chip (calling/done/error) plus its expandable result/error
 * preview. Previews over 500 chars are truncated with a "show more" toggle.
 */
const ToolCallChip: React.FC<ToolCallChipProps> = ({
  toolCall,
  isExpanded,
  isFullyShown,
  onToggle,
  onShowFull,
}) => {
  const icon =
    toolCall.status === 'calling' ? <PendingActionsIcon />
    : toolCall.status === 'done' ? <CheckIcon />
    : toolCall.status === 'limited' ? <BlockIcon />
    : <ErrorIcon />;
  const color =
    toolCall.status === 'calling' ? ('primary' as const)
    : toolCall.status === 'done' ? ('success' as const)
    : toolCall.status === 'limited' ? ('warning' as const)
    : ('error' as const);
  const detailText = toolCall.status === 'error' || toolCall.status === 'limited' ? toolCall.error ?? '' : toolCall.result ?? '';
  const canExpand = detailText.length > 0;

  return (
    <Box>
      <Chip
        icon={icon}
        label={toolCall.toolName}
        color={color}
        variant="outlined"
        size="small"
        clickable={canExpand}
        onClick={() => {
          if (canExpand) onToggle(toolCall.callId);
        }}
        data-testid={`tool-call-${toolCall.callId}`}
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
              onClick={() => onShowFull(toolCall.callId)}
              data-testid={`tool-call-more-${toolCall.callId}`}
            >
              show more
            </Typography>
          )}
        </Box>
      )}
    </Box>
  );
};

export default ToolCallChip;
