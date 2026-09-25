import React, { useState, useRef } from 'react';
import { Box, TextField, IconButton, Paper } from '@mui/material';
import SendIcon from '@mui/icons-material/Send';
import StopIcon from '@mui/icons-material/Stop';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import LightbulbIcon from '@mui/icons-material/Lightbulb';
import LightbulbOutlinedIcon from '@mui/icons-material/LightbulbOutlined';
import { mimeFromFilename } from '@lrdchat/constants';
import { useChat } from '../../hooks/useChat';
import { useChatStore } from '../../stores/chatStore';
import { useUiStore } from '../../stores/uiStore';
import { useSettings } from '../../hooks/useSettings';
import type { FileData } from '../../types';
import PendingAttachmentChips from './PendingAttachmentChips';

interface ChatInputProps {
  isStreaming?: boolean;
  onStop?: () => void;
}

const ChatInput: React.FC<ChatInputProps> = ({
  isStreaming = false,
  onStop,
}) => {
  const [inputValue, setInputValue] = useState('');
  const attachmentFiles = useChatStore((s) => s.pendingFiles);
  const [isSending, setIsSending] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const dragCounter = useRef(0);
  const { sendMessage, turn } = useChat();
  const { reasoningControlEnabled } = useSettings();
  // Default on — the point of the toggle is to sometimes turn reasoning OFF.
  // Resets to on each app/component lifetime; not persisted per message.
  const [reasoningEnabled, setReasoningEnabled] = useState(true);
  // MCP attachment extraction can take seconds before the stream opens.
  const isPreparing = turn?.status === 'preparing';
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
      await sendMessage(
        text,
        fileData && fileData.length > 0 ? fileData : undefined,
        reasoningControlEnabled ? reasoningEnabled : undefined,
      );
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Failed to send message';
      console.error('Failed to send message:', error);
      useUiStore.getState().showToast({ severity: 'error', message: errorMsg });
    } finally {
      setIsSending(false);
    }
  };

  // Deliberate: file presence always wins over accompanying text/HTML — avoids
  // inserting raw paths/garbage; loses inline-image-with-caption text as a
  // rare tradeoff.
  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (isDisabled) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = Array.from(items)
      .map((item) => item.getAsFile())
      .filter((f): f is File => f !== null);
    if (files.length === 0) return;
    e.preventDefault();
    addPendingFiles(files);
  };

  const isFileDrag = (e: React.DragEvent<HTMLDivElement>) => e.dataTransfer.types.includes('Files');

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (isDisabled || !isFileDrag(e)) return;
    e.preventDefault();
    dragCounter.current += 1;
    setIsDraggingOver(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (isDisabled || !isFileDrag(e)) return;
    e.preventDefault(); // required on every dragover to permit a drop
  };

  const handleDragLeave = () => {
    dragCounter.current = Math.max(0, dragCounter.current - 1);
    if (dragCounter.current === 0) setIsDraggingOver(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    dragCounter.current = 0;
    setIsDraggingOver(false);
    if (isDisabled) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    addPendingFiles(files);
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

      <PendingAttachmentChips files={attachmentFiles} onRemove={removePendingFile} />

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0 }}>
       <IconButton
         size="small"
        onClick={() => fileInputRef.current?.click()}
        color="inherit"
        sx={{ p: 0.5, color: '#e0e0e0', opacity: isDisabled ? 0.4 : 1 }}
        disabled={isDisabled}
      >
           <AttachFileIcon fontSize="small" />
      </IconButton>

      {reasoningControlEnabled && (
        <IconButton
          size="small"
          onClick={() => setReasoningEnabled((v) => !v)}
          disabled={isDisabled}
          aria-label={reasoningEnabled ? 'Reasoning on (click to turn off)' : 'Reasoning off (click to turn on)'}
          aria-pressed={reasoningEnabled}
          sx={{
            p: 0.5,
            color: reasoningEnabled ? '#ffca28' : '#e0e0e0',
            opacity: isDisabled ? 0.4 : reasoningEnabled ? 1 : 0.6,
          }}
        >
          {reasoningEnabled ? <LightbulbIcon fontSize="small" /> : <LightbulbOutlinedIcon fontSize="small" />}
        </IconButton>
      )}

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
        onPaste={handlePaste}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        placeholder={
          isDraggingOver
            ? 'Drop to attach…'
            : isPreparing
              ? 'Preparing attachments…'
              : isStreaming
                ? 'Generating...'
                : 'Type a message...'
        }
        variant="outlined"
        sx={{
           '& .MuiOutlinedInput-root': {
             backgroundColor: 'transparent',
             color: '#e0e0e0',
             borderRadius: 2,
             minHeight: 32,
             alignItems: 'center',
             outline: isDraggingOver ? '2px dashed #1976d2' : 'none',
             outlineOffset: 2,
             '& fieldset': { border: 'none', borderColor: '#444' },
             '& .MuiOutlinedInput-input': {
               padding: '6px 8px 6px 4px',
               fontSize: '0.875rem',
               lineHeight: 1.4,
             },
             '& .MuiInputBase-inputMultiline': {
               padding: '6px 8px 6px 4px',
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
