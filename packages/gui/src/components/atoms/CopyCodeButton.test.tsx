import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import CopyCodeButton from './CopyCodeButton';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (document as unknown as { execCommand?: unknown }).execCommand;
});

describe('CopyCodeButton', () => {
  it('renders a copy button with an accessible label', () => {
    render(<CopyCodeButton code="const x = 1;" />);
    expect(screen.getByRole('button', { name: 'Copy code to clipboard' })).toBeInTheDocument();
  });

  it('copies the code to the clipboard on click', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    render(<CopyCodeButton code="const x = 1;" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy code to clipboard' }));
    });
    expect(writeText).toHaveBeenCalledWith('const x = 1;');
  });

  it('shows a copied state and resets after 2 seconds', async () => {
    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    render(<CopyCodeButton code="abc" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy code to clipboard' }));
    });
    expect(screen.getByRole('button', { name: 'Copied to clipboard' })).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByRole('button', { name: 'Copy code to clipboard' })).toBeInTheDocument();
  });

  it('falls back to execCommand when the clipboard API rejects', async () => {
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    const calls: string[] = [];
    document.execCommand = (commandId: string) => {
      calls.push(commandId);
      return true;
    };
    render(<CopyCodeButton code="abc" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy code to clipboard' }));
    });
    expect(calls).toEqual(['copy']);
  });
});
