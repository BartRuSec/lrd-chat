import { create } from 'zustand';
import type { McpServer, McpServerStatus, NewMcpServerInput } from '../types';

/**
 * MCP server management state. Deliberately NOT persisted — SQLite (the
 * `mcp_servers` table) is the source of truth, loaded on mount. All actions
 * null-guard `window.electron` (unit tests / non-Electron contexts).
 */
interface McpState {
  servers: McpServer[];
  statuses: Map<string, McpServerStatus>;
  isLoading: boolean;
  addError: string | null;
  loadServers: () => Promise<void>;
  addServer: (input: NewMcpServerInput) => Promise<void>;
  removeServer: (id: string) => Promise<void>;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  refreshStatus: () => Promise<void>;
  applyStatus: (status: McpServerStatus) => void;
  clearAddError: () => void;
}

export const useMcpStore = create<McpState>()((set, get) => ({
  servers: [],
  statuses: new Map(),
  isLoading: false,
  addError: null,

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

  clearAddError: (): void => {
    set({ addError: null });
  },
}));
