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
