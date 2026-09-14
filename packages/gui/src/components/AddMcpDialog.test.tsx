import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AddMcpDialog from './AddMcpDialog';
import type { McpServer, NewMcpServerInput } from '../types';

const mockAddServer = vi.fn().mockResolvedValue(undefined);
const mockUpdateServer = vi.fn().mockResolvedValue(undefined);
const mockOnClose = vi.fn();

/**
 * Mutable mocked-store state — tests assign `servers` (the live rows the
 * dialog re-reads on save) and `updateError` (keeps the dialog open on
 * update failure) BEFORE rendering.
 */
const storeState: { servers: McpServer[]; updateError: string | null } = {
  servers: [],
  updateError: null,
};

vi.mock('../stores/mcpStore', () => ({
  useMcpStore: Object.assign(
    (selector?: (s: unknown) => unknown) => {
      const state = {
        addServer: mockAddServer,
        updateServer: mockUpdateServer,
        servers: storeState.servers,
      };
      return selector ? selector(state) : state;
    },
    { getState: () => ({ updateError: storeState.updateError }) },
  ),
}));

const openDialog = (server?: McpServer | null) =>
  render(<AddMcpDialog open onClose={() => mockOnClose()} server={server} />);

const selectType = (label: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: /Transport/ }));
  fireEvent.click(screen.getByRole('option', { name: label }));
};

const editServer: McpServer = {
  id: 'srv-edit',
  name: 'Seeded',
  type: 'stdio',
  command: 'node seeded.js',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
};

const editServerWithArgs: McpServer = {
  ...editServer,
  id: 'srv-edit-args',
  command: 'node seeded.js',
  args: ['--port', '9000'],
};

const httpServer: McpServer = {
  id: 'srv-http',
  name: 'Web',
  type: 'http',
  url: 'http://web/mcp',
  headers: { Authorization: 'Bearer x' },
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
};

describe('AddMcpDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAddServer.mockResolvedValue(undefined);
    mockUpdateServer.mockResolvedValue(undefined);
    storeState.servers = [];
    storeState.updateError = null;
  });

  it('renders nothing when closed', () => {
    render(<AddMcpDialog open={false} onClose={() => mockOnClose()} />);
    expect(screen.queryByText('Add MCP Server')).not.toBeInTheDocument();
  });

  it('renders the form with the stdio transport by default', () => {
    openDialog();
    expect(screen.getByText('Add MCP Server')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Command')).toBeInTheDocument();
    expect(screen.queryByLabelText('URL')).not.toBeInTheDocument();
  });

  it('rejects an empty name with the field error and does not submit', () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  it('rejects stdio without a command', () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('Command is required')).toBeInTheDocument();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  it('submits a valid stdio server with trimmed fields and closes', async () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Echo  ' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: '  node x.js --flag ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
    expect(mockAddServer).toHaveBeenCalledWith({
      name: 'Echo',
      type: 'stdio',
      command: 'node x.js --flag',
      url: undefined,
      enabled: true,
    });
    await waitFor(() => expect(mockOnClose).toHaveBeenCalled());
  });

  it('switching to http swaps the Command field for a URL field', () => {
    openDialog();
    selectType('http(s)');
    expect(screen.queryByLabelText('Command')).not.toBeInTheDocument();
    expect(screen.getByLabelText('URL')).toBeInTheDocument();
  });

  it('rejects an invalid http url', () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
    selectType('http(s)');
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'not a url' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('URL is not a valid URL')).toBeInTheDocument();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  it('submits a valid http server with the url and no command', async () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
    selectType('http(s)');
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
    expect(mockAddServer).toHaveBeenCalledWith({
      name: 'Beta',
      type: 'http',
      command: undefined,
      url: 'http://beta:9000/mcp',
      enabled: true,
    } satisfies NewMcpServerInput);
  });

  it('cancel closes the dialog without submitting', () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockOnClose).toHaveBeenCalled();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  describe('edit mode', () => {
    it('shows the edit title, the Save button and the prefilled fields', () => {
      storeState.servers = [editServer];
      openDialog(editServer);
      expect(screen.getByText('Edit MCP Server')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Seeded');
      expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('node seeded.js');
    });

    it('prefills the command field with command + args joined', () => {
      storeState.servers = [editServerWithArgs];
      openDialog(editServerWithArgs);
      expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe(
        'node seeded.js --port 9000',
      );
    });

    it('submits via updateServer with the server id, preserving enabled (true stays true)', async () => {
      storeState.servers = [editServer];
      openDialog(editServer);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      expect(mockUpdateServer).toHaveBeenCalledWith('srv-edit', {
        name: 'Renamed',
        type: 'stdio',
        command: 'node seeded.js',
        url: undefined,
        enabled: true,
      });
      expect(mockAddServer).not.toHaveBeenCalled();
      await waitFor(() => expect(mockOnClose).toHaveBeenCalled());
    });

    it('preserves enabled: false on the live row (false stays false)', async () => {
      const disabled: McpServer = { ...editServer, enabled: false };
      storeState.servers = [disabled];
      openDialog(disabled);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      expect(mockUpdateServer).toHaveBeenCalledWith('srv-edit', {
        name: 'Seeded',
        type: 'stdio',
        command: 'node seeded.js',
        url: undefined,
        enabled: false,
      });
    });

    it('preserves http headers on save (live re-read)', async () => {
      storeState.servers = [httpServer];
      openDialog(httpServer);
      expect((screen.getByLabelText('URL') as HTMLInputElement).value).toBe('http://web/mcp');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      expect(mockUpdateServer).toHaveBeenCalledWith('srv-http', {
        name: 'Web',
        type: 'http',
        command: undefined,
        url: 'http://web/mcp',
        enabled: true,
        headers: { Authorization: 'Bearer x' },
      });
    });

    it('switching an http server to stdio drops the preserved headers', async () => {
      storeState.servers = [httpServer];
      openDialog(httpServer);
      selectType('stdio (command)');
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node web.js' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      const [, input] = mockUpdateServer.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.type).toBe('stdio');
      expect(input.headers).toBeUndefined();
    });

    it('validation error in edit mode: clearing the name shows the error and does not call the store', () => {
      storeState.servers = [editServer];
      openDialog(editServer);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: '   ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(screen.getByText('Name is required')).toBeInTheDocument();
      expect(mockUpdateServer).not.toHaveBeenCalled();
      expect(mockAddServer).not.toHaveBeenCalled();
    });

    it('an update failure keeps the dialog open (snackbar shows via updateError)', async () => {
      storeState.servers = [editServer];
      storeState.updateError = 'boom-update';
      openDialog(editServer);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      // The dialog stays open — title still visible, onClose NOT called.
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.getByText('Edit MCP Server')).toBeInTheDocument();
      expect(mockOnClose).not.toHaveBeenCalled();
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
});
