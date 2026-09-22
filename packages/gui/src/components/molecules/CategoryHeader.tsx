import React, { useState } from 'react';
import { Box, IconButton, ListItem, Menu, MenuItem, Typography } from '@mui/material';
import CategoryIcon from '@mui/icons-material/Category';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import type { Category } from '../../types';

export interface CategoryHeaderProps {
  category: Category;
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
}

/**
 * One category header row (bold name) + the per-header Menu (Edit/Delete).
 * Owns its hover + menu state, mirroring `SessionRow`. The draggable Box
 * holds the DnD pass-throughs — the row is only draggable when the drag
 * handlers are passed (search/select mode disables them in the Sidebar).
 */
const CategoryHeader: React.FC<CategoryHeaderProps> = ({
  category,
  isDragSource = false,
  dragIndicator = null,
  onDragStartCategory,
  onDragOverCategory,
  onDropCategory,
  onDragEndCategory,
  onEdit,
  onDelete,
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
        <Box
          className="category-row"
          data-testid={`category-row-${category.id}`}
          sx={{ display: 'flex', alignItems: 'center', gap: 0.75, px: 1.5, py: 0.5, pr: 0.5 }}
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
        >
          <CategoryIcon sx={{ color: 'text.secondary', flexShrink: 0, fontSize: 17 }} />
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
        </Box>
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
