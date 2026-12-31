import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import McpServerForm from './McpServerForm';
import type { McpServerView, NewMcpServerInput } from '../../types';
import { setEventsChannel } from '../../test/eventsChannel';

// The REAL `useMcp` hook — only the channel is mocked. Add/save resolve to
// whether the write succeeded (the dialog closes only on true); `serverList`
// is the mutable row set the hook's mount fetch reads.
const { mockMcpAdd, mockMcpUpdate, serverList } = vi.hoisted(() => ({
  mockMcpAdd: vi.fn().mockResolvedValue(undefined),
  mockMcpUpdate: vi.fn().mockResolvedValue(undefined),
  serverList: [] as McpServerView[],
}));

const baselineChannel = {
  mcpList: async () => [...serverList],
  mcpStatus: async () => [],
  mcpAdd: mockMcpAdd,
  mcpUpdate: mockMcpUpdate,
  checkApiKeyExpression: async () => ({ ok: true }),
};

const editServer: McpServerView = {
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

const httpServer: McpServerView = {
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

const renderForm = async (server: McpServerView | null = null, onClose = vi.fn()) => {
  const view = render(<McpServerForm server={server} onClose={onClose} />);
  // Settle the hook's mount fetch (mcp:list) so edit-mode live re-reads see the rows.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return view;
};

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

const toggleToJson = () => fireEvent.click(screen.getByRole('tab', { name: 'Edit (JSON) mode' }));
const toggleToVisual = () => fireEvent.click(screen.getByRole('tab', { name: 'Visual mode' }));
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
    serverList.length = 0;
    setEventsChannel(baselineChannel);
  });

  it('add mode renders the add title with empty defaults (stdio transport)', async () => {
    await renderForm();
    expect(screen.getByText('Add MCP Server')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('');
    expect(screen.getByLabelText('Use for attachments')).toBeChecked();
  });

  it('edit mode renders the edit title with the command prefilled from command + args', async () => {
    serverList.push(editServer);
    await renderForm(editServer);
    expect(screen.getByText('Edit MCP Server')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Seeded');
    expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('node seeded.js --port 9000');
  });

  it('shows the env rows block for stdio and the API key field for http', async () => {
    await renderForm();
    expect(screen.getByText('Environment variables')).toBeInTheDocument();
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Transport/ }));
    fireEvent.click(screen.getByRole('option', { name: 'http(s)' }));

    expect(screen.queryByText('Environment variables')).not.toBeInTheDocument();
    expect(screen.getByLabelText('API key')).toBeInTheDocument();
  });

  it('validation errors render on invalid submit without calling the store', async () => {
    await renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(screen.getByText('Command is required')).toBeInTheDocument();
    expect(mockMcpAdd).not.toHaveBeenCalled();
  });

  it('a valid stdio submit calls addServer and closes', async () => {
    const onClose = vi.fn();
    await renderForm(null, onClose);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
    expect(mockMcpAdd).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Echo', type: 'stdio', command: 'node x.js', enabled: true }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('a valid edit submit calls updateServer with the id and closes', async () => {
    serverList.push(editServer);
    const onClose = vi.fn();
    await renderForm(editServer, onClose);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
    expect(mockMcpUpdate).toHaveBeenCalledWith(
      'srv-edit',
      expect.objectContaining({ name: 'Seeded', command: 'node seeded.js --port 9000', enabled: true }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('keeps the dialog open when the write fails, so the form can be fixed', async () => {
    mockMcpUpdate.mockRejectedValueOnce(new Error('boom'));
    serverList.push(editServer);
    const onClose = vi.fn();
    await renderForm(editServer, onClose);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('add mode prefills the tool-call limit field with the default 8', async () => {
    await renderForm();
    expect((screen.getByLabelText('Tool call limit') as HTMLInputElement).value).toBe('8');
  });

  it('edit mode prefills the tool-call limit from the server value (0 stays 0, not 8)', async () => {
    const server = { ...editServer, maxToolCalls: 0 };
    serverList.push(server);
    await renderForm(server);
    expect((screen.getByLabelText('Tool call limit') as HTMLInputElement).value).toBe('0');
  });

  it('edit mode with a custom limit (3) prefills 3 and submits maxToolCalls: 3', async () => {
    const server = { ...editServer, maxToolCalls: 3 };
    serverList.push(server);
    const onClose = vi.fn();
    await renderForm(server, onClose);
    expect((screen.getByLabelText('Tool call limit') as HTMLInputElement).value).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
    expect(mockMcpUpdate).toHaveBeenCalledWith('srv-edit', expect.objectContaining({ maxToolCalls: 3 }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('add mode: limit 0 submits maxToolCalls: 0 (unlimited round-trips, not the default)', async () => {
    await renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.change(screen.getByLabelText('Tool call limit'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
    expect(mockMcpAdd).toHaveBeenCalledWith(expect.objectContaining({ maxToolCalls: 0 }));
  });

  it('add mode: limit 10000 submits maxToolCalls: 10000 (no upper bound)', async () => {
    await renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.change(screen.getByLabelText('Tool call limit'), { target: { value: '10000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
    expect(mockMcpAdd).toHaveBeenCalledWith(expect.objectContaining({ maxToolCalls: 10000 }));
  });

  it('add mode: an empty limit field submits the default 8 (not an error)', async () => {
    await renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.change(screen.getByLabelText('Tool call limit'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
    expect(mockMcpAdd).toHaveBeenCalledWith(expect.objectContaining({ maxToolCalls: 8 }));
  });

  it('add mode: a negative limit shows the error and does not call the store', async () => {
    await renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.change(screen.getByLabelText('Tool call limit'), { target: { value: '-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('Tool call limit must be 0 (unlimited) or a positive integer')).toBeInTheDocument();
    expect(mockMcpAdd).not.toHaveBeenCalled();
  });

  it('add mode: a non-integer limit (1.5) shows the error and does not call the store', async () => {
    await renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.change(screen.getByLabelText('Tool call limit'), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('Tool call limit must be 0 (unlimited) or a positive integer')).toBeInTheDocument();
    expect(mockMcpAdd).not.toHaveBeenCalled();
  });

  it('cancel calls onClose without submitting', async () => {
    const onClose = vi.fn();
    await renderForm(null, onClose);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(mockMcpAdd).not.toHaveBeenCalled();
  });

  it('submits a valid stdio server with trimmed fields (leading/trailing whitespace stripped)', async () => {
    const onClose = vi.fn();
    await renderForm(null, onClose);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Echo  ' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: '  node x.js --flag ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
    expect(mockMcpAdd).toHaveBeenCalledWith({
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

  it('switching to http swaps the Command field for a URL field', async () => {
    await renderForm();
    selectType('http(s)');
    expect(screen.queryByLabelText('Command')).not.toBeInTheDocument();
    expect(screen.getByLabelText('URL')).toBeInTheDocument();
  });

  it('rejects an invalid http url', async () => {
    await renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
    selectType('http(s)');
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'not a url' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('URL is not a valid URL')).toBeInTheDocument();
    expect(mockMcpAdd).not.toHaveBeenCalled();
  });

  it('submits a valid http server with the url and no command', async () => {
    await renderForm();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
    selectType('http(s)');
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
    expect(mockMcpAdd).toHaveBeenCalledWith({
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
    await renderForm();
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'Search' } });
    fireEvent.change(screen.getByLabelText(/command/i), { target: { value: 'node s.js' } });
    // A server whose tools take a URL, not a document, should stay connected
    // and available to the model but out of the attachment pass.
    fireEvent.click(screen.getByLabelText('Use for attachments'));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockMcpAdd).toHaveBeenCalled());
    expect(mockMcpAdd.mock.calls[0][0]).toMatchObject({ enabled: true, allowAttachments: false });
  });

  describe('edit mode (additional cases)', () => {
    it('prefills attachment access from the server being edited', async () => {
      // Without this the switch would read ON for a server the user had
      // barred, and saving would silently re-grant access to their files.
      const barred = { ...editServer, allowAttachments: false };
      serverList.push(barred);
      await renderForm(barred);
      expect(screen.getByLabelText('Use for attachments')).not.toBeChecked();
    });

    it('treats a server predating the setting as allowed', async () => {
      serverList.push(editServer);
      await renderForm(editServer);
      expect(screen.getByLabelText('Use for attachments')).toBeChecked();
    });

    it('saving a barred server keeps it barred', async () => {
      const barred = { ...editServer, allowAttachments: false };
      serverList.push(barred);
      await renderForm(barred);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalled());
      expect(mockMcpUpdate.mock.calls[0][1]).toMatchObject({ allowAttachments: false });
    });

    it('submits via updateServer with the server id, preserving enabled (true stays true)', async () => {
      serverList.push(editServer);
      const onClose = vi.fn();
      await renderForm(editServer, onClose);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      expect(mockMcpUpdate).toHaveBeenCalledWith('srv-edit', {
        name: 'Renamed',
        type: 'stdio',
        command: 'node seeded.js --port 9000',
        url: undefined,
        enabled: true,
        allowAttachments: true,
        maxToolCalls: 8,
      });
      expect(mockMcpAdd).not.toHaveBeenCalled();
      await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it('preserves enabled: false on the live row (false stays false)', async () => {
      const disabled: McpServerView = { ...editServer, enabled: false };
      serverList.push(disabled);
      await renderForm(disabled);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      expect(mockMcpUpdate).toHaveBeenCalledWith('srv-edit', {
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
      serverList.push(httpServer);
      await renderForm(httpServer);
      expect((screen.getByLabelText('URL') as HTMLInputElement).value).toBe('http://web/mcp');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      expect(mockMcpUpdate).toHaveBeenCalledWith('srv-http', {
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
      serverList.push(httpServer);
      await renderForm(httpServer);
      selectType('stdio (command)');
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node web.js' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      const [, input] = mockMcpUpdate.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.type).toBe('stdio');
      expect(input.headers).toBeUndefined();
    });

    it('validation error in edit mode: clearing the name shows the error and does not call the store', async () => {
      serverList.push(editServer);
      await renderForm(editServer);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: '   ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(screen.getByText('Name is required')).toBeInTheDocument();
      expect(mockMcpUpdate).not.toHaveBeenCalled();
      expect(mockMcpAdd).not.toHaveBeenCalled();
    });
  });

  describe('env variables (stdio)', () => {
    it('shows the env section only for the stdio transport', async () => {
      await renderForm();
      expect(screen.getByText('Environment variables')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add variable' })).toBeInTheDocument();
      selectType('http(s)');
      expect(screen.queryByText('Environment variables')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add variable' })).not.toBeInTheDocument();
    });

    it('submits a stdio server with env rows included in the input', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      addEnvRow('  API_KEY  ', '  secret ');

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      expect(mockMcpAdd).toHaveBeenCalledWith({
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
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
      fireEvent.change(screen.getByLabelText('Env 1 value'), { target: { value: 'orphan' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      const [input] = mockMcpAdd.mock.calls[0] as [NewMcpServerInput];
      expect(input.env).toBeUndefined();
    });

    it('duplicate env keys show the dialog error and do not submit', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      addEnvRow('K', '1');
      fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
      fireEvent.change(screen.getByLabelText('Env 2 key'), { target: { value: 'K' } });
      fireEvent.change(screen.getByLabelText('Env 2 value'), { target: { value: '2' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      expect(screen.getByTestId('mcp-env-error')).toHaveTextContent('Duplicate environment variable name');
      expect(mockMcpAdd).not.toHaveBeenCalled();
    });

    it('removing an env row deletes it before submit', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      addEnvRow('K', '1');
      fireEvent.click(screen.getByRole('button', { name: 'Remove env 1' }));
      expect(screen.queryByLabelText('Env 1 key')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      const [input] = mockMcpAdd.mock.calls[0] as [NewMcpServerInput];
      expect(input.env).toBeUndefined();
    });
  });

  describe('api key (http)', () => {
    it('shows the API key field only for the http transport', async () => {
      await renderForm();
      expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
      selectType('http(s)');
      expect(screen.getByLabelText('API key')).toBeInTheDocument();
    });

    it('submits a http server with the apiKey included in the input', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: '  sk-123 ' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      expect(mockMcpAdd).toHaveBeenCalledWith({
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

    it('Expression mode submits apiKeyExpression separately and keeps the literal apiKey', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-literal' } });
      fireEvent.click(screen.getByRole('checkbox', { name: 'API key expression' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'API key expression' }), { target: { value: '${env:BETA_KEY}' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      const [input] = mockMcpAdd.mock.calls[0] as [NewMcpServerInput];
      expect(input.apiKey).toBe('sk-literal');
      expect(input.apiKeyExpression).toBe('${env:BETA_KEY}');
    });

    it('an empty (whitespace) apiKey is trimmed away from the input', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: '   ' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      const [input] = mockMcpAdd.mock.calls[0] as [NewMcpServerInput];
      expect(input.apiKey).toBeUndefined();
    });
  });

  describe('edit mode credentials', () => {
    const stdioWithEnv: McpServerView = {
      ...editServer,
      id: 'srv-env',
      env: { HOST: '127.0.0.1', PORT: '8000' },
    };

    const httpWithKey: McpServerView = {
      ...httpServer,
      apiKey: 'sk-stored',
    };

    it('prefills env rows from the stdio server record', async () => {
      serverList.push(stdioWithEnv);
      await renderForm(stdioWithEnv);
      expect((screen.getByLabelText('Env 1 key') as HTMLInputElement).value).toBe('HOST');
      expect((screen.getByLabelText('Env 1 value') as HTMLInputElement).value).toBe('127.0.0.1');
      expect((screen.getByLabelText('Env 2 key') as HTMLInputElement).value).toBe('PORT');
      expect((screen.getByLabelText('Env 2 value') as HTMLInputElement).value).toBe('8000');
    });

    it('persists env on save in edit mode', async () => {
      serverList.push(stdioWithEnv);
      await renderForm(stdioWithEnv);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      const [, input] = mockMcpUpdate.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.env).toEqual({ HOST: '127.0.0.1', PORT: '8000' });
    });

    it('prefills the stored API key in edit mode', async () => {
      serverList.push(httpWithKey);
      await renderForm(httpWithKey);
      expect((screen.getByLabelText('API key') as HTMLInputElement).value).toBe('sk-stored');
    });

    it('saving without touching the API key resubmits the stored value', async () => {
      serverList.push(httpWithKey);
      await renderForm(httpWithKey);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      const [, input] = mockMcpUpdate.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.apiKey).toBe('sk-stored');
      expect(input.headers).toEqual({ Authorization: 'Bearer x' }); // still preserved
    });

    it('entering a new API key submits the replacement value', async () => {
      serverList.push(httpWithKey);
      await renderForm(httpWithKey);
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-new' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      const [, input] = mockMcpUpdate.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.apiKey).toBe('sk-new');
    });

    it('clearing the env rows in edit mode submits env: undefined (column reset)', async () => {
      serverList.push(stdioWithEnv);
      await renderForm(stdioWithEnv);
      fireEvent.click(screen.getByRole('button', { name: 'Remove env 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove env 1' }));

      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      const [, input] = mockMcpUpdate.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.env).toBeUndefined();
    });
  });

  describe('headers (http, Visual mode)', () => {
    it('shows the headers section only for the http transport', async () => {
      await renderForm();
      expect(screen.queryByText('Headers')).not.toBeInTheDocument();
      selectType('http(s)');
      expect(screen.getByText('Headers')).toBeInTheDocument();
    });

    it('prefills header rows from the server record', async () => {
      serverList.push(httpServer);
      await renderForm(httpServer);
      expect((screen.getByLabelText('Header 1 key') as HTMLInputElement).value).toBe('Authorization');
      expect((screen.getByLabelText('Header 1 value') as HTMLInputElement).value).toBe('Bearer x');
    });

    it('editing headers and saving submits the edited headers (no longer silently preserved)', async () => {
      serverList.push(httpServer);
      await renderForm(httpServer);
      fireEvent.change(screen.getByLabelText('Header 1 value'), { target: { value: 'Bearer new' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      const [, input] = mockMcpUpdate.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.headers).toEqual({ Authorization: 'Bearer new' });
    });

    it('removing all header rows and saving submits headers: undefined', async () => {
      serverList.push(httpServer);
      await renderForm(httpServer);
      fireEvent.click(screen.getByRole('button', { name: 'Remove header 1' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      const [, input] = mockMcpUpdate.mock.calls[0] as [string, NewMcpServerInput];
      expect(input.headers).toBeUndefined();
    });

    it('submits a new http server with header rows included', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
      addHeaderRow('X-Key', 'abc');
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      const [input] = mockMcpAdd.mock.calls[0] as [NewMcpServerInput];
      expect(input.headers).toEqual({ 'X-Key': 'abc' });
    });

    it('duplicate header names (case-insensitive) show the dialog error and do not submit', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
      addHeaderRow('X-Key', '1');
      fireEvent.click(screen.getByRole('button', { name: 'Add header' }));
      fireEvent.change(screen.getByLabelText('Header 2 key'), { target: { value: 'x-key' } });
      fireEvent.change(screen.getByLabelText('Header 2 value'), { target: { value: '2' } });

      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      expect(screen.getByTestId('mcp-headers-error')).toHaveTextContent('Duplicate header name');
      expect(mockMcpAdd).not.toHaveBeenCalled();
    });
  });

  describe('connection timeout (ms)', () => {
    it('add mode leaves the timeout field blank by default', async () => {
      await renderForm();
      expect((screen.getByLabelText('Connection timeout (ms)') as HTMLInputElement).value).toBe('');
    });

    it('edit mode prefills the timeout from the server value', async () => {
      const server = { ...editServer, timeout: 5000 };
      serverList.push(server);
      await renderForm(server);
      expect((screen.getByLabelText('Connection timeout (ms)') as HTMLInputElement).value).toBe('5000');
    });

    it('a blank timeout submits undefined (not an error)', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      const [input] = mockMcpAdd.mock.calls[0] as [NewMcpServerInput];
      expect(input.timeout).toBeUndefined();
    });

    it('a positive integer timeout submits correctly', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.change(screen.getByLabelText('Connection timeout (ms)'), { target: { value: '3000' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      const [input] = mockMcpAdd.mock.calls[0] as [NewMcpServerInput];
      expect(input.timeout).toBe(3000);
    });

    it('a zero timeout is rejected (0 has no meaning for a duration)', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.change(screen.getByLabelText('Connection timeout (ms)'), { target: { value: '0' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      expect(screen.getByText('Timeout must be a positive integer (milliseconds)')).toBeInTheDocument();
      expect(mockMcpAdd).not.toHaveBeenCalled();
    });

    it('a non-numeric timeout is rejected', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
      fireEvent.change(screen.getByLabelText('Connection timeout (ms)'), { target: { value: 'abc' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      expect(screen.getByText('Timeout must be a positive integer (milliseconds)')).toBeInTheDocument();
      expect(mockMcpAdd).not.toHaveBeenCalled();
    });
  });

  describe('Visual / JSON mode toggle', () => {
    it('Visual → JSON serializes the current form state, splitting a space-containing arg', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node server.js --msg "hello world"' } });
      toggleToJson();

      const parsed = JSON.parse(jsonEditorValue()) as { command: string; args: string[] };
      expect(parsed.command).toBe('node');
      expect(parsed.args).toEqual(['server.js', '--msg', 'hello world']);
    });

    it('JSON → Visual populates fields, re-quoting args with spaces in the Command field', async () => {
      await renderForm();
      toggleToJson();
      await setJsonValue(JSON.stringify({ command: 'node', args: ['server.js', 'hello world'] }));
      toggleToVisual();

      expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('node server.js "hello world"');
    });

    it("JSON → Visual on the user's own unwrapped shorthand adopts the name", async () => {
      await renderForm();
      toggleToJson();
      await setJsonValue(JSON.stringify({ gmail: { command: 'npx', args: ['-y', '@klodr/gmail-mcp'] } }));
      toggleToVisual();

      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('gmail');
      expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('npx -y @klodr/gmail-mcp');
    });

    it('invalid JSON blocks the toggle back to Visual and shows an inline error', async () => {
      await renderForm();
      toggleToJson();
      await setJsonValue('{ not valid json');
      toggleToVisual();

      expect(screen.getByTestId('mcp-json-error')).toHaveTextContent(/Invalid JSON/);
      // Still in JSON mode — the Visual-only Command field is not rendered.
      expect(screen.queryByLabelText('Command')).not.toBeInTheDocument();
    });

    it('Save while in JSON mode with valid JSON submits and closes', async () => {
      const onClose = vi.fn();
      await renderForm(null, onClose);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      toggleToJson();
      await setJsonValue(JSON.stringify({ command: 'node', args: ['x.js'] }));
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      const [input] = mockMcpAdd.mock.calls[0] as [NewMcpServerInput];
      expect(input).toMatchObject({ name: 'Echo', type: 'stdio', command: 'node', args: ['x.js'], enabled: true });
      await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it('Save while in JSON mode with a name-keyed shorthand adopts the name into the saved input', async () => {
      await renderForm();
      toggleToJson();
      await setJsonValue(JSON.stringify({ gmail: { command: 'npx', args: ['-y', '@klodr/gmail-mcp'] } }));
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      const [input] = mockMcpAdd.mock.calls[0] as [NewMcpServerInput];
      expect(input).toMatchObject({ name: 'gmail', type: 'stdio', command: 'npx', args: ['-y', '@klodr/gmail-mcp'] });
    });

    it('Save while in JSON mode with invalid JSON is blocked and the dialog stays open', async () => {
      const onClose = vi.fn();
      await renderForm(null, onClose);
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
      toggleToJson();
      await setJsonValue('{ nope');
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));

      expect(screen.getByTestId('mcp-json-error')).toHaveTextContent(/Invalid JSON/);
      expect(mockMcpAdd).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('enabled is never taken from pasted JSON, even when present in the source', async () => {
      serverList.push({ ...editServer, enabled: false });
      await renderForm({ ...editServer, enabled: false });
      toggleToJson();
      await setJsonValue(JSON.stringify({ command: 'node', args: ['x.js'], enabled: true }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      const [, input] = mockMcpUpdate.mock.calls[0] as [string, NewMcpServerInput];
      // The row switch (live store), not the pasted JSON, still governs enabled.
      expect(input.enabled).toBe(false);
    });
  });

  describe('certificate trust', () => {
    const pin = 'c'.repeat(64);
    const pinnedServer: McpServerView = { ...httpServer, tlsTrust: 'pinned', pinnedKeySha256: pin };

    it('defaults to system trust and sends no tlsTrust', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://beta/mcp' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      expect(mockMcpAdd.mock.calls[0][0].tlsTrust).toBeUndefined();
    });

    it('choosing "Pin server key" submits tlsTrust: pinned without a pin', async () => {
      await renderForm();
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Obsidian' } });
      selectType('http(s)');
      fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://127.0.0.1:27124' } });
      fireEvent.mouseDown(screen.getByRole('combobox', { name: /Certificate trust/ }));
      fireEvent.click(screen.getByRole('option', { name: 'Pin server key (self-signed)' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      await waitFor(() => expect(mockMcpAdd).toHaveBeenCalledTimes(1));
      expect(mockMcpAdd.mock.calls[0][0]).toMatchObject({ tlsTrust: 'pinned', pinnedKeySha256: undefined });
    });

    it('edit mode shows the stored pin and sends it back on save', async () => {
      await renderForm(pinnedServer);
      expect(screen.getByTestId('mcp-pinned-key')).toHaveTextContent(pin);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      expect(mockMcpUpdate.mock.calls[0][1]).toMatchObject({ tlsTrust: 'pinned', pinnedKeySha256: pin });
    });

    it('Reset pin clears it so the next connect re-pins', async () => {
      await renderForm(pinnedServer);
      fireEvent.click(screen.getByRole('button', { name: 'Reset pin' }));
      expect(screen.queryByTestId('mcp-pinned-key')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
      expect(mockMcpUpdate.mock.calls[0][1]).toMatchObject({ tlsTrust: 'pinned', pinnedKeySha256: undefined });
    });
  });
});

describe('McpServerForm Tools tab', () => {
  const connected = {
    serverId: 'srv-edit',
    status: 'connected' as const,
    tools: [{ name: 'echo', description: 'echoes' }, { name: 'greet' }],
  };
  const mockListTools = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    serverList.length = 0;
    serverList.push(editServer);
    mockMcpUpdate.mockResolvedValue(editServer);
    mockListTools.mockResolvedValue(connected);
    setEventsChannel({ ...baselineChannel, mcpListTools: mockListTools });
  });

  const openTools = async (server: McpServerView = editServer) => {
    await renderForm(server);
    fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));
  };

  it('is a tab between Visual and Edit (JSON), not offered in add mode', async () => {
    await renderForm();
    expect(screen.queryByRole('tab', { name: 'Tools' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Visual', 'Edit (JSON)']);
  });

  it('orders the tabs Visual, Tools, Edit (JSON) in edit mode', async () => {
    await renderForm(editServer);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Visual', 'Tools', 'Edit (JSON)']);
  });

  it('lists the tools (fetched on demand) and saves only the disabled ones', async () => {
    await openTools();
    expect(await screen.findByLabelText('Enable tool echo')).toBeChecked();
    expect(mockListTools).toHaveBeenCalledWith('srv-edit');
    fireEvent.click(screen.getByLabelText('Enable tool echo'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
    expect(mockMcpUpdate.mock.calls[0][1]).toMatchObject({ disabledTools: ['echo'] });
  });

  it('shows an enabled counter and filters by tool name only', async () => {
    await openTools();
    expect(await screen.findByTestId('mcp-tools-count')).toHaveTextContent('2 of 2 enabled');
    fireEvent.change(screen.getByLabelText('Search tools'), { target: { value: 'echo' } });
    expect(screen.getByLabelText('Enable tool echo')).toBeInTheDocument();
    expect(screen.queryByLabelText('Enable tool greet')).not.toBeInTheDocument();
    // 'echoes' only appears in echo's description, so it must not match.
    fireEvent.change(screen.getByLabelText('Search tools'), { target: { value: 'echoes' } });
    expect(screen.getByText(/No tools match/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search tools'), { target: { value: 'zzz' } });
    expect(screen.getByText(/No tools match/)).toBeInTheDocument();
  });

  it('Disable all / Enable all act on the filtered set only', async () => {
    await openTools();
    await screen.findByLabelText('Enable tool echo');
    fireEvent.change(screen.getByLabelText('Search tools'), { target: { value: 'echo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Disable all' }));
    fireEvent.change(screen.getByLabelText('Search tools'), { target: { value: '' } });
    expect(screen.getByLabelText('Enable tool echo')).not.toBeChecked();
    expect(screen.getByLabelText('Enable tool greet')).toBeChecked();
    expect(screen.getByTestId('mcp-tools-count')).toHaveTextContent('1 of 2 enabled');
    fireEvent.click(screen.getByRole('button', { name: 'Enable all' }));
    expect(screen.getByTestId('mcp-tools-count')).toHaveTextContent('2 of 2 enabled');
  });

  it('expands a tool row without toggling it', async () => {
    await openTools();
    await screen.findByLabelText('Enable tool echo');
    const row = screen.getByText('echo').closest('[role="button"]') as HTMLElement;
    expect(row).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Enable tool echo')).toBeChecked();
  });

  it('saves no disabledTools when every tool is enabled', async () => {
    await renderForm(editServer);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockMcpUpdate).toHaveBeenCalledTimes(1));
    expect(mockMcpUpdate.mock.calls[0][1].disabledTools).toBeUndefined();
  });

  it('shows the error with Retry and keeps stored disabled tools untouched', async () => {
    const withDisabled = { ...editServer, disabledTools: ['echo'] };
    mockListTools.mockResolvedValueOnce({ serverId: 'srv-edit', status: 'error', error: 'spawn ENOENT' });
    await openTools(withDisabled);
    expect(await screen.findByTestId('mcp-tools-error')).toHaveTextContent('spawn ENOENT');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByLabelText('Enable tool echo')).not.toBeChecked();
    expect(mockListTools).toHaveBeenCalledTimes(2);
  });

  it('works for a disabled server (listing is requested regardless of enabled)', async () => {
    const off = { ...editServer, enabled: false };
    serverList.length = 0;
    serverList.push(off);
    await openTools(off);
    expect(await screen.findByLabelText('Enable tool greet')).toBeInTheDocument();
  });

  it('keeps Tools toggles when switching to Edit (JSON)', async () => {
    await openTools();
    fireEvent.click(await screen.findByLabelText('Enable tool echo'));
    toggleToJson();
    expect(jsonEditorValue()).toContain('"disabledTools"');
    expect(jsonEditorValue()).toContain('echo');
  });

  it('blocks leaving Edit (JSON) for Tools while the JSON is invalid', async () => {
    await renderForm(editServer);
    toggleToJson();
    await setJsonValue('{ nope');
    fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));
    expect(screen.queryByTestId('mcp-tools-loading')).not.toBeInTheDocument();
    expect(mockListTools).not.toHaveBeenCalled();
  });
});
