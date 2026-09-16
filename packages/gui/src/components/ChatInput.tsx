import React, { useState, useRef } from 'react';
import { Box, TextField, IconButton, Paper, Typography } from '@mui/material';
import SendIcon from '@mui/icons-material/Send';
import StopIcon from '@mui/icons-material/Stop';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import CloseIcon from '@mui/icons-material/Close';
import { mimeFromFilename } from '@lrdchat/constants';
import { useChat } from '../hooks/useChat';
import { useChatStore } from '../stores/chatStore';
import type { FileData } from '../types';

interface ChatInputProps {
  onSendError?: (error: string) => void;
  isStreaming?: boolean;
  onStop?: () => void;
}

const ChatInput: React.FC<ChatInputProps> = ({
  onSendError,
  isStreaming = false,
  onStop,
}) => {
const [inputValue, setInputValue] = useState('');
  const attachmentFiles = useChatStore((s) => s.pendingFiles);
  const [isSending, setIsSending] = useState(false);
  const { sendMessage } = useChat();
  const isPreparing = useChatStore((s) => s.isPreparing);
  const addPendingFiles = useChatStore((s) => s.addPendingFiles);
  const removePendingFile = useChatStore((s) => s.removePendingFile);
  const clearPendingFiles = useChatStore((s) => s.clearPendingFiles);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // FileReader keeps this working in both Chromium (Electron) and jsdom,
  // where Blob.arrayBuffer() may be missing.
  const readFileData = (file: File): Promise<FileData> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolve({
          name: file.name,
          mimeType: mimeFromFilename(file.name, file.type),
          data: new Uint8Array(reader.result as ArrayBuffer),
          // The file already exists on disk; the real path lets an MCP tool
          // act on it instead of on a copy. Empty when unavailable — the main
          // process then falls back to the stored bytes.
          sourcePath: window.electron?.getPathForFile?.(file) || undefined,
        });
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
      reader.readAsArrayBuffer(file);
    });

  const handleSend = async () => {
    if ((!inputValue.trim() && attachmentFiles.length === 0) || isSending || isStreaming) return;

    const text = inputValue.trim();
    const pendingFiles = attachmentFiles;
    setInputValue('');
    clearPendingFiles();
    setIsSending(true);

    try {
      const fileData =
        pendingFiles.length > 0 ? await Promise.all(pendingFiles.map(readFileData)) : undefined;
      await sendMessage(text, fileData && fileData.length > 0 ? fileData : undefined);
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Failed to send message';
      console.error('Failed to send message:', error);
      onSendError?.(errorMsg);
    } finally {
      setIsSending(false);
    }
  };

  const handleStop = () => {
    onStop?.();
    setIsSending(false);
  };

  // Send button disabled when: already sending or streaming
  const canSend =
    (inputValue.trim().length > 0 || attachmentFiles.length > 0) && !isSending && !isStreaming;
  const isDisabled = isStreaming;

  return (
    <Paper
      elevation={0}
       sx={{
         mx: { xs: 0.75, sm: 1.5 },
         mb: { xs: 0.75, sm: 1 },
         px: 0.5,
         py: 0.5,
         display: 'flex',
         flexDirection: 'column',
         gap: 0.5,
          backgroundColor: 'background.paper',
          border: 1,
          borderColor: 'divider',
         borderRadius: 2,
         '&:focus-within': {
            borderColor: 'primary.main',
         },
      }}
    >
      <input
        type="file"
        ref={fileInputRef}
        multiple
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) addPendingFiles(files);
          e.target.value = '';
        }}
        style={{ display: 'none' }}
      />

      {attachmentFiles.length > 0 && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', px: 0.5, pt: 0.25 }}>
          {attachmentFiles.map((file, index) => (
            <Box
              key={`${file.name}-${index}`}
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 0.25,
                maxWidth: 200,
                pl: 1,
                pr: 0.25,
                py: 0.25,
                borderRadius: 999,
                backgroundColor: 'action.hover',
                border: 1,
                borderColor: 'divider',
              }}
            >
              <Typography variant="caption" noWrap sx={{ minWidth: 0, color: '#e0e0e0' }}>
                {file.name}
              </Typography>
              <IconButton
                size="small"
                aria-label={`Remove ${file.name}`}
                onClick={() => removePendingFile(index)}
                sx={{
                  p: 0.25,
                  flexShrink: 0,
                  color: 'text.secondary',
                  '&:hover': { color: 'text.primary', backgroundColor: 'action.selected' },
                }}
              >
                <CloseIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Box>
          ))}
        </Box>
      )}

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
       <IconButton
         size="small"
        onClick={() => fileInputRef.current?.click()}
        color="inherit"
        sx={{ color: '#e0e0e0', opacity: isDisabled ? 0.4 : 1 }}
        disabled={isDisabled}
      >
           <AttachFileIcon fontSize="small" />
      </IconButton>

       <TextField
         fullWidth
         multiline
         minRows={1}
         maxRows={4}
         size="small"
        value={inputValue}
        onChange={(e) => setInputValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
          }
        }}
        placeholder={
          isPreparing ? 'Preparing attachments…' : isStreaming ? 'Generating...' : 'Type a message...'
        }
        variant="outlined"
        sx={{
           '& .MuiOutlinedInput-root': {
             backgroundColor: 'transparent',
             color: '#e0e0e0',
             borderRadius: 2,
             minHeight: 32,
             alignItems: 'center',
             '& fieldset': { border: 'none', borderColor: '#444' },
             '& .MuiOutlinedInput-input': {
               padding: '6px 8px',
               fontSize: '0.875rem',
               lineHeight: 1.4,
             },
             '& .MuiInputBase-inputMultiline': {
               padding: '6px 8px',
             },
            '&:hover fieldset': { borderColor: '#555' },
            '&.Mui-focused fieldset': { borderColor: '#1976d2' },
          },
        }}
      />

      {/* Stop generating button (F3) */}
      {isStreaming ? (
        <IconButton
          onClick={handleStop}
          color="primary"
          aria-label="Stop generating"
          sx={{
            backgroundColor: '#d32f2f',
            color: '#fff',
            '&:hover': {
              backgroundColor: '#c62828',
            },
             minWidth: 34,
             width: 34,
             height: 34,
          }}
        >
           <StopIcon fontSize="small" />
        </IconButton>
      ) : (
        <IconButton
          onClick={handleSend}
          disabled={!canSend}
          color="primary"
          sx={{
            backgroundColor: canSend ? '#1976d2' : '#333',
            color: canSend ? '#fff' : '#666',
            '&:hover': {
              backgroundColor: canSend ? '#1565c0' : '#333',
            },
             minWidth: 34,
             width: 34,
             height: 34,
          }}
        >
           <SendIcon fontSize="small" />
        </IconButton>
      )}
      </Box>
    </Paper>
  );
};

export default ChatInput;
