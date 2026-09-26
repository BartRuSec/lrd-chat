import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import McpServerForm from './McpServerForm';
import type { McpServer, NewMcpServerInput } from '../../types';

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

const renderForm = (server: McpServer | null = null, onClose = vi.fn()) =>
  render(<McpServerForm server={server} onClose={onClose} />);

const selectType = (label: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: /Transport/ }));
  fireEvent.click(screen.getByRole('option', { name: label }));
};

const addEnvRow = (key: string, value: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
  fireEvent.change(screen.getByLabelText('Env 1 key'), { target: { value: key } });
  fireEvent.change(screen.getByLabelText('Env 1 value'), { target: { value: value } });
};

const addHeaderRow = (key: string, value: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
  fireEvent.change(screen.getByLabelText('Header 1 key'), { target: { value: key } });
  fireEvent.change(screen.getByLabelText('Header 1 value'), { target: { value: value } });
};

const toggleToJson = () => fireEvent.click(screen.getByRole('button', { name: 'Edit (JSON) mode' }));
const toggleToVisual = () => fireEvent.click(screen.getByRole('button', { name: 'Visual mode' }));
// The JSON view is a CodeMirror editor (contenteditable), not a <textarea>.
const jsonEditor = () => screen.getByRole('textbox', { name: 'Server config (JSON)' });
const jsonEditorValue = () => jsonEditor().textContent ?? '';
// Full-content replace: move to doc start (repeated ArrowUp — unlike Mod-Home/
// Mod-a, plain arrow keys aren't platform-dependent), then extend the
// selection well past the end of any realistic config (repeated Shift+ArrowDown
// + Shift+End) and paste over it. Paste avoids userEvent.type's `{`/`}`
// special-character escaping, which JSON is full of.
const SELECT_ALL_KEYS = `${'{ArrowUp}'.repeat(30)}{Home}{Shift>}${'{ArrowDown}'.repeat(30)}{End}{/Shift}`;
const setJsonValue = async (text: string) => {
  const editor = jsonEditor();
  await userEvent.click(editor);
  await userEvent.keyboard(SELECT_ALL_KEYS);
  await userEvent.paste(text);
};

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

  it('submits a valid stdio server with trimmed fields (leading/trailing whitespace stripped)', async () => {
    const onClose = vi.fn();
    renderForm(null, onClose);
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
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('switching to http swaps the Command field for a URL field', () => {
    renderForm();
    selectType('http(s)');
    expect(screen.queryByLabelText('Command')).not.toBeInTheDocument();
    expect(screen.getByLabelText('URL')).toBeInTheDocument();
  });

  it('rejects an invalid http url', () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
    selectType('http(s)');
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'not a url' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('URL is not a valid URL')).toBeInTheDocument();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  it('submits a valid http server with the url and no command', async () => {
    renderForm();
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
    renderForm();
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'Search' } });
    fireEvent.change(screen.getByLabelText(/command/i), { target: { value: 'node s.js' } });
    // A server whose tools take a URL, not a document, should stay connected
    // and available to the model but out of the attachment pass.
    fireEvent.click(screen.getByLabelText('Use for attachments'));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockAddServer).toHaveBeenCalled());
    expect(mockAddServer.mock.calls[0][0]).toMatchObject({ enabled: true, allowAttachments: false });
  });

  describe('edit mode (additional cases)', () => {
    it('prefills attachment access from the server being edited', () => {
      // Without this the switch would read ON for a server the user had
      // barred, and saving would silently re-grant access to their files.
      const barred = { ...editServer, allowAttachments: false };
      storeState.servers = [barred];
      renderForm(barred);
      expect(screen.getByLabelText('Use for attachments')).not.toBeChecked();
    });

    it('treats a server predating the setting as allowed', () => {
      storeState.servers = [editServer];
      renderForm(editServer);
      expect(screen.getByLabelText('Use for attachments')).toBeChecked();
    });

    it('saving a barred server keeps it barred', async () => {
      const barred = { ...editServer, allowAttachments: false };
      storeState.servers = [barred];
      renderForm(barred);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalled());
      expect(mockUpdateServer.mock.calls[0][1]).toMatchObject({ allowAttachments: false });
    });

    it('submits via updateServer with the server id, preserving enabled (true stays true)', async () => {
      storeState.servers = [editServer];
      const onClose = vi.fn();
      renderForm(editServer, onClose);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      expect(mockUpdateServer).toHaveBeenCalledWith('srv-edit', {
        name: 'Renamed',
        type: 'stdio',
        command: 'node seeded.js --port 9000',
        url: undefined,
        enabled: true,
        allowAttachments: true,
        maxToolCalls: 8,
      });
      expect(mockAddServer).not.toHaveBeenCalled();
      await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it('preserves enabled: false on the live row (false stays false)', async () => {
      const disabled: McpServer = { ...editServer, enabled: false };
      storeState.servers = [disabled];
      renderForm(disabled);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      expect(mockUpdateServer).toHaveBeenCalledWith('srv-edit', {
        name: 'Seeded',
        type: 'stdio',
        command: 'node seeded.js --port 9000',
        url: undefined,
        enabled: false,
        allowAttachments: true,
        maxToolCalls: 8,
      });
    });

    it('preserves http headers on save (live re-read)', async () => {
      storeState.servers = [httpServer];
      renderForm(httpServer);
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
      renderForm(httpServer);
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
      renderForm(editServer);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: '   ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(screen.getByText('Name is required')).toBeInTheDocument();
      expect(mockUpdateServer).not.toHaveBeenCalled();
      expect(mockAddServer).not.toHaveBeenCalled();
    });
  });

  describe('env variables (stdio)', () => {
    it('shows the env section only for the stdio transport', () => {
      renderForm();
      expect(screen.getByText('Environment variables')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add variable' })).toBeInTheDocument();
      selectType('http(s)');
      expect(screen.queryByText('Environment variables')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add variable' })).not.toBeInTheDocument();
    });

    it('submits a stdio server with env rows included in the input', async () => {
      renderForm();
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
      renderForm();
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
      renderForm();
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
      renderForm();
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
  });

  describe('api key (http)', () => {
    it('shows the API key field only for the http transport', () => {
      renderForm();
      expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
      selectType('http(s)');
      expect(screen.getByLabelText('API key')).toBeInTheDocument();
    });

    it('submits a http server with the apiKey included in the input', async () => {
      renderForm();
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
      renderForm();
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
      renderForm(stdioWithEnv);
      expect((screen.getByLabelText('Env 1 key') as HTMLInputElement).value).toBe('HOST');
      expect((screen.getByLabelText('Env 1 value') as HTMLInputElement).value).toBe('127.0.0.1');
      expect((screen.getByLabelText('Env 2 key') as HTMLInputElement).value).toBe('PORT');
      expect((screen.getByLabelText('Env 2 value') as HTMLInputElement).value).toBe('8000');
    });

    it('persists env on save in edit mode', async () => {
      storeState.servers = [stdioWithEnv];
      renderForm(stdioWithEnv);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      const [, input] = mockUpdateServer.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.env).toEqual({ HOST: '127.0.0.1', PORT: '8000' });
    });

    it('prefills and persists the apiKey for an http server', async () => {
      storeState.servers = [httpWithKey];
      renderForm(httpWithKey);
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
      renderForm(stdioWithEnv);
      fireEvent.click(screen.getByRole('button', { name: 'Remove env 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove env 1' }));

      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      const [, input] = mockUpdateServer.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.env).toBeUndefined();
    });
  });

  describe('headers (http, Visual mode)', () => {
    it('shows the headers section only for the http transport', () => {
      renderForm();
      expect(screen.queryByText('Headers')).not.toBeInTheDocument();
      selectType('http(s)');
      expect(screen.getByText('Headers')).toBeInTheDocument();
    });

    it('prefills header rows from the server record', () => {
      storeState.servers = [httpServer];
      renderForm(httpServer);
      expect((screen.getByLabelText('Header 1 key') as HTMLInputElement).value).toBe('Authorization');
      expect((screen.getByLabelText('Header 1 value') as HTMLInputElement).value).toBe('Bearer x');
    });

    it('editing headers and saving submits the edited headers (no longer silently preserved)', async () => {
      storeState.servers = [httpServer];
      renderForm(httpServer);
      fireEvent.change(screen.getByLabelText('Header 1 value'), { target: { value: 'Bearer new' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      const [, input] = mockUpdateServer.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.headers).toEqual({ Authorization: 'Bearer new' });
    });

    it('removing all header rows and saving submits headers: undefined', async () => {
      storeState.servers = [httpServer];
      renderForm(httpServer);
      fireEvent.click(screen.getByRole('button', { name: 'Remove header 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      const [, input] = mockUpdateServer.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.headers).toBeUndefined();
    });

    it('submits a new http server with header rows included', async () => {
      renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
      addHeaderRow('X-Key', 'abc');
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      const [input] = mockAddServer.mock.calls[0] as [NewMcpServerInput];
      expect(input.headers).toEqual({ 'X-Key': 'abc' });
    });

    it('duplicate header names (case-insensitive) show the dialog error and do not submit', () => {
      renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
      addHeaderRow('X-Key', '1');
      fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
      fireEvent.change(screen.getByLabelText('Header 2 key'), { target: { value: 'x-key' } });
      fireEvent.change(screen.getByLabelText('Header 2 value'), { target: { value: '2' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      expect(screen.getByTestId('mcp-headers-error')).toHaveTextContent('Duplicate header name');
      expect(mockAddServer).not.toHaveBeenCalled();
    });
  });

  describe('connection timeout (ms)', () => {
    it('add mode leaves the timeout field blank by default', () => {
      renderForm();
      expect((screen.getByLabelText('Connection timeout (ms)') as HTMLInputElement).value).toBe('');
    });

    it('edit mode prefills the timeout from the server value', () => {
      const server = { ...editServer, timeout: 5000 };
      storeState.servers = [server];
      renderForm(server);
      expect((screen.getByLabelText('Connection timeout (ms)') as HTMLInputElement).value).toBe('5000');
    });

    it('a blank timeout submits undefined (not an error)', async () => {
      renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      const [input] = mockAddServer.mock.calls[0] as [NewMcpServerInput];
      expect(input.timeout).toBeUndefined();
    });

    it('a positive integer timeout submits correctly', async () => {
      renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.change(screen.getByLabelText('Connection timeout (ms)'), { target: { value: '3000' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      const [input] = mockAddServer.mock.calls[0] as [NewMcpServerInput];
      expect(input.timeout).toBe(3000);
    });

    it('a zero timeout is rejected (0 has no meaning for a duration)', () => {
      renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.change(screen.getByLabelText('Connection timeout (ms)'), { target: { value: '0' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      expect(screen.getByText('Timeout must be a positive integer (milliseconds)')).toBeInTheDocument();
      expect(mockAddServer).not.toHaveBeenCalled();
    });

    it('a non-numeric timeout is rejected', () => {
      renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.change(screen.getByLabelText('Connection timeout (ms)'), { target: { value: 'abc' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      expect(screen.getByText('Timeout must be a positive integer (milliseconds)')).toBeInTheDocument();
      expect(mockAddServer).not.toHaveBeenCalled();
    });
  });

  describe('Visual / JSON mode toggle', () => {
    it('Visual → JSON serializes the current form state, splitting a space-containing arg', () => {
      renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node server.js --msg "hello world"' } });
      toggleToJson();

      const parsed = JSON.parse(jsonEditorValue()) as { command: string; args: string[] };
      expect(parsed.command).toBe('node');
      expect(parsed.args).toEqual(['server.js', '--msg', 'hello world']);
    });

    it('JSON → Visual populates fields, re-quoting args with spaces in the Command field', async () => {
      renderForm();
      toggleToJson();
      await setJsonValue(JSON.stringify({ command: 'node', args: ['server.js', 'hello world'] }));
      toggleToVisual();

      expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('node server.js "hello world"');
    });

    it("JSON → Visual on the user's own unwrapped shorthand adopts the name", async () => {
      renderForm();
      toggleToJson();
      await setJsonValue(JSON.stringify({ gmail: { command: 'npx', args: ['-y', '@klodr/gmail-mcp'] } }));
      toggleToVisual();

      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('gmail');
      expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('npx -y @klodr/gmail-mcp');
    });

    it('invalid JSON blocks the toggle back to Visual and shows an inline error', async () => {
      renderForm();
      toggleToJson();
      await setJsonValue('{ not valid json');
      toggleToVisual();

      expect(screen.getByTestId('mcp-json-error')).toHaveTextContent(/Invalid JSON/);
      // Still in JSON mode — the Visual-only Command field is not rendered.
      expect(screen.queryByLabelText('Command')).not.toBeInTheDocument();
    });

    it('Save while in JSON mode with valid JSON submits and closes', async () => {
      const onClose = vi.fn();
      renderForm(null, onClose);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      toggleToJson();
      await setJsonValue(JSON.stringify({ command: 'node', args: ['x.js'] }));
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      const [input] = mockAddServer.mock.calls[0] as [NewMcpServerInput];
      expect(input).toMatchObject({ name: 'Echo', type: 'stdio', command: 'node', args: ['x.js'], enabled: true });
      await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it('Save while in JSON mode with a name-keyed shorthand adopts the name into the saved input', async () => {
      renderForm();
      toggleToJson();
      await setJsonValue(JSON.stringify({ gmail: { command: 'npx', args: ['-y', '@klodr/gmail-mcp'] } }));
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
      const [input] = mockAddServer.mock.calls[0] as [NewMcpServerInput];
      expect(input).toMatchObject({ name: 'gmail', type: 'stdio', command: 'npx', args: ['-y', '@klodr/gmail-mcp'] });
    });

    it('Save while in JSON mode with invalid JSON is blocked and the dialog stays open', async () => {
      const onClose = vi.fn();
      renderForm(null, onClose);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      toggleToJson();
      await setJsonValue('{ nope');
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      expect(screen.getByTestId('mcp-json-error')).toHaveTextContent(/Invalid JSON/);
      expect(mockAddServer).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('enabled is never taken from pasted JSON, even when present in the source', async () => {
      storeState.servers = [{ ...editServer, enabled: false }];
      renderForm({ ...editServer, enabled: false });
      toggleToJson();
      await setJsonValue(JSON.stringify({ command: 'node', args: ['x.js'], enabled: true }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockUpdateServer).toHaveBeenCalledTimes(1));
      const [, input] = mockUpdateServer.mock.calls[0] as [string, NewMcpServerInput];
      // The row switch (live store), not the pasted JSON, still governs enabled.
      expect(input.enabled).toBe(false);
    });
  });
});
