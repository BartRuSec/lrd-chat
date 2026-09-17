import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import PendingAttachmentChips from './PendingAttachmentChips';

const file = (name: string): File => new File(['x'], name, { type: 'text/plain' });

describe('PendingAttachmentChips', () => {
  it('renders one chip per file', () => {
    render(<PendingAttachmentChips files={[file('a.txt'), file('b.pdf')]} onRemove={vi.fn()} />);
    expect(screen.getByText('a.txt')).toBeTruthy();
    expect(screen.getByText('b.pdf')).toBeTruthy();
  });

  it('Remove calls onRemove with the file index', () => {
    const onRemove = vi.fn();
    render(<PendingAttachmentChips files={[file('a.txt'), file('b.pdf')]} onRemove={onRemove} />);
    fireEvent.click(screen.getByLabelText('Remove b.pdf'));
    expect(onRemove).toHaveBeenCalledWith(1);
  });

  it('renders nothing for an empty list', () => {
    const { container } = render(<PendingAttachmentChips files={[]} onRemove={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });
});
