import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import McpServersSection from './McpServersSection';
import type { McpServer, McpServerStatus } from '../types';

const {
  mockLoadServers,
  mockSetEnabled,
  mockRemoveServer,
  mockClearAddError,
  mockAddServer,
  storeRef,
} = vi.hoisted(() => {
  const store: {
    servers: McpServer[];
    statuses: Map<string, McpServerStatus>;
    isLoading: boolean;
    addError: string | null;
  } = { servers: [], statuses: new Map(), isLoading: false, addError: null };
  return {
    mockLoadServers: vi.fn(),
    mockSetEnabled: vi.fn(),
    mockRemoveServer: vi.fn(),
    mockClearAddError: vi.fn(),
    mockAddServer: vi.fn().mockResolvedValue(undefined),
    storeRef: { current: store },
  };
});

vi.mock('../stores/mcpStore', () => ({
  useMcpStore: (selector?: (s: unknown) => unknown) => {
    const state = {
      ...storeRef.current,
      loadServers: mockLoadServers,
      setEnabled: mockSetEnabled,
      removeServer: mockRemoveServer,
      clearAddError: mockClearAddError,
      addServer: mockAddServer,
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

const resetStore = (partial: Partial<typeof storeRef.current> = {}) => {
  storeRef.current = {
    servers: [],
    statuses: new Map(),
    isLoading: false,
    addError: null,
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
    // switch states
    const switches = screen.getAllByRole('checkbox');
    expect(switches[0]).toBeChecked();
    expect(switches[1]).not.toBeChecked();
  });

  it('toggling the switch calls setEnabled with the server id and new state', async () => {
    resetStore({ servers: [serverA] });
    render(<McpServersSection />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(mockSetEnabled).toHaveBeenCalledWith('a', false);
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
});
