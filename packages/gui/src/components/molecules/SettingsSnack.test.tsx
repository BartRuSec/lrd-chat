import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SettingsSnack from './SettingsSnack';
import type { SettingsSnackbarState } from './SettingsSnack';

const closed: SettingsSnackbarState = { open: false, message: '', severity: 'success' };

const renderSnack = (snackbar: SettingsSnackbarState = closed) => {
  const onReset = vi.fn();
  const onSnackbarClose = vi.fn();
  render(<SettingsSnack onReset={onReset} snackbar={snackbar} onSnackbarClose={onSnackbarClose} />);
  return { onReset, onSnackbarClose };
};

describe('SettingsSnack', () => {
  it('renders the Reset button and calls onReset on click', () => {
    const { onReset } = renderSnack();
    const reset = screen.getByRole('button', { name: 'Reset' });
    expect(reset).toBeInTheDocument();
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when the snackbar is closed', () => {
    renderSnack();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the success message when open and closing calls onSnackbarClose', () => {
    const { onSnackbarClose } = renderSnack({ open: true, message: 'Settings reset to defaults', severity: 'success' });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Settings reset to defaults');
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(onSnackbarClose).toHaveBeenCalledTimes(1);
  });

  it('shows the error message with error severity when open', () => {
    renderSnack({ open: true, message: 'Could not connect to the AI endpoint.', severity: 'error' });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not connect to the AI endpoint.');
  });
});
