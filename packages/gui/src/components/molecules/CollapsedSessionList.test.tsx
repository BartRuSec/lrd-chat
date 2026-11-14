import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CollapsedSessionList from './CollapsedSessionList';
import type { Session } from '../../types';

const makeSession = (over: Partial<Session> = {}): Session => ({
  id: 's1',
  name: 'My session',
  model: 'gpt-4o',
  systemPrompt: '',
  createdAt: 1700000000000,
  updatedAt: 1700000000001,
  ...over,
  categoryId: over.categoryId ?? null,
  pinned: over.pinned ?? false,
});

const renderList = (
  sessions: Partial<Session>[],
  opts: { activeSessionId?: string | null; isGenerating?: (id: string) => boolean } = {},
) => {
  const onSelect = vi.fn();
  const isGenerating = opts.isGenerating ?? vi.fn().mockReturnValue(false);
  const utils = render(
    <CollapsedSessionList
      sessions={sessions.map(makeSession)}
      activeSessionId={opts.activeSessionId ?? null}
      isGenerating={isGenerating}
      onSelect={onSelect}
    />,
  );
  const buttons = () => utils.container.querySelectorAll('button');
  return { utils, onSelect, isGenerating, buttons };
};

describe('CollapsedSessionList', () => {
  it('renders nothing when there are no sessions', () => {
    const { buttons } = renderList([]);
    expect(buttons().length).toBe(0);
  });

  it('renders one icon button per session', () => {
    const { buttons } = renderList([{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }]);
    expect(buttons().length).toBe(2);
  });

  it('calls onSelect(session.id) for the clicked button (in list order)', () => {
    const { buttons, onSelect } = renderList(
      [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }],
      { activeSessionId: 'a' },
    );
    fireEvent.click(buttons()[0]);
    expect(onSelect).toHaveBeenCalledWith('a');
    fireEvent.click(buttons()[1]);
    expect(onSelect).toHaveBeenLastCalledWith('b');
  });

  it('colors the active session icon primary and others inherit', () => {
    const { buttons } = renderList(
      [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }],
      { activeSessionId: 'a' },
    );
    expect(buttons()[0]).toHaveClass('MuiIconButton-colorPrimary');
    expect(buttons()[1]).not.toHaveClass('MuiIconButton-colorPrimary');
  });

  it('shows a generating dot only for generating sessions', () => {
    renderList(
      [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }],
      { activeSessionId: 'a', isGenerating: (id: string) => id === 'b' },
    );
    expect(screen.getAllByTestId('generating-dot').length).toBe(1);
  });
});
