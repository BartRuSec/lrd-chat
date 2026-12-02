import { useCallback, useEffect, useState } from 'react';
import type { McpServerView, McpServerStatus, NewMcpServerInput } from '../types';
import { useUiStore } from '../stores/uiStore';
import { eventsChannel, subscribeDataChanged } from '../utils/eventsChannel';

/**
 * MCP server data the main process owns. Each mounted `useMcp` keeps plain
 * component state: fetch `{ servers, statuses }` on mount (one round trip
 * each over `mcp:list` / `mcp:status`), re-fetch on the main process's
 * `data:changed` broadcast (domain `mcp`). The broadcast fires on every
 * persisted write AND on every status transition in the main-process manager
 * (including background ones that settle long after the invoke returned) — a
 * stuck yellow dot resolves when the manager's connect settles. The actions
 * are plain awaited `mcp:*` invokes that patch nothing locally.
 */

interface McpData {
  servers: McpServerView[];
  statuses: Map<string, McpServerStatus>;
}

const fetchMcpData = async (): Promise<McpData> => {
  const channel = eventsChannel();
  const [servers, statuses] = await Promise.all([channel.mcpList(), channel.mcpStatus()]);
  return { servers, statuses: new Map(statuses.map((s) => [s.serverId, s])) };
};

/** Resolves to whether the write succeeded; failures raise a toast. */
const addServer = async (input: NewMcpServerInput): Promise<boolean> => {
  try {
    await eventsChannel().mcpAdd(input);
    return true;
  } catch (e) {
    useUiStore.getState().showToast({ severity: 'error', message: e instanceof Error ? e.message : String(e) });
    return false;
  }
};

/** Resolves to whether the write succeeded; failures raise a toast. */
const updateServer = async (id: string, input: NewMcpServerInput): Promise<boolean> => {
  try {
    await eventsChannel().mcpUpdate(id, input);
    return true;
  } catch (e) {
    useUiStore.getState().showToast({ severity: 'error', message: e instanceof Error ? e.message : String(e) });
    return false;
  }
};

const removeServer = async (id: string): Promise<void> => {
  try {
    await eventsChannel().mcpDelete(id);
  } catch (e) {
    console.error('Failed to delete MCP server:', e);
  }
};

/** Persists a new server order; failures raise a toast (the broadcast re-syncs the list either way). */
const reorderServers = async (orderedIds: string[]): Promise<void> => {
  try {
    await eventsChannel().mcpReorder(orderedIds);
  } catch (e) {
    useUiStore.getState().showToast({ severity: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};

const setEnabled = async (id: string, enabled: boolean): Promise<void> => {
  try {
    await eventsChannel().mcpSetEnabled(id, enabled);
  } catch (e) {
    console.error('Failed to toggle MCP server:', e);
  }
};

const connectServer = async (id: string): Promise<void> => {
  try {
    await eventsChannel().mcpConnect(id);
  } catch (e) {
    console.error('Failed to connect MCP server:', e);
  }
};

/**
 * Lists a server's tools for the dialog's Tools tab (works for disabled
 * servers too). A failed call resolves to an `error` status carrying the
 * message, so the tab renders every failure the same way.
 */
const listTools = async (id: string): Promise<McpServerStatus> => {
  try {
    return await eventsChannel().mcpListTools(id);
  } catch (e) {
    console.error('Failed to list MCP tools:', e);
    return { serverId: id, status: 'error', error: e instanceof Error ? e.message : String(e) };
  }
};

/** Certificate actions resolve to whether they succeeded; failures raise a toast. */
const runCertAction = async (action: () => Promise<unknown>): Promise<boolean> => {
  try {
    await action();
    return true;
  } catch (e) {
    useUiStore.getState().showToast({ severity: 'error', message: e instanceof Error ? e.message : String(e) });
    return false;
  }
};

const acceptCert = (id: string, fingerprint: string): Promise<boolean> =>
  runCertAction(() => eventsChannel().mcpAcceptCert(id, fingerprint));
const rejectCert = (id: string): Promise<boolean> => runCertAction(() => eventsChannel().mcpRejectCert(id));
const trustCert = (id: string): Promise<boolean> => runCertAction(() => eventsChannel().mcpTrustCert(id));

/** Imports servers from a JSON document. Throws — the caller toasts. */
const importServers = async (contents: string): Promise<void> => {
  await eventsChannel().mcpImport(contents);
};

export const useMcp = () => {
  const [data, setData] = useState<McpData | null>(null);
  const [loaded, setLoaded] = useState(false);

  const loadServers = useCallback((): Promise<void> =>
    fetchMcpData()
      .then((data) => setData(data))
      .catch((e: unknown) => console.error('Failed to load MCP servers from main process:', e))
      .then(() => setLoaded(true)), []);

  useEffect(() => {
    void loadServers();
    return subscribeDataChanged((payload) => {
      if (payload.domain === 'mcp') void loadServers();
    });
  }, [loadServers]);

  return {
    servers: data?.servers ?? [],
    /** `null` until the first response lands — rows fall back to `disconnected`. */
    statuses: data?.statuses ?? null,
    isLoading: !loaded,
    loadServers,
    addServer,
    updateServer,
    removeServer,
    reorderServers,
    setEnabled,
    connectServer,
    listTools,
    acceptCert,
    rejectCert,
    trustCert,
    importServers,
  };
};
