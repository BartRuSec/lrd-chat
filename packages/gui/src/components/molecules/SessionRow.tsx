import React, { useState } from 'react';
import { Box, IconButton, ListItem, ListItemButton, Menu, MenuItem } from '@mui/material';
import ChatIcon from '@mui/icons-material/Chat';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import MarqueeTitle from '../atoms/MarqueeTitle';
import SessionBadges from '../atoms/SessionBadges';
import type { Session } from '../../types';

interface SessionRowProps {
  session: Session;
  isActive: boolean;
  /** This row is the ACTIVE session currently generating. */
  isGenerating: boolean;
  isBackgroundGenerating: boolean;
  hasPendingResponse: boolean;
  onSelect: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

/**
 * One session `ListItemButton` + icon + MarqueeTitle + SessionBadges + the
 * per-row Menu (Rename/Delete). Owns its own hover + menu open/anchor state,
 * so the parent list only handles selection and the rename/delete dialogs.
 */
const SessionRow: React.FC<SessionRowProps> = ({
  session,
  isActive,
  isGenerating,
  isBackgroundGenerating,
  hasPendingResponse,
  onSelect,
  onRename,
  onDelete,
}) => {
  const [hovered, setHovered] = useState(false);
  const [menuAnchorEl, setMenuAnchorEl] = useState<HTMLElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const openMenu = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    setMenuAnchorEl(e.currentTarget);
    setMenuOpen(true);
  };
  const closeMenu = () => {
    setMenuAnchorEl(null);
    setMenuOpen(false);
  };

  return (
    <React.Fragment>
      <ListItem disablePadding>
        <ListItemButton
          selected={isActive}
          onClick={() => onSelect(session.id)}
          className="session-row"
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          sx={{
             py: 0.5,
             pr: 0.5,
            '&:hover .session-menu': { opacity: 1 },
            '& .session-title-container': {
              maskImage: 'linear-gradient(to right, black 96%, transparent)',
              WebkitMaskImage: 'linear-gradient(to right, black 96%, transparent)',
            },
            '&:hover .session-title-container': {
              maskImage: 'linear-gradient(to right, black 80%, transparent)',
              WebkitMaskImage: 'linear-gradient(to right, black 80%, transparent)',
            },
          }}
        >
           <ChatIcon sx={{ mr: 0.75, color: 'text.secondary', flexShrink: 0, fontSize: 17 }} />

            <Box
              className="session-title-container"
              sx={{
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
              }}
          >
            <MarqueeTitle
              name={session.name}
              isHovered={hovered}
            />
          </Box>

          <SessionBadges
            isActiveGenerating={isGenerating}
            isBackgroundGenerating={isBackgroundGenerating}
            hasPendingResponse={hasPendingResponse}
          />

          <Box sx={{ ml: 'auto', flexShrink: 0, display: 'flex', alignItems: 'center' }}>
            <IconButton
              edge="end"
              size="small"
              onClick={openMenu}
              aria-label={`Menu for ${session.name}`}
              className="session-menu"
              sx={{ opacity: 0, color: 'text.secondary' }}
            >
              <MoreVertIcon fontSize="small" data-testid="SessionMenuIcon" />
            </IconButton>
          </Box>
        </ListItemButton>
      </ListItem>
      <Menu
        anchorEl={menuAnchorEl}
        open={menuOpen}
        onClose={closeMenu}
      >
        <MenuItem
          onClick={() => {
            closeMenu();
            onRename(session.id, session.name);
          }}
        >
          Rename
        </MenuItem>
        <MenuItem
          onClick={() => {
            closeMenu();
            onDelete(session.id);
          }}
        >
          Delete
        </MenuItem>
      </Menu>
    </React.Fragment>
  );
};

export default SessionRow;
