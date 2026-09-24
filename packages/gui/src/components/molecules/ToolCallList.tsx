import React, { useState } from 'react';
import { Box, Typography } from '@mui/material';
import ToolCallChip from '../atoms/ToolCallChip';
import ToolGroupChip from '../atoms/ToolGroupChip';
import type { ToolCallDisplay } from '../../utils/turnReducer';
import { groupCallsByServer, summarizeStatus } from '../../utils/groupToolCalls';

interface ToolCallListProps {
  /** The turn's tool calls, in the order the model requested them. */
  toolCalls: ToolCallDisplay[];
}

/**
 * Tool-usage chips for one assistant turn, rendered inside its bubble
 * alongside the answer text — two levels, always:
 *
 * 1. One chip per MCP server, side by side in a row, labelled with its total
 *    call count. Green as long as at least one call to that server
 *    succeeded — the chip answers "did this MCP server work at all", not
 *    "did every call to it succeed" (a failure count is called out in red
 *    next to the total when some, but not all, calls failed).
 * 2. Clicking a server chip reveals its calls as a flat list, in the exact
 *    order they happened (atoms/ToolCallChip, one per call, labelled by tool
 *    name) — NOT re-grouped by tool name, which would hide the order calls
 *    actually ran in (search, fetch, search again must read in that order).
 */
const ToolCallList: React.FC<ToolCallListProps> = ({ toolCalls }) => {
  const [expandedCalls, setExpandedCalls] = useState<Set<string>>(new Set());
  const [fullyShown, setFullyShown] = useState<Set<string>>(new Set());
  const [expandedServers, setExpandedServers] = useState<Set<string>>(new Set());

  if (toolCalls.length === 0) return null;

  const toggleCall = (callId: string) => {
    setExpandedCalls((prev) => {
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

  const toggleServer = (serverName: string) => {
    setExpandedServers((prev) => {
      const next = new Set(prev);
      if (next.has(serverName)) {
        next.delete(serverName);
      } else {
        next.add(serverName);
      }
      return next;
    });
  };

  const groups = groupCallsByServer(toolCalls);
  const expandedGroups = groups.filter((group) => expandedServers.has(group.serverName));
  // A header repeating the server name only earns its place once more than
  // one server's expansion is stacked below the row at once — otherwise it's
  // redundant with the chip just clicked above.
  const showHeader = expandedGroups.length > 1;

  return (
    <Box data-testid="tool-call-list">
      <Box sx={{ py: 0.5, display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
        {groups.map((group) => (
          <ToolGroupChip
            key={group.serverName}
            label={group.serverName}
            counts={summarizeStatus(group.calls)}
            expanded={expandedServers.has(group.serverName)}
            onToggle={() => toggleServer(group.serverName)}
            testId={`server-tool-chip-${group.serverName}`}
          />
        ))}
      </Box>

      {expandedGroups.map((group) => (
        <Box key={group.serverName} sx={{ pl: 1.5, py: 0.5, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          {showHeader && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ fontWeight: 600 }}
              data-testid={`server-group-header-${group.serverName}`}
            >
              {group.serverName}
            </Typography>
          )}
          {group.calls.map((call) => (
            <ToolCallChip
              key={call.callId}
              toolCall={call}
              isExpanded={expandedCalls.has(call.callId)}
              isFullyShown={fullyShown.has(call.callId)}
              onToggle={toggleCall}
              onShowFull={showFull}
            />
          ))}
        </Box>
      ))}
    </Box>
  );
};

export default ToolCallList;
