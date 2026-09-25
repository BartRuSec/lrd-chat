import React from 'react';
import { Box, Chip } from '@mui/material';
import CheckIcon from '@mui/icons-material/Check';
import ErrorIcon from '@mui/icons-material/Error';
import BlockIcon from '@mui/icons-material/Block';
import PendingActionsIcon from '@mui/icons-material/PendingActions';
import type { StatusCounts } from '../../utils/groupToolCalls';

interface ToolGroupChipProps {
  label: string;
  counts: StatusCounts;
  expanded: boolean;
  onToggle: () => void;
  testId: string;
}

/**
 * An aggregate chip for a group of tool calls sharing a label — one per
 * server, and one per tool name within an expanded server. Always used, even
 * for a group of one, so the interaction is the same click-through depth
 * everywhere: server chip -> tool chip -> call chip.
 *
 * Color reflects "did this work at all", not "did everything succeed" — green
 * as long as at least one call in the group succeeded (`counts.status`,
 * `summarizeStatus`). When some (not all) calls failed, the failure count is
 * called out in red next to the total so it isn't hidden by the green; when
 * some (not all) were blocked by the turn's tool-call budget rather than
 * failing, that's called out separately in amber — it isn't a failure.
 */
const ToolGroupChip: React.FC<ToolGroupChipProps> = ({ label, counts, expanded, onToggle, testId }) => {
  const { status, errorCount, limitedCount, total } = counts;
  const icon =
    status === 'calling' ? <PendingActionsIcon />
    : status === 'done' ? <CheckIcon />
    : status === 'limited' ? <BlockIcon />
    : <ErrorIcon />;
  const color =
    status === 'calling' ? ('primary' as const)
    : status === 'done' ? ('success' as const)
    : status === 'limited' ? ('warning' as const)
    : ('error' as const);
  const hasMixedFailures = errorCount > 0 && errorCount < total;
  const hasMixedLimited = limitedCount > 0 && limitedCount < total;

  return (
    <Chip
      icon={icon}
      label={
        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
          <span>
            {label} · {total}
          </span>
          {hasMixedFailures && (
            <Box component="span" sx={{ color: 'error.main', fontWeight: 700 }}>
              ({errorCount} failed)
            </Box>
          )}
          {hasMixedLimited && (
            <Box component="span" sx={{ color: 'warning.main', fontWeight: 700 }}>
              ({limitedCount} skipped)
            </Box>
          )}
          <span>{expanded ? '▾' : '▸'}</span>
        </Box>
      }
      color={color}
      variant="outlined"
      size="small"
      clickable
      onClick={onToggle}
      data-testid={testId}
    />
  );
};

export default ToolGroupChip;
