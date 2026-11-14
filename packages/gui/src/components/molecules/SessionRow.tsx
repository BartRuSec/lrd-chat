import React, { useState } from 'react';
import { Box, Checkbox, IconButton, ListItem, ListItemButton, Menu, MenuItem, Tooltip, Typography } from '@mui/material';
import ChatIcon from '@mui/icons-material/Chat';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import PushPinIcon from '@mui/icons-material/PushPin';
import MarqueeTitle from '../atoms/MarqueeTitle';
import SessionBadges from '../atoms/SessionBadges';
import type { Session } from '../../types';
import { LEADING_ICON_SIZE } from '../../utils/uiConstants';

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
  /** Multi-select mode: a checkbox leads the row; clicking the row toggles the selection. */
  selectMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
  /** Excerpt of the first message matching the current search — rendered as a
   *  plain-text caption under the title when this row is a content match. */
  searchSnippet?: string | null;
  /** True while this row is the active drag source (row dims). */
  isDragSource?: boolean;
  /** Insertion indicator edge on this row while another row is dragged over it. */
  dragIndicator?: 'top' | 'bottom' | null;
  /** Presentational drag pass-throughs — all DnD logic stays in the parent. */
  onDragStartRow?: (id: string, e: React.DragEvent) => void;
  onDragOverRow?: (id: string, e: React.DragEvent) => void;
  onDropRow?: (id: string, e: React.DragEvent) => void;
  onDragEndRow?: () => void;
  /** Sessions inside a category sit indented under their header. */
  indented?: boolean;
  /** When provided, the menu offers "Move to category" (nested submenu). */
  moveToCategoryOptions?: Array<{ id: string | null; name: string }>;
  onMoveToCategory?: (sessionId: string, categoryId: string | null) => void;
  /** When provided, the menu offers Pin / Unpin (by `session.pinned`). */
  onTogglePin?: (sessionId: string, pinned: boolean) => void;
}

/**
 * One session `ListItemButton` + icon + MarqueeTitle + SessionBadges + the
 * per-row Menu (Rename/Delete). Owns its own hover + menu open/anchor state,
 * so the parent list only handles selection and the rename/delete dialogs.
 *
 * In `selectMode` the leading icon is replaced by a checkbox, a row click
 * toggles the selection instead of switching sessions, and the per-row menu
 * is hidden (no rename/single-delete inside select mode).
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
  selectMode = false,
  selected = false,
  onToggleSelect,
  searchSnippet = null,
  isDragSource = false,
  dragIndicator = null,
  onDragStartRow,
  onDragOverRow,
  onDropRow,
  onDragEndRow,
  indented = false,
  moveToCategoryOptions,
  onMoveToCategory,
  onTogglePin,
}) => {
  const [hovered, setHovered] = useState(false);
  const [titleOverflowing, setTitleOverflowing] = useState(false);
  const [menuAnchorEl, setMenuAnchorEl] = useState<HTMLElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Nested "Move to category" submenu (standard MUI nested-menu pattern —
  // the anchor is the "Move to category" item, not a List-in-MenuItem).
  const [moveAnchorEl, setMoveAnchorEl] = useState<HTMLElement | null>(null);
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);

  const openMenu = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    setMenuAnchorEl(e.currentTarget);
    setMenuOpen(true);
  };
  const closeMenu = () => {
    setMenuAnchorEl(null);
    setMenuOpen(false);
  };
  const openMoveMenu = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    setMoveAnchorEl(e.currentTarget);
    setMoveMenuOpen(true);
  };
  // Closing the submenu also closes the parent menu: with two stacked
  // Popovers, an outside click only ever reaches the topmost one's
  // click-away listener (its backdrop covers the parent's), so without this
  // the parent would otherwise linger open behind a submenu the user just
  // dismissed.
  const closeMoveMenu = () => {
    setMoveAnchorEl(null);
    setMoveMenuOpen(false);
    closeMenu();
  };
  const pickCategory = (categoryId: string | null) => {
    closeMoveMenu();
    onMoveToCategory?.(session.id, categoryId);
  };

  return (
    <React.Fragment>
      <ListItem disablePadding>
        <ListItemButton
          selected={isActive}
          onClick={() => (selectMode ? onToggleSelect?.(session.id) : onSelect(session.id))}
          className="session-row"
          data-testid={`session-row-${session.id}`}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          draggable={onDragStartRow ? true : undefined}
          onDragStart={
            onDragStartRow
              ? (e) => {
                  e.dataTransfer.setData('text/plain', session.id);
                  e.dataTransfer.effectAllowed = 'move';
                  onDragStartRow(session.id, e);
                }
              : undefined
          }
          onDragOver={onDragOverRow ? (e) => onDragOverRow(session.id, e) : undefined}
          onDrop={onDropRow ? (e) => onDropRow(session.id, e) : undefined}
          onDragEnd={onDragEndRow ? () => onDragEndRow() : undefined}
          sx={{
            py: 0.5,
            pr: 0.5,
            // Tree indent: 32px left gutter (8 units @ 4px theme base;
            // 64px under the default 8px jsdom theme).
            ...(indented && { pl: 8 }),
            opacity: isDragSource ? 0.4 : 1,
            ...(dragIndicator === 'top' && {
              borderTop: '2px solid',
              borderColor: 'primary.main',
            }),
            ...(dragIndicator === 'bottom' && {
              borderBottom: '2px solid',
              borderColor: 'primary.main',
            }),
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
          <Box
            sx={{
              width: LEADING_ICON_SIZE,
              height: LEADING_ICON_SIZE,
              mr: 0.75,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {selectMode ? (
              <Checkbox
                size="small"
                checked={selected}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleSelect?.(session.id);
                }}
                inputProps={
                  {
                    'data-testid': `session-checkbox-${session.id}`,
                    'aria-label': `session-checkbox-${session.id}`,
                  } as React.InputHTMLAttributes<HTMLInputElement>
                }
                sx={{
                  padding: 0,
                  width: LEADING_ICON_SIZE,
                  height: LEADING_ICON_SIZE,
                  '& .MuiSvgIcon-root': { fontSize: LEADING_ICON_SIZE },
                }}
              />
            ) : (
              session.pinned ? (
                <PushPinIcon sx={{ color: 'text.secondary', fontSize: LEADING_ICON_SIZE }} />
              ) : (
                <ChatIcon sx={{ color: 'text.secondary', fontSize: LEADING_ICON_SIZE }} />
              )
            )}
          </Box>

          <Tooltip
            title={titleOverflowing ? session.name : undefined}
            placement="top-start"
            enterDelay={700}
            enterNextDelay={700}
          >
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
                onOverflowChange={setTitleOverflowing}
              />
              {searchSnippet && (
                <Typography variant="caption" noWrap sx={{ color: 'text.secondary' }}>
                  {searchSnippet}
                </Typography>
              )}
            </Box>
          </Tooltip>

          <SessionBadges
            isActiveGenerating={isGenerating}
            isBackgroundGenerating={isBackgroundGenerating}
            hasPendingResponse={hasPendingResponse}
          />

          {!selectMode && (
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
          )}
        </ListItemButton>
      </ListItem>
      {!selectMode && (
        <Menu
          anchorEl={menuAnchorEl}
          open={menuOpen}
          onClose={closeMenu}
          slotProps={{ paper: { elevation: 3 } }}
        >
          {onTogglePin && (
            <MenuItem
              onClick={() => {
                closeMenu();
                onTogglePin(session.id, !session.pinned);
              }}
            >
              {session.pinned ? 'Unpin' : 'Pin'}
            </MenuItem>
          )}
          <MenuItem
            onClick={() => {
              closeMenu();
              onRename(session.id, session.name);
            }}
          >
            Rename
          </MenuItem>
          {moveToCategoryOptions && (
            <MenuItem onClick={openMoveMenu}>Move to category</MenuItem>
          )}
          <MenuItem
            onClick={() => {
              closeMenu();
              onDelete(session.id);
            }}
          >
            Delete
          </MenuItem>
        </Menu>
      )}
      {moveToCategoryOptions && (
        <Menu
          anchorEl={moveAnchorEl}
          open={moveMenuOpen}
          onClose={closeMoveMenu}
          anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
          transformOrigin={{ vertical: 'top', horizontal: 'left' }}
          slotProps={{
            paper: {
              elevation: 8,
              sx: { border: '1px solid', borderColor: 'divider', ml: 0.5 },
            },
          }}
        >
          <MenuItem onClick={() => pickCategory(null)}>No category</MenuItem>
          {moveToCategoryOptions
            .filter((option) => option.id !== null)
            .map((option) => (
              <MenuItem key={option.id} onClick={() => pickCategory(option.id)}>
                {option.name}
              </MenuItem>
            ))}
        </Menu>
      )}
    </React.Fragment>
  );
};

export default SessionRow;
