import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import McpServersSection from './McpServersSection';
import type { McpServer, McpServerStatus } from '../types';

const {
  mockLoadServers,
  mockSetEnabled,
  mockSetAllowAttachments,
  mockRemoveServer,
  mockClearAddError,
  mockAddServer,
  mockConnectServer,
  mockClearUpdateError,
  storeRef,
} = vi.hoisted(() => {
  const store: {
    servers: McpServer[];
    statuses: Map<string, McpServerStatus>;
    isLoading: boolean;
    addError: string | null;
    updateError: string | null;
  } = {
    servers: [],
    statuses: new Map(),
    isLoading: false,
    addError: null,
    updateError: null,
  };
  return {
    mockLoadServers: vi.fn(),
    mockSetEnabled: vi.fn(),
    mockSetAllowAttachments: vi.fn(),
    mockRemoveServer: vi.fn(),
    mockClearAddError: vi.fn(),
    mockAddServer: vi.fn().mockResolvedValue(undefined),
    mockConnectServer: vi.fn().mockResolvedValue(undefined),
    mockClearUpdateError: vi.fn(),
    storeRef: { current: store },
  };
});

vi.mock('../stores/mcpStore', () => ({
  useMcpStore: (selector?: (s: unknown) => unknown) => {
    const state = {
      ...storeRef.current,
      loadServers: mockLoadServers,
      setEnabled: mockSetEnabled,
      setAllowAttachments: mockSetAllowAttachments,
      removeServer: mockRemoveServer,
      clearAddError: mockClearAddError,
      addServer: mockAddServer,
      connectServer: mockConnectServer,
      clearUpdateError: mockClearUpdateError,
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
    addError: null,
    updateError: null,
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

  it('attachment access can be withdrawn from one server without disabling it', () => {
    resetStore({ servers: [serverA] });
    render(<McpServersSection />);
    // The server stays connected and its tools stay available to the model;
    // it just stops taking part in the pre-send file pass.
    fireEvent.click(screen.getByLabelText('Attachments for Alpha'));
    expect(mockSetAllowAttachments).toHaveBeenCalledWith('a', false);
    expect(mockSetEnabled).not.toHaveBeenCalled();
  });

  it('attachment access is on unless the server says otherwise', () => {
    resetStore({ servers: [serverA, { ...serverB, enabled: true, allowAttachments: false }] });
    render(<McpServersSection />);
    expect(screen.getByLabelText('Attachments for Alpha')).toBeChecked();
    expect(screen.getByLabelText('Attachments for Beta')).not.toBeChecked();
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

  it('shows a snackbar with the add error and clears it on close', () => {
    resetStore({ addError: 'Duplicate server name' });
    render(<McpServersSection />);
    expect(screen.getByText('Duplicate server name')).toBeInTheDocument();
    // Alert close button (MUI filled Alert renders an X)
    const alert = screen.getByText('Duplicate server name').closest('.MuiAlert-root');
    expect(alert).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(mockClearAddError).toHaveBeenCalled();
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

    it('shows the update-error snackbar and hides it once cleared', () => {
      resetStore({ updateError: 'Failed to update MCP server: boom' });
      const { rerender } = render(<McpServersSection />);
      expect(
        screen.getByText('Failed to update MCP server: boom'),
      ).toBeInTheDocument();
      resetStore({});
      rerender(<McpServersSection />);
      expect(
        screen.queryByText('Failed to update MCP server: boom'),
      ).not.toBeInTheDocument();
    });

    it('closing the update-error snackbar calls clearUpdateError', () => {
      resetStore({ updateError: 'Failed to update MCP server: boom' });
      render(<McpServersSection />);
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(mockClearUpdateError).toHaveBeenCalled();
    });
  describe('settings section + credential badges', () => {
    it('renders the MCP Servers section card with the Add Server action', () => {
      render(<McpServersSection />);
      expect(screen.getByTestId('settings-section-mcp-servers')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add Server' })).toBeInTheDocument();
    });

    it('shows an env badge with the variable count for a stdio server with env', () => {
      const withEnv: McpServer = { ...serverA, env: { A: '1', B: '2' } };
      resetStore({ servers: [withEnv] });
      render(<McpServersSection />);
      expect(screen.getByTestId('mcp-env-badge-a')).toHaveTextContent('env: 2');
    });

    it('shows no env badge without env or with an empty env object', () => {
      resetStore({ servers: [serverA, { ...serverA, id: 'c', name: 'Gamma', env: {} }] });
      render(<McpServersSection />);
      expect(screen.queryByTestId('mcp-env-badge-a')).toBeNull();
      expect(screen.queryByTestId('mcp-env-badge-c')).toBeNull();
    });

    it('shows an API key badge for an http server with an apiKey', () => {
      const withKey: McpServer = { ...serverB, apiKey: 'sk-x' };
      resetStore({ servers: [withKey] });
      render(<McpServersSection />);
      expect(screen.getByTestId('mcp-apikey-badge-b')).toHaveTextContent('API key');
    });

    it('shows no API key badge without an apiKey', () => {
      resetStore({ servers: [serverB] });
      render(<McpServersSection />);
      expect(screen.queryByTestId('mcp-apikey-badge-b')).toBeNull();
    });
  });

});

});
