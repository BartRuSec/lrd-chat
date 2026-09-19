import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AddMcpDialog from './AddMcpDialog';
import type { McpServer, NewMcpServerInput } from '../../types';

// Both resolve to whether the write succeeded — the dialog closes only on true.
const mockAddServer = vi.fn().mockResolvedValue(true);
const mockUpdateServer = vi.fn().mockResolvedValue(true);
const mockOnClose = vi.fn();

/**
 * Mutable mocked-store state — tests assign `servers` (the live rows the
 * dialog re-reads on save) BEFORE rendering. Whether the dialog closes now
 * comes from what addServer/updateServer resolve to, not from a store field.
 */
const storeState: { servers: McpServer[] } = { servers: [] };

vi.mock('../../stores/mcpStore', () => ({
  useMcpStore: (selector?: (s: unknown) => unknown) => {
    const state = { addServer: mockAddServer, updateServer: mockUpdateServer, servers: storeState.servers };
    return selector ? selector(state) : state;
  },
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
  allowAttachments: true,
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
  allowAttachments: true,
  createdAt: 1,
  updatedAt: 1,
};

const addEnvRow = (key: string, value: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
  fireEvent.change(screen.getByLabelText('Env 1 key'), { target: { value: key } });
  fireEvent.change(screen.getByLabelText('Env 1 value'), { target: { value: value } });
};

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
      allowAttachments: true,
      maxToolCalls: 8,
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
      allowAttachments: true,
      maxToolCalls: 8,
    } satisfies NewMcpServerInput);
  });

  it('attachment access can be withdrawn while the server stays enabled', async () => {
    render(<AddMcpDialog open onClose={mockOnClose} />);
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'Search' } });
    fireEvent.change(screen.getByLabelText(/command/i), { target: { value: 'node s.js' } });
    // A server whose tools take a URL, not a document, should stay connected
    // and available to the model but out of the attachment pass.
    fireEvent.click(screen.getByLabelText('Use for attachments'));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockAddServer).toHaveBeenCalled());
    expect(mockAddServer.mock.calls[0][0]).toMatchObject({ enabled: true, allowAttachments: false });
  });

  it('defaults attachment access to on', () => {
    render(<AddMcpDialog open onClose={mockOnClose} />);
    expect(screen.getByLabelText('Use for attachments')).toBeChecked();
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

    it('prefills attachment access from the server being edited', () => {
      // Without this the switch would read ON for a server the user had
      // barred, and saving would silently re-grant access to their files.
      const barred = { ...editServer, allowAttachments: false };
      storeState.servers = [barred];
      openDialog(barred);
      expect(screen.getByLabelText('Use for attachments')).not.toBeChecked();
    });

    it('treats a server predating the setting as allowed', () => {
      storeState.servers = [editServer];
      openDialog(editServer);
      expect(screen.getByLabelText('Use for attachments')).toBeChecked();
    });

    it('saving a barred server keeps it barred', async () => {
      const barred = { ...editServer, allowAttachments: false };
      storeState.servers = [barred];
      openDialog(barred);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalled());
      expect(mockUpdateServer.mock.calls[0][1]).toMatchObject({ allowAttachments: false });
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
        allowAttachments: true,
        maxToolCalls: 8,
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
        allowAttachments: true,
        maxToolCalls: 8,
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
        allowAttachments: true,
        headers: { Authorization: 'Bearer x' },
        maxToolCalls: 8,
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

    it('an update failure keeps the dialog open (the store raises the toast)', async () => {
      storeState.servers = [editServer];
      mockUpdateServer.mockResolvedValueOnce(false);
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
  describe('env variables (stdio)', () => {
    it('shows the env section only for the stdio transport', () => {
      openDialog();
      expect(screen.getByText('Environment variables')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add variable' })).toBeInTheDocument();
      selectType('http(s)');
      expect(screen.queryByText('Environment variables')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add variable' })).not.toBeInTheDocument();
    });

    it('submits a stdio server with env rows included in the input', async () => {
      openDialog();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      addEnvRow('  API_KEY  ', '  secret ');

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      expect(mockAddServer).toHaveBeenCalledWith({
        name: 'Echo',
        type: 'stdio',
        command: 'node x.js',
        url: undefined,
        enabled: true,
        allowAttachments: true,
        env: { API_KEY: '  secret ' },
        maxToolCalls: 8,
      });
    });

    it('drops env rows with an empty key (they do not block submission)', async () => {
      openDialog();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
      fireEvent.change(screen.getByLabelText('Env 1 value'), { target: { value: 'orphan' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      const [input] = mockAddServer.mock.calls[0] as [NewMcpServerInput];
      expect(input.env).toBeUndefined();
    });

    it('duplicate env keys show the dialog error and do not submit', () => {
      openDialog();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      addEnvRow('K', '1');
      fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
      fireEvent.change(screen.getByLabelText('Env 2 key'), { target: { value: 'K' } });
      fireEvent.change(screen.getByLabelText('Env 2 value'), { target: { value: '2' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      expect(screen.getByTestId('mcp-env-error')).toHaveTextContent('Duplicate environment variable name');
      expect(mockAddServer).not.toHaveBeenCalled();
    });

    it('removing an env row deletes it before submit', async () => {
      openDialog();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      addEnvRow('K', '1');
      fireEvent.click(screen.getByRole('button', { name: 'Remove env 1' }));
      expect(screen.queryByLabelText('Env 1 key')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      const [input] = mockAddServer.mock.calls[0] as [NewMcpServerInput];
      expect(input.env).toBeUndefined();
    });

    it('drops env rows with an empty key (they do not block submission)', async () => {
      openDialog();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
      fireEvent.change(screen.getByLabelText('Env 1 value'), { target: { value: 'orphan' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      const [input] = mockAddServer.mock.calls[0] as [NewMcpServerInput];
      expect(input.env).toBeUndefined();
    });
  });

  describe('api key (http)', () => {
    it('shows the API key field only for the http transport', () => {
      openDialog();
      expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
      selectType('http(s)');
      expect(screen.getByLabelText('API key')).toBeInTheDocument();
    });

    it('submits a http server with the apiKey included in the input', async () => {
      openDialog();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: '  sk-123 ' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      expect(mockAddServer).toHaveBeenCalledWith({
        name: 'Beta',
        type: 'http',
        command: undefined,
        url: 'http://beta:9000/mcp',
        enabled: true,
        allowAttachments: true,
        apiKey: 'sk-123',
        maxToolCalls: 8,
      } satisfies NewMcpServerInput);
    });

    it('an empty (whitespace) apiKey is trimmed away from the input', async () => {
      openDialog();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: '   ' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      const [input] = mockAddServer.mock.calls[0] as [NewMcpServerInput];
      expect(input.apiKey).toBeUndefined();
    });
  });

  describe('edit mode credentials', () => {
    const stdioWithEnv: McpServer = {
      ...editServer,
      id: 'srv-env',
      env: { HOST: '127.0.0.1', PORT: '8000' },
    };

    const httpWithKey: McpServer = {
      ...httpServer,
      apiKey: 'sk-seed',
    };

    it('prefills env rows from the stdio server record', () => {
      storeState.servers = [stdioWithEnv];
      openDialog(stdioWithEnv);
      expect((screen.getByLabelText('Env 1 key') as HTMLInputElement).value).toBe('HOST');
      expect((screen.getByLabelText('Env 1 value') as HTMLInputElement).value).toBe('127.0.0.1');
      expect((screen.getByLabelText('Env 2 key') as HTMLInputElement).value).toBe('PORT');
      expect((screen.getByLabelText('Env 2 value') as HTMLInputElement).value).toBe('8000');
    });

    it('persists env on save in edit mode', async () => {
      storeState.servers = [stdioWithEnv];
      openDialog(stdioWithEnv);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      const [, input] = mockUpdateServer.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.env).toEqual({ HOST: '127.0.0.1', PORT: '8000' });
    });

    it('prefills and persists the apiKey for an http server', async () => {
      storeState.servers = [httpWithKey];
      openDialog(httpWithKey);
      expect((screen.getByLabelText('API key') as HTMLInputElement).value).toBe('sk-seed');

      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-new' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      const [, input] = mockUpdateServer.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.apiKey).toBe('sk-new');
      expect(input.headers).toEqual({ Authorization: 'Bearer x' }); // still preserved
    });

    it('clearing the env rows in edit mode submits env: undefined (column reset)', async () => {
      storeState.servers = [stdioWithEnv];
      openDialog(stdioWithEnv);
      fireEvent.click(screen.getByRole('button', { name: 'Remove env 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove env 1' }));

      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      const [, input] = mockUpdateServer.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.env).toBeUndefined();
    });
  });

});

});
