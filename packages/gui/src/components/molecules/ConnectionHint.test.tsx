import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ConnectionHint from './ConnectionHint';

describe('ConnectionHint', () => {
  it('shows the hint text and both actions', () => {
    render(<ConnectionHint onOpenSettings={vi.fn()} onRetry={vi.fn()} />);
    expect(screen.getByText('Not connected to the AI backend')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open Settings' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('calls onOpenSettings and onRetry', () => {
    const onOpenSettings = vi.fn();
    const onRetry = vi.fn();
    render(<ConnectionHint onOpenSettings={onOpenSettings} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
