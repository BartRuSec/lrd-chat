import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import McpServerForm from './McpServerForm';
import type { McpServer } from '../../types';

// Both resolve to whether the write succeeded — the dialog closes only on true.
const mockAddServer = vi.fn().mockResolvedValue(true);
const mockUpdateServer = vi.fn().mockResolvedValue(true);

/**
 * Mutable mocked-store state. Whether the dialog closes now comes from what
 * addServer/updateServer resolve to, not from a store error field.
 */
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
  args: ['--port', '9000'],
  enabled: true,
  allowAttachments: true,
  createdAt: 1,
  updatedAt: 1,
};

const renderForm = (server: McpServer | null = null, onClose = vi.fn()) =>
  render(<McpServerForm server={server} onClose={onClose} />);

describe('McpServerForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState.servers = [];
  });

  it('add mode renders the add title with empty defaults (stdio transport)', () => {
    renderForm();
    expect(screen.getByText('Add MCP Server')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('');
    expect(screen.getByLabelText('Use for attachments')).toBeChecked();
  });

  it('edit mode renders the edit title with the command prefilled from command + args', () => {
    storeState.servers = [editServer];
    renderForm(editServer);
    expect(screen.getByText('Edit MCP Server')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Seeded');
    expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('node seeded.js --port 9000');
  });

  it('shows the env rows block for stdio and the API key field for http', () => {
    renderForm();
    expect(screen.getByText('Environment variables')).toBeInTheDocument();
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Transport/ }));
    fireEvent.click(screen.getByRole('option', { name: 'http(s)' }));

    expect(screen.queryByText('Environment variables')).not.toBeInTheDocument();
    expect(screen.getByLabelText('API key')).toBeInTheDocument();
  });

  it('validation errors render on invalid submit without calling the store', () => {
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(screen.getByText('Command is required')).toBeInTheDocument();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  it('a valid stdio submit calls addServer and closes', async () => {
    const onClose = vi.fn();
    renderForm(null, onClose);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
    expect(mockAddServer).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Echo', type: 'stdio', command: 'node x.js', enabled: true }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('a valid edit submit calls updateServer with the id and closes', async () => {
    storeState.servers = [editServer];
    const onClose = vi.fn();
    renderForm(editServer, onClose);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
    expect(mockUpdateServer).toHaveBeenCalledWith(
      'srv-edit',
      expect.objectContaining({ name: 'Seeded', command: 'node seeded.js --port 9000', enabled: true }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('keeps the dialog open when the write fails, so the form can be fixed', async () => {
    mockUpdateServer.mockResolvedValueOnce(false);
    storeState.servers = [editServer];
    const onClose = vi.fn();
    renderForm(editServer, onClose);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockUpdateServer).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('add mode prefills the tool-call limit field with the default 8', () => {
    renderForm();
    expect((screen.getByLabelText('Tool call limit') as HTMLInputElement).value).toBe('8');
  });

  it('edit mode prefills the tool-call limit from the server value (0 stays 0, not 8)', () => {
    const server = { ...editServer, maxToolCalls: 0 };
    storeState.servers = [server];
    renderForm(server);
    expect((screen.getByLabelText('Tool call limit') as HTMLInputElement).value).toBe('0');
  });

  it('edit mode with a custom limit (3) prefills 3 and submits maxToolCalls: 3', async () => {
    const server = { ...editServer, maxToolCalls: 3 };
    storeState.servers = [server];
    const onClose = vi.fn();
    renderForm(server, onClose);
    expect((screen.getByLabelText('Tool call limit') as HTMLInputElement).value).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
    expect(mockUpdateServer).toHaveBeenCalledWith('srv-edit', expect.objectContaining({ maxToolCalls: 3 }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('add mode: limit 0 submits maxToolCalls: 0 (unlimited round-trips, not the default)', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.change(screen.getByLabelText('Tool call limit'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
    expect(mockAddServer).toHaveBeenCalledWith(expect.objectContaining({ maxToolCalls: 0 }));
  });

  it('add mode: limit 10000 submits maxToolCalls: 10000 (no upper bound)', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.change(screen.getByLabelText('Tool call limit'), { target: { value: '10000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
    expect(mockAddServer).toHaveBeenCalledWith(expect.objectContaining({ maxToolCalls: 10000 }));
  });

  it('add mode: an empty limit field submits the default 8 (not an error)', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.change(screen.getByLabelText('Tool call limit'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
    expect(mockAddServer).toHaveBeenCalledWith(expect.objectContaining({ maxToolCalls: 8 }));
  });

  it('add mode: a negative limit shows the error and does not call the store', () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.change(screen.getByLabelText('Tool call limit'), { target: { value: '-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('Tool call limit must be 0 (unlimited) or a positive integer')).toBeInTheDocument();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  it('add mode: a non-integer limit (1.5) shows the error and does not call the store', () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.change(screen.getByLabelText('Tool call limit'), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('Tool call limit must be 0 (unlimited) or a positive integer')).toBeInTheDocument();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  it('cancel calls onClose without submitting', () => {
    const onClose = vi.fn();
    renderForm(null, onClose);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(mockAddServer).not.toHaveBeenCalled();
  });
});
