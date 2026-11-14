import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
  categoryId: over.categoryId ?? null,
  pinned: over.pinned ?? false,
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

describe('SessionRow — category integration', () => {
  const options = [
    { id: null, name: 'No category' },
    { id: 'c1', name: 'Work' },
    { id: 'c2', name: 'Home' },
  ];

  it('"Move to category" is absent from the menu without moveToCategoryOptions (backward compatible)', () => {
    renderRow();
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    expect(screen.getByText('Rename')).toBeInTheDocument();
    expect(screen.queryByText('Move to category')).not.toBeInTheDocument();
  });

  it('"Move to category" appears in the menu when moveToCategoryOptions is passed', () => {
    renderRow({}, { moveToCategoryOptions: options });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    expect(screen.getByText('Move to category')).toBeInTheDocument();
  });

  it('the move option is hidden in selectMode (the whole row menu is unmounted)', () => {
    renderRow({}, { selectMode: true, moveToCategoryOptions: options });
    expect(screen.queryByLabelText('Menu for My session')).not.toBeInTheDocument();
    expect(screen.queryByText('Move to category')).not.toBeInTheDocument();
  });

  it('the submenu lists "No category" first, then every option in order', () => {
    renderRow({}, { moveToCategoryOptions: options });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Move to category'));
    const menus = Array.from(document.querySelectorAll('[role="menu"]'));
    const submenu = menus[menus.length - 1] as HTMLElement;
    const labels = Array.from(submenu.querySelectorAll('li')).map((li) => li.textContent);
    expect(labels).toEqual(['No category', 'Work', 'Home']);
  });

  it('picking a category calls onMoveToCategory(sessionId, categoryId)', () => {
    const onMoveToCategory = vi.fn();
    renderRow({}, { moveToCategoryOptions: options, onMoveToCategory });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Move to category'));
    fireEvent.click(screen.getByText('Home'));
    expect(onMoveToCategory).toHaveBeenCalledWith('s1', 'c2');
  });

  it('"No category" passes null (the session returns to top level)', () => {
    const onMoveToCategory = vi.fn();
    renderRow({}, { moveToCategoryOptions: options, onMoveToCategory });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Move to category'));
    fireEvent.click(screen.getByText('No category'));
    expect(onMoveToCategory).toHaveBeenCalledWith('s1', null);
  });

  it('picking a category closes both menus', async () => {
    renderRow({}, { moveToCategoryOptions: options, onMoveToCategory: vi.fn() });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Move to category'));
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2);
    fireEvent.click(screen.getByText('Work'));
    await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0));
  });

  it('clicking outside the submenu closes both the submenu and the parent menu', async () => {
    renderRow({}, { moveToCategoryOptions: options });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Move to category'));
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(2);
    // The topmost (submenu) backdrop is the one an outside click actually
    // reaches — it stacks above the parent menu's own backdrop.
    const backdrops = document.querySelectorAll('.MuiBackdrop-root');
    fireEvent.click(backdrops[backdrops.length - 1]);
    await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0));
  });

  it('the submenu paper has a border to visually separate it from the parent menu', () => {
    renderRow({}, { moveToCategoryOptions: options });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Move to category'));
    const menus = Array.from(document.querySelectorAll('[role="menu"]'));
    const submenuPaper = menus[menus.length - 1].parentElement as HTMLElement;
    const classes = (submenuPaper.getAttribute('class') ?? '').split(' ');
    const sheet = Array.from(document.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .join('\n');
    const hasBorder = classes.some((c) => {
      const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\.${escaped}[^}]*border:1px solid`).test(sheet);
    });
    expect(hasBorder).toBe(true);
  });

  it('duplicate category names are both selectable (items keyed by id)', async () => {
    const onMoveToCategory = vi.fn();
    const dupOptions = [
      { id: null, name: 'No category' },
      { id: 'c1', name: 'Work' },
      { id: 'c2', name: 'Work' },
    ];
    renderRow({}, { moveToCategoryOptions: dupOptions, onMoveToCategory });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Move to category'));
    const workItems = screen.getAllByText('Work');
    expect(workItems).toHaveLength(2);
    fireEvent.click(workItems[0]);
    expect(onMoveToCategory).toHaveBeenCalledWith('s1', 'c1');
    await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0));
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Move to category'));
    fireEvent.click(screen.getAllByText('Work')[1]);
    expect(onMoveToCategory).toHaveBeenCalledWith('s1', 'c2');
  });

  it('indented shifts the row left padding to the 32px tree indent (64px @ the 8px jsdom theme unit)', () => {
    const { utils } = renderRow({}, { indented: true });
    const row = utils.container.querySelector('.session-row') as HTMLElement;
    expect(window.getComputedStyle(row).paddingLeft).toBe('64px');
  });

  it('without indented the row keeps the default left padding (not the 32px indent)', () => {
    const { utils } = renderRow();
    const row = utils.container.querySelector('.session-row') as HTMLElement;
    expect(window.getComputedStyle(row).paddingLeft).not.toBe('64px');
  });
});


describe('SessionRow — pin', () => {
  it('menu has no Pin item without onTogglePin', () => {
    renderRow();
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    expect(screen.queryByText('Pin')).not.toBeInTheDocument();
  });

  it('Pin calls onTogglePin(id, true) for an unpinned session', () => {
    const onTogglePin = vi.fn();
    renderRow({}, { onTogglePin });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Pin'));
    expect(onTogglePin).toHaveBeenCalledWith('s1', true);
  });

  it('shows Unpin for a pinned session and calls onTogglePin(id, false)', () => {
    const onTogglePin = vi.fn();
    renderRow({ pinned: true }, { onTogglePin });
    fireEvent.click(screen.getByLabelText('Menu for My session'));
    fireEvent.click(screen.getByText('Unpin'));
    expect(onTogglePin).toHaveBeenCalledWith('s1', false);
  });
});
