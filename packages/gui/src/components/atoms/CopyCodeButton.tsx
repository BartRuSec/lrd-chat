import React, { useEffect, useRef, useState } from 'react';
import { IconButton } from '@mui/material';
import CopyIcon from '@mui/icons-material/ContentCopy';
import CheckIcon from '@mui/icons-material/Check';

const COPY_RESET_MS = 2000;

interface CopyCodeButtonProps {
  code: string;
}

const CopyCodeButton: React.FC<CopyCodeButtonProps> = ({ code }) => {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = code;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(textarea);
      }
    }
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), COPY_RESET_MS);
  };

  return (
    <IconButton
      size="small"
      aria-label={copied ? 'Copied to clipboard' : 'Copy code to clipboard'}
      title={copied ? 'Copied to clipboard' : 'Copy to clipboard'}
      onClick={() => {
        void copy();
      }}
      sx={{
        position: 'absolute',
        top: '8px',
        right: '8px',
        p: 0.5,
        color: 'text.secondary',
        backgroundColor: 'action.hover',
        '&:hover': { backgroundColor: 'action.selected' },
      }}
    >
      {copied ? (
        <CheckIcon fontSize="small" sx={{ color: '#4ade80' }} />
      ) : (
        <CopyIcon fontSize="small" />
      )}
    </IconButton>
  );
};

export default CopyCodeButton;
