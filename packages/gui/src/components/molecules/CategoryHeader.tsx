import React, { useState } from 'react';
import { Box, IconButton, ListItem, ListItemButton, Menu, MenuItem, Typography } from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import type { Category } from '../../types';
import { LEADING_ICON_SIZE } from '../../utils/uiConstants';

export interface CategoryHeaderProps {
  category: Category;
  /** Persisted collapse state (schema v12) — chevron direction; the Sidebar hides the rows. */
  collapsed: boolean;
  /** Toggles the persisted collapse state (header click). */
  onToggleCollapse: (category: Category) => void;
  /** True while a SESSION drag hovers this header (drop = move to end of the category). */
  isSessionDropTarget: boolean;
  /** True while this header is the active drag source (row dims). */
  isDragSource?: boolean;
  /** Insertion indicator edge on this header while another header is dragged over it. */
  dragIndicator?: 'top' | 'bottom' | null;
  /** Presentational drag pass-throughs — all DnD logic stays in the parent. */
  onDragStartCategory?: (id: string, e: React.DragEvent) => void;
  onDragOverCategory?: (id: string, e: React.DragEvent) => void;
  onDropCategory?: (id: string, e: React.DragEvent) => void;
  onDragEndCategory?: () => void;
  onEdit: (category: Category) => void;
  onDelete: (category: Category) => void;
  /** Bulk-apply the category's active filter to currently-unassigned sessions. */
  onApplyFilterToExisting: (category: Category) => void;
  /** Whether SOME embeddings backend is usable right now — "Execute filter" needs it just as much as Auto-classify does, so it's hidden (not shown disabled) when this is false. */
  embeddingsReady: boolean;
}

/**
 * One category header row (chevron + bold name) + the per-header Menu
 * (Edit/Delete). Owns its menu state, mirroring `SessionRow`.
 *
 * The header IS a row button: a click toggles the persisted collapse state
 * (`onToggleCollapse`) — the chevron shows it (right = collapsed, down =
 * expanded). It shares the 16px `ListItemButton` gutter with top-level
 * `SessionRow`s (in-category rows indent to 32px). While a session drag
 * hovers it, `isSessionDropTarget` outlines the header — a drop there moves
 * the session to the END of the category. The DnD pass-throughs make it a
 * drag target and (when passed) a category-drag source — the row is only
 * draggable when the drag handlers are passed (search disables them in the
 * Sidebar).
 */
const CategoryHeader: React.FC<CategoryHeaderProps> = ({
  category,
  collapsed,
  onToggleCollapse,
  isSessionDropTarget,
  isDragSource = false,
  dragIndicator = null,
  onDragStartCategory,
  onDragOverCategory,
  onDropCategory,
  onDragEndCategory,
  onEdit,
  onDelete,
  onApplyFilterToExisting,
  embeddingsReady,
}) => {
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
      <ListItem
        disablePadding
        sx={{
          opacity: isDragSource ? 0.4 : 1,
          ...(dragIndicator === 'top' && {
            borderTop: '2px solid',
            borderColor: 'primary.main',
          }),
          ...(dragIndicator === 'bottom' && {
            borderBottom: '2px solid',
            borderColor: 'primary.main',
          }),
          '&:hover .category-menu': { opacity: 1 },
        }}
      >
        <ListItemButton
          className="category-row"
          data-testid={`category-row-${category.id}`}
          onClick={() => onToggleCollapse(category)}
          aria-label={collapsed ? `Expand category ${category.name}` : `Collapse category ${category.name}`}
          draggable={onDragStartCategory ? true : undefined}
          onDragStart={
            onDragStartCategory
              ? (e) => {
                  e.dataTransfer.setData('text/plain', category.id);
                  e.dataTransfer.effectAllowed = 'move';
                  onDragStartCategory(category.id, e);
                }
              : undefined
          }
          onDragOver={onDragOverCategory ? (e) => onDragOverCategory(category.id, e) : undefined}
          onDrop={onDropCategory ? (e) => onDropCategory(category.id, e) : undefined}
          onDragEnd={onDragEndCategory ? () => onDragEndCategory() : undefined}
          sx={{
            gap: 0.75,
            py: 0.5,
            pr: 0.5,
            ...(isSessionDropTarget && {
              borderTop: '2px solid',
              borderBottom: '2px solid',
              borderColor: 'primary.main',
            }),
          }}
        >
          <Box
            sx={{
              width: LEADING_ICON_SIZE,
              height: LEADING_ICON_SIZE,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {/* Material's chevron glyphs carry a lot of blank space on their
                left inside the SVG viewBox (unlike ChatIcon's artwork, which
                fills its box edge-to-edge) — nudge each one left so its
                visible ink, not just its bounding box, lines up with the
                session icon above/below it. */}
            {collapsed
              ? <ChevronRightIcon sx={{ color: 'text.secondary', fontSize: LEADING_ICON_SIZE, ml: '-5px' }} />
              : <ExpandMoreIcon sx={{ color: 'text.secondary', fontSize: LEADING_ICON_SIZE, ml: '-3px' }} />}
          </Box>
          <Typography variant="body2" noWrap sx={{ fontWeight: 'bold', flex: 1, minWidth: 0 }}>
            {category.name}
          </Typography>
          <IconButton
            edge="end"
            size="small"
            onClick={openMenu}
            aria-label={`Menu for category ${category.name}`}
            className="category-menu"
            data-testid={`category-menu-${category.id}`}
            sx={{ opacity: 0, color: 'text.secondary' }}
          >
            <MoreVertIcon fontSize="small" />
          </IconButton>
        </ListItemButton>
      </ListItem>
      <Menu anchorEl={menuAnchorEl} open={menuOpen} onClose={closeMenu}>
        <MenuItem
          onClick={() => {
            closeMenu();
            onEdit(category);
          }}
        >
          Edit
        </MenuItem>
        {category.autoClassifyActive && embeddingsReady && (
          <MenuItem
            onClick={() => {
              closeMenu();
              onApplyFilterToExisting(category);
            }}
            data-testid={`category-apply-filter-${category.id}`}
          >
            Execute filter
          </MenuItem>
        )}
        <MenuItem
          onClick={() => {
            closeMenu();
            onDelete(category);
          }}
        >
          Delete
        </MenuItem>
      </Menu>
    </React.Fragment>
  );
};

export default CategoryHeader;
