import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import BackgroundGenerationToast from './BackgroundGenerationToast';
import type { BackgroundGenerationToast as ToastType } from '../../types';

const readyToast: ToastType = {
  open: true,
  sessionId: 's2',
  sessionName: 'Other chat',
  isError: false,
  content: 'The answer',
  createdAt: 1,
};
const errorToast: ToastType = { ...readyToast, isError: true, content: 'boom' };

describe('BackgroundGenerationToast', () => {
  it('renders nothing when the toast is null', () => {
    const { container } = render(<BackgroundGenerationToast toast={null} onClick={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it('renders the ready bar and the ready toast box for a non-error toast', () => {
    render(<BackgroundGenerationToast toast={readyToast} onClick={vi.fn()} />);
    expect(screen.getByText('Background response ready — click to view')).toBeInTheDocument();
    expect(
      screen.getByText('Response for "Other chat" is ready. Click to view.'),
    ).toBeInTheDocument();
  });

  it('renders only the failure toast box (no ready bar) for an error toast', () => {
    render(<BackgroundGenerationToast toast={errorToast} onClick={vi.fn()} />);
    expect(screen.queryByText('Background response ready — click to view')).not.toBeInTheDocument();
    expect(
      screen.getByText('Background generation failed for "Other chat"'),
    ).toBeInTheDocument();
  });

  it('clicking either block calls onClick', () => {
    const onClick = vi.fn();
    render(<BackgroundGenerationToast toast={readyToast} onClick={onClick} />);
    fireEvent.click(screen.getByText('Background response ready — click to view'));
    fireEvent.click(screen.getByText('Response for "Other chat" is ready. Click to view.'));
    expect(onClick).toHaveBeenCalledTimes(2);
  });
});
