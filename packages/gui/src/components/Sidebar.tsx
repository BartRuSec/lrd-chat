import React, { useState, useEffect, useRef } from 'react';
import {
  Box,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
  IconButton,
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
  Menu,
  MenuItem,
  InputAdornment,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import ChatIcon from '@mui/icons-material/Chat';
import SyncAltIcon from '@mui/icons-material/SyncAlt';
import SearchIcon from '@mui/icons-material/Search';
import { useSessions } from '../hooks/useSessions';
import { useChatStore } from '../stores/chatStore';
import { useSessionStore } from '../stores/sessionStore';
import { nextNewChatNumber } from '../utils/naming';

const MarqueeTitle: React.FC<{ name: string; isHovered: boolean }> = ({ name, isHovered }) => {
  const containerRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [scrollPx, setScrollPx] = useState(0);
  useEffect(() => {
    const container = containerRef.current;
    const text = textRef.current;
    if (!container || !text || typeof ResizeObserver === 'undefined') return;
    const measure = () => setScrollPx(Math.max(0, text.scrollWidth - container.clientWidth));
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => ro.disconnect();
  }, [name]);
  return (
    <Box
      component="span"
      ref={containerRef}
      sx={{ display: 'block', width: '100%', overflow: 'hidden' }}
    >
      <Typography
      component="span"
      ref={textRef}
      variant="body2"
      className="marquee-title"
      sx={{
        display: 'inline-block',
        whiteSpace: 'nowrap',
        '--marquee-end': `${-scrollPx}px`,
        animation:
          isHovered && scrollPx > 0
            ? `lrd-chat-marquee ${Math.max(2, Math.min(14, scrollPx / 12))}s linear infinite`
            : 'none',
      }}
      >
        {name}
      </Typography>
    </Box>
  );
};

const Sidebar: React.FC = () => {
  const { sessions, activeSessionId, createSession, deleteSession, renameSession, switchSession, isSessionGenerating, isBackgroundGenerating, hasPendingResponse } = useSessions();
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [menuAnchorEl, setMenuAnchorEl] = useState<HTMLElement | null>(null);
  const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
  const [hoveredSessionId, setHoveredSessionId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' }>({
    open: false,
    message: '',
    severity: 'success',
  });

  const openMenu = (e: React.MouseEvent<HTMLElement>, sessionId: string) => {
    e.stopPropagation();
    setMenuAnchorEl(e.currentTarget);
    setMenuSessionId(sessionId);
  };
  const closeMenu = () => {
    setMenuAnchorEl(null);
    setMenuSessionId(null);
  };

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
          <React.Fragment key={session.id}>
            <ListItem disablePadding>
              <ListItemButton
                selected={session.id === activeSessionId}
                onClick={() => handleSessionClick(session.id)}
                className="session-row"
                onMouseEnter={() => setHoveredSessionId(session.id)}
                onMouseLeave={() => setHoveredSessionId(null)}
                sx={{
                   py: 0.5,
                   pr: 0.5,
                  '&:hover .session-menu': { opacity: 1 },
                  '& .session-title-container': {
                    maskImage: 'linear-gradient(to right, black 96%, transparent)',
                    WebkitMaskImage: 'linear-gradient(to right, black 96%, transparent)',
                  },
                  '&:hover .session-title-container': {
                    maskImage: 'linear-gradient(to right, black 80%, transparent)',
                    WebkitMaskImage: 'linear-gradient(to right, black 80%, transparent)',
                  },
                }}
              >
                 <ChatIcon sx={{ mr: 0.75, color: 'text.secondary', flexShrink: 0, fontSize: 17 }} />

                  <Box
                    className="session-title-container"
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      overflow: 'hidden',
                    }}
                >
                  <MarqueeTitle
                    name={session.name}
                    isHovered={hoveredSessionId === session.id}
                  />
                </Box>

                {/* Active generating badge — the ACTIVE session is currently generating */}
                {isSessionGenerating(session.id) && session.id === activeSessionId && (
                  <SyncAltIcon sx={{ fontSize: '1rem', color: 'text.secondary', flexShrink: 0, animation: 'spin 2s linear infinite' }} data-testid="SyncAltIcon" />
                )}
                {/* Background generating badge — a non-active session is generating */}
                {isBackgroundGenerating(session.id) && (
                  <SyncAltIcon sx={{ fontSize: '1rem', color: '#1976d2', flexShrink: 0, animation: 'spin 2s linear infinite' }} data-testid="SyncAltIcon" />
                )}
                {/* Pending response badge — background response is ready */}
                {hasPendingResponse(session.id) && (
                  <Box sx={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    backgroundColor: '#4caf50',
                    flexShrink: 0,
                  }} />
                )}

                <Box sx={{ ml: 'auto', flexShrink: 0, display: 'flex', alignItems: 'center' }}>
                  <IconButton
                    edge="end"
                    size="small"
                    onClick={(e) => openMenu(e, session.id)}
                    aria-label={`Menu for ${session.name}`}
                    className="session-menu"
                    sx={{ opacity: 0, color: 'text.secondary' }}
                  >
                    <MoreVertIcon fontSize="small" data-testid="SessionMenuIcon" />
                  </IconButton>
                </Box>
              </ListItemButton>

              <Menu
                anchorEl={menuAnchorEl}
                open={menuSessionId === session.id}
                onClose={closeMenu}
              >
                <MenuItem
                  onClick={() => {
                    closeMenu();
                    handleRename(session.id, session.name);
                  }}
                >
                  Rename
                </MenuItem>
                <MenuItem
                  onClick={() => {
                    closeMenu();
                    handleDelete(session.id);
                  }}
                >
                  Delete
                </MenuItem>
              </Menu>
            </ListItem>
          </React.Fragment>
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

      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes lrd-chat-marquee {
          0% { transform: translateX(0); }
          88% { transform: translateX(var(--marquee-end)); }
          100% { transform: translateX(var(--marquee-end)); }
        }
      `}</style>
    </Box>
  );
};

export default Sidebar;
