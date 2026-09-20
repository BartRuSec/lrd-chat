import React from 'react';
import { Box, IconButton, List, ListItem, Tooltip } from '@mui/material';
import ChatIcon from '@mui/icons-material/Chat';
import type { Session } from '../../types';

interface CollapsedSessionListProps {
  sessions: Session[];
  activeSessionId: string | null;
  /** Active OR background generating — drives the 6 px dot on the icon. */
  isGenerating: (id: string) => boolean;
  onSelect: (id: string) => void;
}

/**
 * The icon-strip list for the COLLAPSED sessions column: one `ChatIcon`
 * `IconButton` per session (tooltip = session name, `color` primary = the active
 * session, a 6 px primary dot top-right when the session is generating).
 * A list of a single MUI control type = molecule.
 */
const CollapsedSessionList: React.FC<CollapsedSessionListProps> = ({
  sessions,
  activeSessionId,
  isGenerating,
  onSelect,
}) => {
  if (sessions.length === 0) return null;

  return (
    <List sx={{ flexGrow: 1, overflow: 'auto', py: 0 }}>
      {sessions.map((session) => (
        <ListItem key={session.id} disablePadding>
          <Tooltip title={session.name} placement="right">
            <Box sx={{ position: 'relative' }}>
              <IconButton
                size="small"
                color={session.id === activeSessionId ? 'primary' : 'inherit'}
                onClick={() => onSelect(session.id)}
                aria-label={session.name}
              >
                <ChatIcon fontSize="small" sx={{ fontSize: 17 }} />
              </IconButton>
              {isGenerating(session.id) && (
                <Box
                  data-testid="generating-dot"
                  sx={{
                    position: 'absolute',
                    top: 2,
                    right: 2,
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    backgroundColor: 'primary.main',
                  }}
                />
              )}
            </Box>
          </Tooltip>
        </ListItem>
      ))}
    </List>
  );
};

export default CollapsedSessionList;
