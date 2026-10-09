import React from 'react';
import type { McpServerView } from '../../types';
import McpServerForm from './McpServerForm';

interface AddMcpDialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * `null`/absent → add mode; a server record → edit mode (fields prefilled
   * from the record; Save persists via `mcpUpdate` and re-connects).
   */
  server?: McpServerView | null;
}

/**
 * Add/edit MCP server dialog — a thin keyed-remount wrapper around
 * `McpServerForm` (the form body). Reopening for a different server (or
 * add ↔ edit) changes the `key`, which resets the form to that mode's
 * defaults without an effect. The `server` prop is only the click-time
 * prefill snapshot — on save, `enabled`/`headers` are re-read from the
 * live store row inside `McpServerForm`.
 */
const AddMcpDialog: React.FC<AddMcpDialogProps> = ({ open, onClose, server = null }) => {
  if (!open) return null;
  return <McpServerForm key={server?.id ?? 'add'} onClose={onClose} server={server} />;
};

export default AddMcpDialog;
