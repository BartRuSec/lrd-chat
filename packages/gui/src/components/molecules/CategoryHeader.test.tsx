import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CategoryHeader from './CategoryHeader';
import type { Category } from '../../types';

const makeCategory = (over: Partial<Category> = {}): Category => ({
  id: 'c1',
  name: 'Work',
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

describe('CategoryHeader', () => {
  it('renders the category name in a bold Typography', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(<CategoryHeader category={makeCategory()} onEdit={onEdit} onDelete={onDelete} />);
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

  it('opens the ... menu showing Edit and Delete', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(<CategoryHeader category={makeCategory()} onEdit={onEdit} onDelete={onDelete} />);
    fireEvent.click(screen.getByLabelText('Menu for category Work'));
    expect(screen.getByText('Edit')).toBeTruthy();
    expect(screen.getByText('Delete')).toBeTruthy();
  });

  it('Edit fires onEdit with the category and closes the menu', async () => {
    const category = makeCategory();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(<CategoryHeader category={category} onEdit={onEdit} onDelete={onDelete} />);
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
    render(<CategoryHeader category={category} onEdit={onEdit} onDelete={onDelete} />);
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
        onEdit={onEdit}
        onDelete={onDelete}
        onDragStartCategory={vi.fn()}
      />,
    );
    const row = withDnd.container.querySelector('.category-row') as HTMLElement;
    expect(row).toHaveAttribute('data-testid', 'category-row-c1');
    expect(row).toHaveAttribute('draggable', 'true');

    const plain = render(<CategoryHeader category={makeCategory()} onEdit={onEdit} onDelete={onDelete} />);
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
        onEdit={vi.fn()}
        onDelete={vi.fn()}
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
      <CategoryHeader category={makeCategory()} onEdit={vi.fn()} onDelete={vi.fn()} isDragSource />,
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
      <CategoryHeader category={makeCategory()} onEdit={vi.fn()} onDelete={vi.fn()} dragIndicator="top" />,
    );
    expect(borderRuleFor(top, 'border-top')).toBe(true);
    expect(borderRuleFor(top, 'border-bottom')).toBe(false);

    const bottom = render(
      <CategoryHeader category={makeCategory()} onEdit={vi.fn()} onDelete={vi.fn()} dragIndicator="bottom" />,
    );
    expect(borderRuleFor(bottom, 'border-bottom')).toBe(true);
  });
});
