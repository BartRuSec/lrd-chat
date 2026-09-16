import { create } from 'zustand';
import { MCP_SETTLE_POLL_CAP_MS, MCP_SETTLE_POLL_INTERVAL_MS } from '@lrdchat/constants';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types';

/**
 * MCP server management state. Deliberately NOT persisted — SQLite (the
 * `mcp_servers` table) is the source of truth, loaded on mount. All actions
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
  addError: string | null;
  /** Last `mcpUpdate` failure (snackbar); null when none. */
  updateError: string | null;
  /** Internal single-flight flag for `refreshUntilSettled` — no component reads it. */
  polling: boolean;
  loadServers: () => Promise<void>;
  addServer: (input: NewMcpServerInput) => Promise<void>;
  updateServer: (id: string, input: NewMcpServerInput) => Promise<void>;
  removeServer: (id: string) => Promise<void>;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  setAllowAttachments: (id: string, allow: boolean) => Promise<void>;
  connectServer: (id: string) => Promise<void>;
  refreshStatus: () => Promise<void>;
  applyStatus: (status: McpServerStatus) => void;
  refreshUntilSettled: () => Promise<void>;
  clearAddError: () => void;
  clearUpdateError: () => void;
}

const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const useMcpStore = create<McpState>()((set, get) => ({
  servers: [],
  statuses: new Map(),
  isLoading: false,
  addError: null,
  updateError: null,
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

  addServer: async (input: NewMcpServerInput): Promise<void> => {
    const electron = window.electron;
    if (!electron) return;
    try {
      await electron.mcpAdd(input);
      await get().loadServers();
      set({ addError: null });
    } catch (e) {
      set({ addError: e instanceof Error ? e.message : String(e) });
    }
  },

  updateServer: async (id: string, input: NewMcpServerInput): Promise<void> => {
    const electron = window.electron;
    if (!electron) return;
    try {
      await electron.mcpUpdate(id, input);
      await get().loadServers();
    } catch (e) {
      set({ updateError: e instanceof Error ? e.message : String(e) });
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

  setAllowAttachments: async (id: string, allow: boolean): Promise<void> => {
    const electron = window.electron;
    if (!electron) return;
    try {
      await electron.mcpSetAllowAttachments(id, allow);
      await get().loadServers();
    } catch (e) {
      console.error('Failed to set MCP attachment access:', e);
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

  clearAddError: (): void => {
    set({ addError: null });
  },

  clearUpdateError: (): void => {
    set({ updateError: null });
  },
}));
