import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CategoryHeader from './CategoryHeader';
import type { Category } from '../../types';

const makeCategory = (over: Partial<Category> = {}): Category => ({
  id: 'c1',
  name: 'Work',
  description: '',
  collapsed: false,
  autoClassifyActive: false,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

describe('CategoryHeader', () => {
  it('renders the category name in a bold Typography', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={onEdit}
        onDelete={onDelete}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    const name = screen.getByText('Work');
    // Typography defaults to <p>; jsdom does not resolve the emotion
    // stylesheet cascade, so the bold contract is asserted on the emitted
    // style rule (this component is the only bold text in the document).
    expect(name.tagName).toBe('P');
    const sheet = Array.from(document.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .join('\n');
    expect(sheet).toMatch(/font-weight:700/);
  });

  it('row click calls onToggleCollapse with the category', () => {
    const category = makeCategory();
    const onToggleCollapse = vi.fn();
    const view = render(
      <CategoryHeader
        category={category}
        collapsed={false}
        onToggleCollapse={onToggleCollapse}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    fireEvent.click(view.container.querySelector('.category-row') as HTMLElement);
    expect(onToggleCollapse).toHaveBeenCalledWith(category);
  });

  it('aria-label is "Collapse category X" expanded / "Expand category X" collapsed', () => {
    const view = render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    expect(view.getByRole('button', { name: 'Collapse category Work' })).toBeTruthy();

    const collapsed = render(
      <CategoryHeader
        category={makeCategory({ collapsed: true })}
        collapsed
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    expect(collapsed.getByRole('button', { name: 'Expand category Work' })).toBeTruthy();
  });

  it('collapsed renders ChevronRightIcon; expanded renders ExpandMoreIcon', () => {
    const expanded = render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    expect(expanded.getByTestId('ExpandMoreIcon')).toBeTruthy();
    expect(expanded.queryByTestId('ChevronRightIcon')).toBeNull();
    // Queries are bound to document.body — unmount the expanded tree before
    // asserting the collapsed one, or its ExpandMoreIcon leaks into the query.
    expanded.unmount();

    const collapsed = render(
      <CategoryHeader
        category={makeCategory({ collapsed: true })}
        collapsed
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    expect(collapsed.getByTestId('ChevronRightIcon')).toBeTruthy();
    expect(collapsed.queryByTestId('ExpandMoreIcon')).toBeNull();
  });

  it('isSessionDropTarget outlines the header (no crash)', () => {
    const view = render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    // jsdom does not resolve the emotion cascade — assert on the emitted
    // rules for the button's own classes (both edges get the drop outline).
    const button = view.container.querySelector('.category-row') as HTMLElement;
    const classes = (button.getAttribute('class') ?? '').split(' ');
    const sheet = Array.from(document.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .join('\n');
    const hasEdge = (prop: string) =>
      classes.some((c) => {
        const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`\\.${escaped}[^}]*${prop}:2px solid`).test(sheet);
      });
    expect(hasEdge('border-top')).toBe(true);
    expect(hasEdge('border-bottom')).toBe(true);
  });

  it('opens the ... menu showing Edit and Delete', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={onEdit}
        onDelete={onDelete}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    fireEvent.click(screen.getByLabelText('Menu for category Work'));
    expect(screen.getByText('Edit')).toBeTruthy();
    expect(screen.getByText('Delete')).toBeTruthy();
  });

  it('Edit fires onEdit with the category and closes the menu', async () => {
    const category = makeCategory();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(
      <CategoryHeader
        category={category}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={onEdit}
        onDelete={onDelete}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    fireEvent.click(screen.getByLabelText('Menu for category Work'));
    fireEvent.click(screen.getByText('Edit'));
    expect(onEdit).toHaveBeenCalledWith(category);
    expect(onDelete).not.toHaveBeenCalled();
    // the MUI Menu exit transition unmounts the items shortly after
    await waitFor(() => expect(screen.queryByText('Edit')).not.toBeInTheDocument());
  });

  it('Delete fires onDelete with the category and closes the menu', async () => {
    const category = makeCategory();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(
      <CategoryHeader
        category={category}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={onEdit}
        onDelete={onDelete}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    fireEvent.click(screen.getByLabelText('Menu for category Work'));
    fireEvent.click(screen.getByText('Delete'));
    expect(onDelete).toHaveBeenCalledWith(category);
    expect(onEdit).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('Delete')).not.toBeInTheDocument());
  });

  it('is draggable only when the DnD props are passed', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const withDnd = render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={onEdit}
        onDelete={onDelete}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
        onDragStartCategory={vi.fn()}
      />,
    );
    const row = withDnd.container.querySelector('.category-row') as HTMLElement;
    expect(row).toHaveAttribute('data-testid', 'category-row-c1');
    expect(row).toHaveAttribute('draggable', 'true');

    const plain = render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={onEdit}
        onDelete={onDelete}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    expect(plain.container.querySelector('.category-row')).not.toHaveAttribute('draggable');
  });

  it('fires the DnD callbacks with the category id', () => {
    const onDragStartCategory = vi.fn();
    const onDragOverCategory = vi.fn();
    const onDropCategory = vi.fn();
    const onDragEndCategory = vi.fn();
    const view = render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
        onDragStartCategory={onDragStartCategory}
        onDragOverCategory={onDragOverCategory}
        onDropCategory={onDropCategory}
        onDragEndCategory={onDragEndCategory}
      />,
    );
    const row = view.container.querySelector('.category-row') as HTMLElement;
    fireEvent.dragStart(row, { dataTransfer: { setData: vi.fn() } });
    expect(onDragStartCategory).toHaveBeenCalledWith('c1', expect.anything());
    fireEvent.dragOver(row, { dataTransfer: { setData: vi.fn() } });
    expect(onDragOverCategory).toHaveBeenCalledWith('c1', expect.anything());
    fireEvent.drop(row, { dataTransfer: { setData: vi.fn() } });
    expect(onDropCategory).toHaveBeenCalledWith('c1', expect.anything());
    fireEvent.dragEnd(row);
    expect(onDragEndCategory).toHaveBeenCalledTimes(1);
  });

  it('isDragSource dims the row', () => {
    const view = render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
        isDragSource
      />,
    );
    const item = view.container.querySelector('.category-row')?.closest('li') as HTMLElement;
    // jsdom does not resolve the emotion cascade — assert on the emitted rule
    const classes = (item.getAttribute('class') ?? '').split(' ');
    const sheet = Array.from(document.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .join('\n');
    const dimClass = classes.find((c) => {
      const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\.${escaped}[^}]*opacity:0?\.?4`).test(sheet);
    });
    expect(dimClass).toBeTruthy();
  });

  it('dragIndicator renders the border on the given edge only', () => {
    // jsdom does not resolve the emotion cascade — assert on the emitted
    // rules for the element's own classes.
    const borderRuleFor = (view: { container: HTMLElement }, prop: 'border-top' | 'border-bottom') => {
      const item = view.container.querySelector('.category-row')?.closest('li') as HTMLElement;
      const classes = (item.getAttribute('class') ?? '').split(' ');
      const sheet = Array.from(document.querySelectorAll('style'))
        .map((s) => s.textContent ?? '')
        .join('\n');
      return classes.some((c) => {
        const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // emotion emits the shorthand (border-top:2px solid), not the -width longhand
        return new RegExp(`\\.${escaped}[^}]*${prop}:2px solid`).test(sheet);
      });
    };

    const top = render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
        dragIndicator="top"
      />,
    );
    expect(borderRuleFor(top, 'border-top')).toBe(true);
    expect(borderRuleFor(top, 'border-bottom')).toBe(false);

    const bottom = render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
        dragIndicator="bottom"
      />,
    );
    expect(borderRuleFor(bottom, 'border-bottom')).toBe(true);
  });

  it('shows "Execute filter" only when the filter is active', () => {
    const inactive = render(
      <CategoryHeader
        category={makeCategory()}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    fireEvent.click(inactive.getByLabelText('Menu for category Work'));
    expect(inactive.queryByText('Execute filter')).toBeNull();
    inactive.unmount();

    const active = render(
      <CategoryHeader
        category={makeCategory({ autoClassifyActive: true })}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady
      />,
    );
    fireEvent.click(active.getByLabelText('Menu for category Work'));
    expect(active.getByText('Execute filter')).toBeTruthy();
  });

  it('hides "Execute filter" when no embeddings backend is usable, even with the filter active', () => {
    const notReady = render(
      <CategoryHeader
        category={makeCategory({ autoClassifyActive: true })}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={vi.fn()}
        embeddingsReady={false}
      />,
    );
    fireEvent.click(notReady.getByLabelText('Menu for category Work'));
    expect(notReady.queryByText('Execute filter')).toBeNull();
  });

  it('clicking "Execute filter" fires the callback with the category and closes the menu', async () => {
    const onApplyFilterToExisting = vi.fn();
    const category = makeCategory({ autoClassifyActive: true });
    render(
      <CategoryHeader
        category={category}
        collapsed={false}
        onToggleCollapse={vi.fn()}
        isSessionDropTarget={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onApplyFilterToExisting={onApplyFilterToExisting}
        embeddingsReady
      />,
    );
    fireEvent.click(screen.getByLabelText('Menu for category Work'));
    fireEvent.click(screen.getByText('Execute filter'));
    expect(onApplyFilterToExisting).toHaveBeenCalledWith(category);
    await waitFor(() => expect(screen.queryByText('Execute filter')).not.toBeInTheDocument());
  });
});
