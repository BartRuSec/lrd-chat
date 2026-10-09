import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import AddMcpDialog from './AddMcpDialog';
import type { McpServerView } from '../../types';
import { setEventsChannel } from '../../test/eventsChannel';

const mockOnClose = vi.fn();

const editServer: McpServerView = {
  id: 'srv-edit',
  name: 'Seeded',
  type: 'stdio',
  command: 'node seeded.js',
  enabled: true,
  allowAttachments: true,
  hasApiKey: false,
  createdAt: 1,
  updatedAt: 1,
};

/**
 * AddMcpDialog is a thin keyed-remount wrapper around McpServerForm (see
 * AddMcpDialog.tsx). All form behavior (validation, env vars, api key,
 * attachments, submit shape) is tested directly against McpServerForm in
 * McpServerForm.test.tsx — this file covers only what the wrapper itself
 * adds: not rendering when closed, and resetting via key-remount on reopen.
 */
describe('AddMcpDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setEventsChannel({
      mcpList: vi.fn().mockResolvedValue([]),
      mcpStatus: vi.fn().mockResolvedValue([]),
      mcpAdd: vi.fn().mockResolvedValue(true),
      mcpUpdate: vi.fn().mockResolvedValue(true),
    });
  });

  it('renders nothing when closed', () => {
    render(<AddMcpDialog open={false} onClose={() => mockOnClose()} />);
    expect(screen.queryByText('Add MCP Server')).not.toBeInTheDocument();
  });

  it('closing edit mode (Cancel) and reopening resets to the server values (not empty)', async () => {
    const { rerender } = render(
      <AddMcpDialog open onClose={() => mockOnClose()} server={editServer} />,
    );
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Changed' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    expect(mockOnClose).toHaveBeenCalled();

    // The parent closes the dialog and reopens it — a fresh mount prefills
    // from the server record (not the empty add-mode defaults).
    rerender(<AddMcpDialog open={false} onClose={() => mockOnClose()} server={editServer} />);
    expect(screen.queryByText('Edit MCP Server')).not.toBeInTheDocument();
    await act(async () => {
      rerender(<AddMcpDialog open onClose={() => mockOnClose()} server={editServer} />);
    });
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Seeded');
  });
});
