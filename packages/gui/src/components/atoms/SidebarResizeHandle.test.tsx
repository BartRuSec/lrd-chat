import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SidebarResizeHandle, { MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH } from './SidebarResizeHandle';

const renderHandle = (onWidthChange = vi.fn(), currentWidth = 248) => {
  render(<SidebarResizeHandle currentWidth={currentWidth} onWidthChange={onWidthChange} />);
  return { onWidthChange, handle: screen.getByTestId('sidebar-resize-handle') };
};

describe('SidebarResizeHandle', () => {
  it('renders an accessible col-resize separator', () => {
    render(<SidebarResizeHandle currentWidth={248} onWidthChange={vi.fn()} />);
    expect(screen.getByRole('separator', { name: 'Resize session list' })).toBeInTheDocument();
  });

  it('reports start width + drag delta through onWidthChange', () => {
    const { onWidthChange, handle } = renderHandle();
    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 130 });
    expect(onWidthChange).toHaveBeenCalledWith(278);
    fireEvent.mouseUp(window);
    expect(onWidthChange).toHaveBeenCalledTimes(1);
  });

  it('clamps the width to MIN/MAX', () => {
    const { onWidthChange, handle } = renderHandle();
    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: -5000 });
    expect(onWidthChange).toHaveBeenCalledWith(MIN_SIDEBAR_WIDTH);
    fireEvent.mouseMove(window, { clientX: 5000 });
    expect(onWidthChange).toHaveBeenCalledWith(MAX_SIDEBAR_WIDTH);
    fireEvent.mouseUp(window);
  });

  it('ignores mouse moves outside a drag', () => {
    const { onWidthChange } = renderHandle();
    fireEvent.mouseMove(window, { clientX: 130 });
    expect(onWidthChange).not.toHaveBeenCalled();
  });

  it('disables text selection only while dragging', () => {
    const { handle } = renderHandle();
    fireEvent.mouseDown(handle, { clientX: 100 });
    expect(document.body.style.userSelect).toBe('none');
    fireEvent.mouseUp(window);
    expect(document.body.style.userSelect).toBe('');
  });
});
