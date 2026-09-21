import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SessionRow from './SessionRow';
import type { Session } from '../../types';

const makeSession = (over: Partial<Session> = {}): Session => ({
  id: 's1',
  name: 'My session',
  model: 'gpt-4o',
  systemPrompt: '',
  createdAt: 1700000000000,
  updatedAt: 1700000000001,
  ...over,
});

const renderRow = (over: Partial<Session> = {}, props: Record<string, unknown> = {}) => {
  const onSelect = vi.fn();
  const onRename = vi.fn();
  const onDelete = vi.fn();
  const utils = render(
    <SessionRow
      session={makeSession(over)}
      isActive={false}
      isGenerating={false}
      isBackgroundGenerating={false}
      hasPendingResponse={false}
      onSelect={onSelect}
      onRename={onRename}
      onDelete={onDelete}
      {...props}
    />,
  );
  return { utils, onSelect, onRename, onDelete };
};

describe('SessionRow', () => {
  it('calls onSelect when the row is clicked', () => {
    const { utils, onSelect } = renderRow();
    fireEvent.click(utils.container.querySelector('.session-row') as HTMLButtonElement);
    expect(onSelect).toHaveBeenCalledWith('s1');
  });

  it('marks the row selected when isActive', () => {
    const { utils } = renderRow({}, { isActive: true });
    expect(utils.container.querySelector('.session-row')).toHaveClass('Mui-selected');
  });

  it('does not select when the menu button is clicked (stopPropagation)', () => {
    const { onSelect } = renderRow();
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('opens the menu on the icon showing Rename and Delete', () => {
    renderRow();
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    expect(screen.getByText('Rename')).toBeTruthy();
    expect(screen.getByText('Delete')).toBeTruthy();
  });

  it('calls onRename from the menu', () => {
    const { onRename } = renderRow();
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Rename'));
    expect(onRename).toHaveBeenCalledWith('s1', 'My session');
  });

  it('calls onDelete from the menu', () => {
    const { onDelete } = renderRow();
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Delete'));
    expect(onDelete).toHaveBeenCalledWith('s1');
  });

  it('renders the searchSnippet as a caption line under the title', () => {
    renderRow({}, { searchSnippet: '…the matched phrase…' });
    expect(screen.getByText('…the matched phrase…')).toBeInTheDocument();
  });

  it('renders no snippet line when searchSnippet is null', () => {
    renderRow({}, { searchSnippet: null });
    expect(screen.queryByText('…the matched phrase…')).not.toBeInTheDocument();
  });

  it('the snippet line does not break the row menu (rename/delete still work)', () => {
    renderRow({}, { searchSnippet: '…the matched phrase…' });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    expect(screen.getByText('Rename')).toBeTruthy();
    expect(screen.getByText('Delete')).toBeTruthy();
  });
});

describe('SessionRow — drag & drop pass-through', () => {
  it('is draggable and fires onDragStartRow with the session id when DnD props are passed', () => {
    const onDragStartRow = vi.fn();
    const { utils } = renderRow({}, { onDragStartRow });
    const row = utils.container.querySelector('.session-row') as HTMLElement;
    expect(row).toHaveAttribute('draggable', 'true');
    expect(row).toHaveAttribute('data-testid', 'session-row-s1');
    fireEvent.dragStart(row, { dataTransfer: { setData: vi.fn() } });
    expect(onDragStartRow).toHaveBeenCalledWith('s1', expect.anything());
  });

  it('is not draggable without DnD props (backward compatible)', () => {
    const { utils } = renderRow();
    const row = utils.container.querySelector('.session-row') as HTMLElement;
    expect(row).not.toHaveAttribute('draggable');
  });

  it('dims the row when isDragSource and still fires onSelect on click', () => {
    const { utils, onSelect } = renderRow({}, { isDragSource: true });
    const row = utils.container.querySelector('.session-row') as HTMLElement;
    expect(window.getComputedStyle(row).opacity).toBe('0.4');
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith('s1');
  });

  it('renders the bottom insertion indicator (2px line) and still fires onSelect on click', () => {
    const { utils, onSelect } = renderRow({}, { dragIndicator: 'bottom' });
    const row = utils.container.querySelector('.session-row') as HTMLElement;
    expect(window.getComputedStyle(row).borderBottomWidth).toBe('2px');
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith('s1');
  });

  it('renders the top insertion indicator (2px line) and still fires onSelect on click', () => {
    const { utils, onSelect } = renderRow({}, { dragIndicator: 'top' });
    const row = utils.container.querySelector('.session-row') as HTMLElement;
    expect(window.getComputedStyle(row).borderTopWidth).toBe('2px');
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith('s1');
  });

  it('fires onDragOverRow / onDropRow / onDragEndRow when passed', () => {
    const onDragOverRow = vi.fn();
    const onDropRow = vi.fn();
    const onDragEndRow = vi.fn();
    const { utils } = renderRow(
      {},
      { onDragStartRow: vi.fn(), onDragOverRow, onDropRow, onDragEndRow },
    );
    const row = utils.container.querySelector('.session-row') as HTMLElement;
    fireEvent.dragOver(row, { dataTransfer: { setData: vi.fn() } });
    expect(onDragOverRow).toHaveBeenCalledWith('s1', expect.anything());
    fireEvent.drop(row, { dataTransfer: { setData: vi.fn() } });
    expect(onDropRow).toHaveBeenCalledWith('s1', expect.anything());
    fireEvent.dragEnd(row, { dataTransfer: { setData: vi.fn() } });
    expect(onDragEndRow).toHaveBeenCalled();
  });
});

