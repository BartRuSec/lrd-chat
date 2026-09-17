import React, { useState } from 'react';
import {
  Box,
  List,
  ListItem,
  ListItemText,
  Typography,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Divider,
  Alert,
  Snackbar,
  InputAdornment,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import SearchIcon from '@mui/icons-material/Search';
import { useSessions } from '../../hooks/useSessions';
import { useChatStore } from '../../stores/chatStore';
import { useSessionStore } from '../../stores/sessionStore';
import { nextNewChatNumber } from '../../utils/naming';
import SessionRow from '../molecules/SessionRow';

/**
 * Session list: New-chat button, search field, "Recent" list (one `SessionRow`
 * per session) and the rename/delete confirmation dialogs. Per-row hover,
 * marquee title and badges live in `molecules/SessionRow` (+ atoms).
 */
const Sidebar: React.FC = () => {
  const { sessions, activeSessionId, createSession, deleteSession, renameSession, switchSession, isSessionGenerating, isBackgroundGenerating, hasPendingResponse } = useSessions();
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' }>({
    open: false,
    message: '',
    severity: 'success',
  });

  const handleNewChat = async () => {
    try {
      const electron = window.electron;
      if (!electron) {
        throw new Error('Electron API not available');
      }
      const nextNumber = nextNewChatNumber(useSessionStore.getState().sessions);
      const session = await createSession('New Chat', '', '', nextNumber); // persisted as `New Chat #${nextNumber}`
      switchSession(session.id);
      setSnackbar({ open: true, message: 'New chat created', severity: 'success' });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to create chat';
      setSnackbar({ open: true, message, severity: 'error' });
    }
  };

  const handleRename = (id: string, currentName: string) => {
    setEditingSession(id);
    setNewName(currentName);
    setRenameDialogOpen(true);
  };

  const handleRenameSubmit = () => {
    if (editingSession && newName.trim()) {
      renameSession(editingSession, newName.trim());
      setSnackbar({ open: true, message: 'Chat renamed', severity: 'success' });
    }
    setRenameDialogOpen(false);
    setEditingSession(null);
  };

  const handleDelete = (id: string) => {
    setEditingSession(id);
    setDeleteDialogOpen(true);
  };

  const handleDeleteConfirm = async () => {
    if (editingSession) {
      try {
        const sessionStore = useSessionStore.getState();
        const wasActive = sessionStore.activeSessionId === editingSession;

        await deleteSession(editingSession);
        if (wasActive) {
          useChatStore.getState().clearChat();
        }
        setSnackbar({ open: true, message: 'Chat deleted', severity: 'success' });
      } catch {
        setSnackbar({ open: true, message: 'Failed to delete chat', severity: 'error' });
      } finally {
        setDeleteDialogOpen(false);
        setEditingSession(null);
      }
    }
  };

  const handleSessionClick = (id: string) => {
    switchSession(id);
  };

  const normalizedSearchQuery = searchQuery.trim().toLocaleLowerCase();
  const filteredSessions = normalizedSearchQuery
    ? sessions.filter((session) => session.name.toLocaleLowerCase().includes(normalizedSearchQuery))
    : sessions;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }}>
      <Box sx={{ px: 1.5, pt: 1.5, pb: 1 }}>
        <Button
          fullWidth
          variant="contained"
          onClick={handleNewChat}
          startIcon={<AddIcon fontSize="small" />}
          aria-label="New chat"
          sx={{ justifyContent: 'flex-start', mb: 1.25 }}
        >
          New chat
        </Button>
        <TextField
          fullWidth
          size="small"
          placeholder="Search chats..."
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          inputProps={{ 'aria-label': 'Search chats' }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
          }}
          sx={{ '& .MuiInputBase-input': { py: 0.75 } }}
        />
      </Box>

      <Divider />

      <Typography
        variant="overline"
        sx={{ px: 1.5, pt: 1.25, color: 'text.secondary', letterSpacing: '0.12em' }}
      >
        Recent
      </Typography>

      <List sx={{ flexGrow: 1, overflow: 'auto', px: 0.5, pt: 0.5 }}>
        {filteredSessions.length === 0 && (
          <ListItem>
            <ListItemText
              primaryTypographyProps={{ color: 'text.secondary', variant: 'body2' }}
              secondaryTypographyProps={{ color: 'text.secondary', variant: 'body2' }}
              primary={searchQuery ? 'No chats found' : 'No chats yet'}
              secondary={searchQuery ? 'Try a different search' : 'Create a new chat to get started'}
            />
          </ListItem>
        )}

        {filteredSessions.map((session) => (
          <SessionRow
            key={session.id}
            session={session}
            isActive={session.id === activeSessionId}
            isGenerating={isSessionGenerating(session.id) && session.id === activeSessionId}
            isBackgroundGenerating={isBackgroundGenerating(session.id)}
            hasPendingResponse={hasPendingResponse(session.id)}
            onSelect={handleSessionClick}
            onRename={handleRename}
            onDelete={handleDelete}
          />
        ))}
      </List>

      <Dialog open={renameDialogOpen} onClose={() => setRenameDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Rename Chat</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            label="Chat name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRenameDialogOpen(false)}>Cancel</Button>
          <Button onClick={handleRenameSubmit} variant="contained">Save</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={deleteDialogOpen} onClose={() => setDeleteDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Delete Chat</DialogTitle>
        <DialogContent>
          <Typography>Are you sure you want to delete this chat? This action cannot be undone.</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteDialogOpen(false)}>Cancel</Button>
          <Button onClick={handleDeleteConfirm} variant="contained" color="error">Delete</Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={snackbar.open}
        autoHideDuration={3000}
        onClose={() => setSnackbar((prev) => ({ ...prev, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          severity={snackbar.severity}
          onClose={() => setSnackbar((prev) => ({ ...prev, open: false }))}
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default Sidebar;
