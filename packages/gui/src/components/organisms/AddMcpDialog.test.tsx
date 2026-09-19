import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AddMcpDialog from './AddMcpDialog';
import type { McpServer } from '../../types';

// Both resolve to whether the write succeeded — the dialog closes only on true.
const mockAddServer = vi.fn().mockResolvedValue(true);
const mockUpdateServer = vi.fn().mockResolvedValue(true);
const mockOnClose = vi.fn();

const storeState: { servers: McpServer[] } = { servers: [] };

vi.mock('../../stores/mcpStore', () => ({
  useMcpStore: (selector?: (s: unknown) => unknown) => {
    const state = { addServer: mockAddServer, updateServer: mockUpdateServer, servers: storeState.servers };
    return selector ? selector(state) : state;
  },
}));

const editServer: McpServer = {
  id: 'srv-edit',
  name: 'Seeded',
  type: 'stdio',
  command: 'node seeded.js',
  enabled: true,
  allowAttachments: true,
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
    mockAddServer.mockResolvedValue(true);
    mockUpdateServer.mockResolvedValue(true);
    storeState.servers = [];
  });

  it('renders nothing when closed', () => {
    render(<AddMcpDialog open={false} onClose={() => mockOnClose()} />);
    expect(screen.queryByText('Add MCP Server')).not.toBeInTheDocument();
  });

  it('closing edit mode (Cancel) and reopening resets to the server values (not empty)', () => {
    storeState.servers = [editServer];
    const { rerender } = render(
      <AddMcpDialog open onClose={() => mockOnClose()} server={editServer} />,
    );
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockOnClose).toHaveBeenCalled();

    // The parent closes the dialog and reopens it — a fresh mount prefills
    // from the server record (not the empty add-mode defaults).
    rerender(<AddMcpDialog open={false} onClose={() => mockOnClose()} server={editServer} />);
    expect(screen.queryByText('Edit MCP Server')).not.toBeInTheDocument();
    rerender(<AddMcpDialog open onClose={() => mockOnClose()} server={editServer} />);
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Seeded');
  });
});
