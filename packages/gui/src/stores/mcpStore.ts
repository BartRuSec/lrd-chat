import { create } from 'zustand';
import { MCP_SETTLE_POLL_CAP_MS, MCP_SETTLE_POLL_INTERVAL_MS } from '@lrdchat/constants';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types';
import { useUiStore } from './uiStore';

/**
 * MCP server management state. Deliberately NOT persisted — the settings
 * store (main process) is the source of truth, loaded on mount. All actions
 * null-guard `window.electron` (unit tests / non-Electron contexts).
 *
 * Live status: the main-process manager's statuses are only observable via
 * `mcp:status`, so while any status is `connecting` we poll on a bounded
 * interval (`refreshUntilSettled`, single-flight, wired into `loadServers`)
 * — this is what turns a stuck yellow dot into green/error without a new
 * push channel.
 */
interface McpState {
  servers: McpServer[];
  statuses: Map<string, McpServerStatus>;
  isLoading: boolean;
  /** Internal single-flight flag for `refreshUntilSettled` — no component reads it. */
  polling: boolean;
  loadServers: () => Promise<void>;
  /** Resolves to whether the write succeeded; failures raise a toast. */
  addServer: (input: NewMcpServerInput) => Promise<boolean>;
  /** Resolves to whether the write succeeded; failures raise a toast. */
  updateServer: (id: string, input: NewMcpServerInput) => Promise<boolean>;
  removeServer: (id: string) => Promise<void>;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  connectServer: (id: string) => Promise<void>;
  refreshStatus: () => Promise<void>;
  applyStatus: (status: McpServerStatus) => void;
  refreshUntilSettled: () => Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const useMcpStore = create<McpState>()((set, get) => ({
  servers: [],
  statuses: new Map(),
  isLoading: false,
  polling: false,

  loadServers: async (): Promise<void> => {
    const electron = window.electron;
    if (!electron) return;
    set({ isLoading: true });
    try {
      const [servers, statuses] = await Promise.all([electron.mcpList(), electron.mcpStatus()]);
      set({ servers, statuses: new Map(statuses.map((s) => [s.serverId, s])) });
    } catch (e) {
      console.error('Failed to load MCP servers:', e);
    } finally {
      set({ isLoading: false });
    }
    // Every action that reloads inherits the settle-poll: a `connecting`
    // status (yellow dot) keeps refreshing until it settles or the cap.
    await get().refreshUntilSettled();
  },

  // Both return whether the write succeeded: the dialog needs to know
  // whether to close, and the message itself goes to the shared toast queue
  // rather than a store field the section has to render and clear.
  addServer: async (input: NewMcpServerInput): Promise<boolean> => {
    const electron = window.electron;
    if (!electron) return false;
    try {
      await electron.mcpAdd(input);
      await get().loadServers();
      return true;
    } catch (e) {
      useUiStore.getState().showToast({ severity: 'error', message: e instanceof Error ? e.message : String(e) });
      return false;
    }
  },

  updateServer: async (id: string, input: NewMcpServerInput): Promise<boolean> => {
    const electron = window.electron;
    if (!electron) return false;
    try {
      await electron.mcpUpdate(id, input);
      await get().loadServers();
      return true;
    } catch (e) {
      useUiStore.getState().showToast({ severity: 'error', message: e instanceof Error ? e.message : String(e) });
      return false;
    }
  },

  removeServer: async (id: string): Promise<void> => {
    const electron = window.electron;
    if (!electron) return;
    try {
      await electron.mcpDelete(id);
      await get().loadServers();
    } catch (e) {
      console.error('Failed to delete MCP server:', e);
    }
  },

  setEnabled: async (id: string, enabled: boolean): Promise<void> => {
    const electron = window.electron;
    if (!electron) return;
    try {
      await electron.mcpSetEnabled(id, enabled);
      await get().loadServers();
    } catch (e) {
      console.error('Failed to toggle MCP server:', e);
    }
  },

  connectServer: async (id: string): Promise<void> => {
    const electron = window.electron;
    if (!electron) return;
    try {
      await electron.mcpConnect(id);
      await get().loadServers();
    } catch (e) {
      console.error('Failed to connect MCP server:', e);
    }
  },

  refreshStatus: async (): Promise<void> => {
    const electron = window.electron;
    if (!electron) return;
    try {
      const statuses = await electron.mcpStatus();
      set({ statuses: new Map(statuses.map((s) => [s.serverId, s])) });
    } catch (e) {
      console.error('Failed to refresh MCP server statuses:', e);
    }
  },

  applyStatus: (status: McpServerStatus): void => {
    const statuses = new Map(get().statuses);
    statuses.set(status.serverId, status);
    set({ statuses });
  },

  refreshUntilSettled: async (): Promise<void> => {
    if (get().polling) return; // single-flight: concurrent callers no-op
    set({ polling: true });
    const started = Date.now();
    try {
      while (Date.now() - started < MCP_SETTLE_POLL_CAP_MS) {
        if (![...get().statuses.values()].some((s) => s.status === 'connecting')) return;
        await sleep(MCP_SETTLE_POLL_INTERVAL_MS);
        await get().refreshStatus();
      }
    } finally {
      set({ polling: false });
    }
  },

}));
