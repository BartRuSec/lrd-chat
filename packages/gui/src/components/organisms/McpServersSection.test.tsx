import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import McpServersSection from './McpServersSection';
import type { McpServer, McpServerStatus } from '../../types';

const { mockShowToast } = vi.hoisted(() => ({ mockShowToast: vi.fn() }));

vi.mock('../../stores/uiStore', () => ({
  useUiStore: (selector?: (s: unknown) => unknown) => {
    const state = { showToast: mockShowToast };
    return selector ? selector(state) : state;
  },
}));

const {
  mockLoadServers,
  mockSetEnabled,
  mockRemoveServer,
  mockAddServer,
  mockConnectServer,
  storeRef,
} = vi.hoisted(() => {
  const store: {
    servers: McpServer[];
    statuses: Map<string, McpServerStatus>;
    isLoading: boolean;
  } = {
    servers: [],
    statuses: new Map(),
    isLoading: false,
  };
  return {
    mockLoadServers: vi.fn(),
    mockSetEnabled: vi.fn(),
    mockRemoveServer: vi.fn(),
    mockAddServer: vi.fn().mockResolvedValue(undefined),
    mockConnectServer: vi.fn().mockResolvedValue(undefined),
    storeRef: { current: store },
  };
});

vi.mock('../../stores/mcpStore', () => ({
  useMcpStore: (selector?: (s: unknown) => unknown) => {
    const state = {
      ...storeRef.current,
      loadServers: mockLoadServers,
      setEnabled: mockSetEnabled,
      removeServer: mockRemoveServer,
      addServer: mockAddServer,
      connectServer: mockConnectServer,
    };
    return selector ? selector(state) : state;
  },
}));

const serverA: McpServer = {
  id: 'a',
  name: 'Alpha',
  type: 'stdio',
  command: 'node a.js',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
};

const serverB: McpServer = {
  id: 'b',
  name: 'Beta',
  type: 'http',
  url: 'http://beta/mcp',
  enabled: false,
  createdAt: 1,
  updatedAt: 1,
};

const errorStatus: McpServerStatus = {
  serverId: 'a',
  status: 'error',
  error: 'Command not found: mcp-wrapper',
};

const resetStore = (partial: Partial<typeof storeRef.current> = {}) => {
  storeRef.current = {
    servers: [],
    statuses: new Map(),
    isLoading: false,
    ...partial,
  };
};

describe('McpServersSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStore();
  });

  it('loads servers on mount', () => {
    render(<McpServersSection />);
    expect(mockLoadServers).toHaveBeenCalled();
  });

  it('shows the empty state when no servers are configured', () => {
    render(<McpServersSection />);
    expect(screen.getByText('No MCP servers configured')).toBeInTheDocument();
  });

  it('renders each server with name, type chip and enabled switch state', () => {
    resetStore({
      servers: [serverA, serverB],
      statuses: new Map([['a', { serverId: 'a', status: 'connected' }]]),
    });
    render(<McpServersSection />);
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
    // type chips
    expect(screen.getByText('stdio')).toBeInTheDocument();
    expect(screen.getByText('http')).toBeInTheDocument();
    // Each row has two switches now (attachment access, then enabled), so
    // address them by label rather than by position.
    expect(screen.getByLabelText('Enable Alpha')).toBeChecked();
    expect(screen.getByLabelText('Enable Beta')).not.toBeChecked();
  });

  it('toggling the switch calls setEnabled with the server id and new state', async () => {
    resetStore({ servers: [serverA] });
    render(<McpServersSection />);
    fireEvent.click(screen.getByLabelText('Enable Alpha'));
    expect(mockSetEnabled).toHaveBeenCalledWith('a', false);
  });

  it('badges only a server barred from reading attachments', () => {
    resetStore({ servers: [serverA, { ...serverB, allowAttachments: false }] });
    render(<McpServersSection />);
    // The default is on, so the badge marks the exception, not the rule.
    expect(screen.queryByTestId('mcp-nofiles-badge-a')).toBeNull();
    expect(screen.getByTestId('mcp-nofiles-badge-b')).toBeInTheDocument();
  });

  it('the delete button calls removeServer with the server id', () => {
    resetStore({ servers: [serverA] });
    render(<McpServersSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Alpha' }));
    expect(mockRemoveServer).toHaveBeenCalledWith('a');
  });

  it('opens the add dialog from the Add Server button', () => {
    render(<McpServersSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Server' }));
    expect(screen.getByText('Add MCP Server')).toBeInTheDocument();
  });

  describe('export all servers', () => {
    afterEach(() => {
      delete window.electron;
    });

    it('the export button is disabled when there are no servers', () => {
      render(<McpServersSection />);
      expect(screen.getByRole('button', { name: 'Export MCP servers' })).toBeDisabled();
    });

    it('the export button is enabled when there is at least one server', () => {
      resetStore({ servers: [serverA] });
      render(<McpServersSection />);
      expect(screen.getByRole('button', { name: 'Export MCP servers' })).not.toBeDisabled();
    });

    it('clicking export calls saveTextFile with a mcpServers-shaped JSON document', async () => {
      const saveTextFile = vi.fn().mockResolvedValue(true);
      window.electron = { saveTextFile } as unknown as typeof window.electron;
      resetStore({ servers: [serverA, serverB] });
      render(<McpServersSection />);

      fireEvent.click(screen.getByRole('button', { name: 'Export MCP servers' }));

      await vi.waitFor(() => expect(saveTextFile).toHaveBeenCalledTimes(1));
      const [json, suggestedName] = saveTextFile.mock.calls[0] as [string, string];
      expect(suggestedName).toBe('mcp-servers.json');
      const parsed = JSON.parse(json) as { mcpServers: Record<string, { command?: string; url?: string }> };
      expect(parsed.mcpServers.Alpha.command).toBe('node a.js');
      expect(parsed.mcpServers.Beta.url).toBe('http://beta/mcp');
    });
  });

  describe('import servers', () => {
    afterEach(() => {
      delete window.electron;
    });

    it('the import button is enabled even with no servers configured', () => {
      render(<McpServersSection />);
      expect(screen.getByRole('button', { name: 'Import MCP servers' })).not.toBeDisabled();
    });

    it('clicking import picks a file, imports its contents and reloads the list', async () => {
      const openTextFile = vi
        .fn()
        .mockResolvedValue({ path: '/tmp/mcp-servers.json', contents: '{ "mcpServers": {} }' });
      const mcpImport = vi.fn().mockResolvedValue([]);
      window.electron = { openTextFile, mcpImport } as unknown as typeof window.electron;
      render(<McpServersSection />);

      fireEvent.click(screen.getByRole('button', { name: 'Import MCP servers' }));

      await vi.waitFor(() => expect(mcpImport).toHaveBeenCalledTimes(1));
      expect(mcpImport).toHaveBeenCalledWith('{ "mcpServers": {} }');
      expect(mockLoadServers).toHaveBeenCalledTimes(2);
      expect(mockShowToast).not.toHaveBeenCalled();
    });

    it('a cancelled file pick imports nothing and does not reload', async () => {
      const openTextFile = vi.fn().mockResolvedValue(null);
      const mcpImport = vi.fn();
      window.electron = { openTextFile, mcpImport } as unknown as typeof window.electron;
      render(<McpServersSection />);

      fireEvent.click(screen.getByRole('button', { name: 'Import MCP servers' }));

      await vi.waitFor(() => expect(openTextFile).toHaveBeenCalledTimes(1));
      expect(mcpImport).not.toHaveBeenCalled();
      expect(mockLoadServers).toHaveBeenCalledTimes(1);
    });

    it('a failed import toasts the error and does not reload', async () => {
      const openTextFile = vi
        .fn()
        .mockResolvedValue({ path: '/tmp/bad.json', contents: '{ not json' });
      const mcpImport = vi.fn().mockRejectedValue(new Error('Failed to import MCP servers: Invalid JSON'));
      window.electron = { openTextFile, mcpImport } as unknown as typeof window.electron;
      render(<McpServersSection />);

      fireEvent.click(screen.getByRole('button', { name: 'Import MCP servers' }));

      await vi.waitFor(() =>
        expect(mockShowToast).toHaveBeenCalledWith({
          severity: 'error',
          message: 'Failed to import MCP servers: Invalid JSON',
        }),
      );
      expect(mockLoadServers).toHaveBeenCalledTimes(1);
    });
  });

  describe('edit + retry', () => {
    it('renders an edit icon per server with aria-label "Edit <name>"', () => {
      resetStore({ servers: [serverA, serverB] });
      render(<McpServersSection />);
      expect(screen.getByRole('button', { name: 'Edit Alpha' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit Beta' })).toBeInTheDocument();
    });

    it('clicking the edit icon opens the dialog in edit mode (prefilled title)', () => {
      resetStore({ servers: [serverA] });
      render(<McpServersSection />);
      fireEvent.click(screen.getByRole('button', { name: 'Edit Alpha' }));
      expect(screen.getByText('Edit MCP Server')).toBeInTheDocument();
      // The prefilled Name field carries the server's value (dialog remounts
      // with state initialized from the server prop).
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Alpha');
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    });

    it('edit / delete (and retry, when in error) aria-labels resolve uniquely in one render', () => {
      resetStore({
        servers: [serverA],
        statuses: new Map([['a', errorStatus]]),
      });
      render(<McpServersSection />);
      expect(screen.getByRole('button', { name: 'Delete Alpha' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit Alpha' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Retry Alpha' })).toBeInTheDocument();
    });

    it('renders the retry icon only for error status (not connected/disconnected/connecting)', () => {
      const renderRow = (status: McpServerStatus) => {
        resetStore({ servers: [serverA], statuses: new Map([['a', status]]) });
        const view = render(<McpServersSection />);
        expect(screen.queryByRole('button', { name: 'Retry Alpha' })).toBeNull();
        view.unmount();
      };
      renderRow({ serverId: 'a', status: 'connected' });
      renderRow({ serverId: 'a', status: 'disconnected' });
      renderRow({ serverId: 'a', status: 'connecting' });

      // and it IS rendered for error
      resetStore({ servers: [serverA], statuses: new Map([['a', errorStatus]]) });
      render(<McpServersSection />);
      expect(screen.getByRole('button', { name: 'Retry Alpha' })).toBeInTheDocument();
    });

    it('clicking retry calls connectServer with the server id', () => {
      resetStore({ servers: [serverA], statuses: new Map([['a', errorStatus]]) });
      render(<McpServersSection />);
      fireEvent.click(screen.getByRole('button', { name: 'Retry Alpha' }));
      expect(mockConnectServer).toHaveBeenCalledWith('a');
    });

    it('shows the inline error caption and data-status="error" dot for error status', () => {
      resetStore({ servers: [serverA], statuses: new Map([['a', errorStatus]]) });
      render(<McpServersSection />);
      expect(screen.getByTestId('mcp-error-caption')).toHaveTextContent('Command not found: mcp-wrapper');
      expect(screen.getByTestId('mcp-status-dot-a')).toHaveAttribute('data-status', 'error');
    });

    it('renders no error caption for connected or disconnected rows', () => {
      resetStore({
        servers: [serverA, serverB],
        statuses: new Map([['a', { serverId: 'a', status: 'connected' }]]),
      });
      render(<McpServersSection />);
      expect(screen.queryByTestId('mcp-error-caption')).not.toBeInTheDocument();
      expect(screen.getByTestId('mcp-status-dot-a')).toHaveAttribute('data-status', 'connected');
      expect(screen.getByTestId('mcp-status-dot-b')).toHaveAttribute('data-status', 'disconnected');
    });

    // Add/update failures are raised as toasts by the store (covered in
    // mcpStore.test.ts) and rendered by ToastHost — this section no longer
    // owns a Snackbar of its own.
  describe('settings section', () => {
    it('renders the MCP Servers section card with the Add Server action', () => {
      render(<McpServersSection />);
      expect(screen.getByTestId('settings-section-mcp-servers')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add Server' })).toBeInTheDocument();
    });

  });

});

});
