import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import McpServersSection from './McpServersSection';
import type { McpServerView, McpServerStatus } from '../../types';
import { setEventsChannel, emitDataChanged } from '../../test/eventsChannel';

const { mockShowToast, mockMcpList, mockMcpStatus, mockMcpSetEnabled, mockMcpDelete, mockMcpConnect, mockMcpReorder } = vi.hoisted(() => ({
  mockShowToast: vi.fn(),
  mockMcpList: vi.fn().mockResolvedValue([]),
  mockMcpStatus: vi.fn().mockResolvedValue([]),
  mockMcpSetEnabled: vi.fn().mockResolvedValue(undefined),
  mockMcpDelete: vi.fn().mockResolvedValue(undefined),
  mockMcpConnect: vi.fn().mockResolvedValue(undefined),
  mockMcpReorder: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../stores/uiStore', () => ({
  useUiStore: (selector?: (s: unknown) => unknown) => {
    const state = { showToast: mockShowToast };
    return selector ? selector(state) : state;
  },
}));

// The REAL `useMcp` hook — only the channel and the toast are mocked. Data is
// "seeded" by pointing `mcp:list` / `mcp:status` at it (the mount fetch picks
// it up); a `data:changed` broadcast (simulated with `emitDataChanged`) re-reads.
const baselineChannel = {
  mcpList: mockMcpList,
  mcpStatus: mockMcpStatus,
  mcpSetEnabled: mockMcpSetEnabled,
  mcpDelete: mockMcpDelete,
  mcpConnect: mockMcpConnect,
  mcpReorder: mockMcpReorder,
};
setEventsChannel(baselineChannel);

const serverA: McpServerView = {
  id: 'a',
  name: 'Alpha',
  type: 'stdio',
  command: 'node a.js',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
};

const serverB: McpServerView = {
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

const flushPromises = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const seed = (partial: { servers?: McpServerView[]; statuses?: Map<string, McpServerStatus> } = {}): void => {
  mockMcpList.mockResolvedValue(partial.servers ?? []);
  mockMcpStatus.mockResolvedValue([...(partial.statuses ?? new Map()).values()]);
};

/** Renders the section and lets the hook's mount fetch (mcp:list + mcp:status) settle. */
const renderSection = async () => {
  const view = render(<McpServersSection />);
  await act(async () => {
    await flushPromises();
  });
  return view;
};

describe('McpServersSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Tests may swap the channel (export/import) — restore the full surface.
    setEventsChannel(baselineChannel);
  });

  it('loads servers on mount', async () => {
    await renderSection();;
    await vi.waitFor(() => {
      expect(mockMcpList).toHaveBeenCalled();
      expect(mockMcpStatus).toHaveBeenCalled();
    });
  });

  it('shows the empty state when no servers are configured', async () => {
    seed();
    await renderSection();;
    expect(screen.getByText('No MCP servers configured')).toBeInTheDocument();
  });

  it('renders each server with name, type chip and enabled switch state', async () => {
    seed({
      servers: [serverA, serverB],
      statuses: new Map([['a', { serverId: 'a', status: 'connected' }]]),
    });
    await renderSection();;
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

  it('toggling the switch calls mcpSetEnabled with the server id and new state', async () => {
    seed({ servers: [serverA] });
    await renderSection();;
    fireEvent.click(screen.getByLabelText('Enable Alpha'));
    expect(mockMcpSetEnabled).toHaveBeenCalledWith('a', false);
  });

  it('badges only a server barred from reading attachments', async () => {
    seed({ servers: [serverA, { ...serverB, allowAttachments: false }] });
    await renderSection();;
    // The default is on, so the badge marks the exception, not the rule.
    expect(screen.queryByTestId('mcp-nofiles-badge-a')).toBeNull();
    expect(screen.getByTestId('mcp-nofiles-badge-b')).toBeInTheDocument();
  });

  it('the delete button calls mcpDelete with the server id', async () => {
    seed({ servers: [serverA] });
    await renderSection();;
    fireEvent.click(screen.getByRole('button', { name: 'Delete Alpha' }));
    expect(mockMcpDelete).toHaveBeenCalledWith('a');
  });

  it('opens the add dialog from the Add Server button', async () => {
    seed();
    await renderSection();;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add Server' }));
    });
    expect(screen.getByText('Add MCP Server')).toBeInTheDocument();
  });

  describe('export all servers', () => {
    it('the export button is disabled when there are no servers', async () => {
      seed();
      await renderSection();;
      expect(screen.getByRole('button', { name: 'Export MCP servers' })).toBeDisabled();
    });

    it('the export button is enabled when there is at least one server', async () => {
      seed({ servers: [serverA] });
      await renderSection();;
      expect(screen.getByRole('button', { name: 'Export MCP servers' })).not.toBeDisabled();
    });

    it('clicking export calls mcpExport then saveTextFile with the returned JSON', async () => {
      const exportJson = JSON.stringify({ mcpServers: { Alpha: { command: 'node a.js' }, Beta: { url: 'http://beta/mcp' } } });
      const mcpExport = vi.fn().mockResolvedValue(exportJson);
      const saveTextFile = vi.fn().mockResolvedValue(true);
      setEventsChannel({ mcpExport, saveTextFile, mcpList: mockMcpList, mcpStatus: mockMcpStatus });
      seed({ servers: [serverA, serverB] });
      await renderSection();

      fireEvent.click(screen.getByRole('button', { name: 'Export MCP servers' }));

      await vi.waitFor(() => expect(saveTextFile).toHaveBeenCalledTimes(1));
      expect(mcpExport).toHaveBeenCalledTimes(1);
      const [json, suggestedName] = saveTextFile.mock.calls[0] as [string, string];
      expect(json).toBe(exportJson);
      expect(suggestedName).toBe('mcp-servers.json');
    });
  });

  describe('import servers', () => {
    it('the import button is enabled even with no servers configured', async () => {
      seed();
      await renderSection();;
      expect(screen.getByRole('button', { name: 'Import MCP servers' })).not.toBeDisabled();
    });

    it('clicking import picks a file and imports its contents; the broadcast refresh brings the servers in', async () => {
      const openTextFile = vi
        .fn()
        .mockResolvedValue({ path: '/tmp/mcp-servers.json', contents: '{ "mcpServers": {} }' });
      const mcpImport = vi.fn().mockResolvedValue(undefined);
      setEventsChannel({
        openTextFile,
        mcpImport,
        mcpList: mockMcpList,
        mcpStatus: mockMcpStatus,
      });
      seed();
      await renderSection();;
      expect(screen.getByText('No MCP servers configured')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Import MCP servers' }));

      await vi.waitFor(() => expect(mcpImport).toHaveBeenCalledTimes(1));
      expect(mcpImport).toHaveBeenCalledWith('{ "mcpServers": {} }');
      expect(mockShowToast).not.toHaveBeenCalled();

      // The main process's `data:changed` broadcast re-reads — the imported
      // server appears without an explicit reload in the invoke response.
      mockMcpList.mockResolvedValueOnce([serverA]);
      await act(async () => {
        emitDataChanged({ domain: 'mcp' });
        await flushPromises();
      });
      expect(screen.getByText('Alpha')).toBeInTheDocument();
    });

    it('a cancelled file pick imports nothing', async () => {
      const openTextFile = vi.fn().mockResolvedValue(null);
      const mcpImport = vi.fn();
      setEventsChannel({ openTextFile, mcpImport, mcpList: mockMcpList, mcpStatus: mockMcpStatus });
      seed();
      await renderSection();;

      fireEvent.click(screen.getByRole('button', { name: 'Import MCP servers' }));

      await vi.waitFor(() => expect(openTextFile).toHaveBeenCalledTimes(1));
      expect(mcpImport).not.toHaveBeenCalled();
    });

    it('a failed import toasts the error', async () => {
      const openTextFile = vi
        .fn()
        .mockResolvedValue({ path: '/tmp/bad.json', contents: '{ not json' });
      const mcpImport = vi.fn().mockRejectedValue(new Error('Failed to import MCP servers: Invalid JSON'));
      setEventsChannel({ openTextFile, mcpImport, mcpList: mockMcpList, mcpStatus: mockMcpStatus });
      seed();
      await renderSection();;

      fireEvent.click(screen.getByRole('button', { name: 'Import MCP servers' }));

      await vi.waitFor(() =>
        expect(mockShowToast).toHaveBeenCalledWith({
          severity: 'error',
          message: 'Failed to import MCP servers: Invalid JSON',
        }),
      );
    });
  });

  describe('edit + retry', () => {
    it('renders an edit icon per server with aria-label "Edit <name>"', async () => {
      seed({ servers: [serverA, serverB] });
      await renderSection();;
      expect(screen.getByRole('button', { name: 'Edit Alpha' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit Beta' })).toBeInTheDocument();
    });

    it('clicking the edit icon opens the dialog in edit mode (prefilled title)', async () => {
      seed({ servers: [serverA] });
      await renderSection();;
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Edit Alpha' }));
      });
      expect(screen.getByText('Edit MCP Server')).toBeInTheDocument();
      // The prefilled Name field carries the server's value (dialog remounts
      // with state initialized from the server prop).
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Alpha');
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    });

    it('edit / delete (and retry, when in error) aria-labels resolve uniquely in one render', async () => {
      seed({
        servers: [serverA],
        statuses: new Map([['a', errorStatus]]),
      });
      await renderSection();;
      expect(screen.getByRole('button', { name: 'Delete Alpha' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit Alpha' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Retry Alpha' })).toBeInTheDocument();
    });

    it('renders the retry icon only for error status (not connected/disconnected/connecting)', async () => {
      const renderRow = async (status: McpServerStatus) => {
        seed({ servers: [serverA], statuses: new Map([['a', status]]) });
        const view = await renderSection();
        expect(screen.queryByRole('button', { name: 'Retry Alpha' })).toBeNull();
        view.unmount();
      };
      await renderRow({ serverId: 'a', status: 'connected' });
      await renderRow({ serverId: 'a', status: 'disconnected' });
      await renderRow({ serverId: 'a', status: 'connecting' });

      // and it IS rendered for error
      seed({ servers: [serverA], statuses: new Map([['a', errorStatus]]) });
      await renderSection();
      expect(screen.getByRole('button', { name: 'Retry Alpha' })).toBeInTheDocument();
    });

    it('clicking retry calls mcpConnect with the server id', async () => {
      seed({ servers: [serverA], statuses: new Map([['a', errorStatus]]) });
      await renderSection();;
      fireEvent.click(screen.getByRole('button', { name: 'Retry Alpha' }));
      expect(mockMcpConnect).toHaveBeenCalledWith('a');
    });

    it('shows the error in the retry tooltip (no inline caption) and data-status="error" dot for error status', async () => {
      seed({ servers: [serverA], statuses: new Map([['a', errorStatus]]) });
      await renderSection();;
      expect(screen.queryByTestId('mcp-error-caption')).not.toBeInTheDocument();
      fireEvent.mouseOver(screen.getByRole('button', { name: 'Retry Alpha' }));
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Command not found: mcp-wrapper');
      expect(screen.getByTestId('mcp-status-dot-a')).toHaveAttribute('data-status', 'error');
    });

    it('renders no error caption for connected or disconnected rows', async () => {
      seed({
        servers: [serverA, serverB],
        statuses: new Map([['a', { serverId: 'a', status: 'connected' }]]),
      });
      await renderSection();;
      expect(screen.queryByTestId('mcp-error-caption')).not.toBeInTheDocument();
      expect(screen.getByTestId('mcp-status-dot-a')).toHaveAttribute('data-status', 'connected');
      expect(screen.getByTestId('mcp-status-dot-b')).toHaveAttribute('data-status', 'disconnected');
    });

    // Add/update failures are raised as toasts by the useMcp actions
    // (covered in useMcp.test.ts) and rendered by ToastHost — this
    // section no longer owns a Snackbar of its own.

    describe('settings section', () => {
      it('renders the MCP Servers section card with the Add Server action', async () => {
        seed();
        await renderSection();;
        expect(screen.getByTestId('settings-section-mcp-servers')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add Server' })).toBeInTheDocument();
      });
    });
  });
  describe('drag reorder', () => {
    // jsdom has no layout: every rect is 0x0 and clientY 0, so the drop edge is always 'bottom'.
    const dt = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };

    it('dropping a row on the bottom half of another calls mcpReorder with the new order', async () => {
      seed({ servers: [serverA, serverB] });
      await renderSection();
      fireEvent.dragStart(screen.getByTestId('mcp-row-a'), { dataTransfer: dt });
      fireEvent.dragOver(screen.getByTestId('mcp-row-b'), { dataTransfer: dt, clientY: 0 });
      fireEvent.drop(screen.getByTestId('mcp-row-b'), { dataTransfer: dt, clientY: 0 });
      expect(mockMcpReorder).toHaveBeenCalledWith(['b', 'a']);
    });

    it('dropping a row on itself does nothing', async () => {
      seed({ servers: [serverA, serverB] });
      await renderSection();
      fireEvent.dragStart(screen.getByTestId('mcp-row-a'), { dataTransfer: dt });
      fireEvent.drop(screen.getByTestId('mcp-row-a'), { dataTransfer: dt });
      expect(mockMcpReorder).not.toHaveBeenCalled();
    });
  });
});
