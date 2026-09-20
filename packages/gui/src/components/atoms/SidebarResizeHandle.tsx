import React, { useEffect, useRef, useState } from 'react';
import { Box } from '@mui/material';

export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 420;

interface SidebarResizeHandleProps {
  /** Current column width in px — the drag delta is applied to this. */
  currentWidth: number;
  /** Called with the clamped width on every drag move. */
  onWidthChange: (width: number) => void;
}

/**
 * 4 px `col-resize` drag strip pinned to the right edge of the session
 * column. The delta from mousedown is clamped to [MIN, MAX] and reported
 * through `onWidthChange`; a highlight is visible on hover and while
 * dragging. The parent must be `position: relative`.
 */
const SidebarResizeHandle: React.FC<SidebarResizeHandleProps> = ({ currentWidth, onWidthChange }) => {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef({ startX: 0, startWidth: currentWidth });

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: currentWidth };
    setDragging(true);
  };

  useEffect(() => {
    if (!dragging) return;
    const onMouseMove = (e: MouseEvent) => {
      const { startX, startWidth } = dragRef.current;
      const next = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, startWidth + (e.clientX - startX)));
      onWidthChange(next);
    };
    const onMouseUp = () => setDragging(false);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    document.body.style.userSelect = 'none';
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      document.body.style.userSelect = '';
    };
  }, [dragging, onWidthChange]);

  const highlight = { backgroundColor: 'primary.main', opacity: 0.35 };

  return (
    <Box
      role="separator"
      aria-label="Resize session list"
      data-testid="sidebar-resize-handle"
      onMouseDown={handleMouseDown}
      sx={{
        position: 'absolute',
        top: 0,
        right: -2,
        width: 4,
        height: '100%',
        zIndex: 1,
        cursor: 'col-resize',
        '&:hover': highlight,
        ...(dragging ? highlight : {}),
      }}
    />
  );
};

export default SidebarResizeHandle;
