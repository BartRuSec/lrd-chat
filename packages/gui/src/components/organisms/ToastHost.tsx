import React from 'react';
import { Alert, Button, Snackbar } from '@mui/material';
import { useUiStore } from '../../stores/uiStore';

/** Errors and warnings stay long enough to actually read (and to click an
 *  action button, e.g. "Open chat" on a background failure). A success/info
 *  confirmation ("Chat deleted", "Category created") is just an
 *  acknowledgment — it should be gone well before the user is back to typing,
 *  not still sitting there demanding a dismissal click. */
const AUTO_HIDE_MS = 6000;
const CONFIRMATION_AUTO_HIDE_MS = 1200;

/**
 * The app's single notification surface.
 *
 * Anything user-facing goes through `uiStore.showToast`, so callers no longer
 * carry `useState` pairs or drill `onError` callbacks down the tree.
 *
 * The newest message is the one on screen — a stale "New chat created" must
 * never sit in front of the failure that just happened, and dismissing that
 * failure must not bring the stale one back (see `uiStore.showToast`).
 */
const ToastHost: React.FC = () => {
  const toasts = useUiStore((s) => s.toasts);
  const dismissToast = useUiStore((s) => s.dismissToast);
  const current = toasts[toasts.length - 1];

  if (!current) return null;

  const close = (): void => dismissToast(current.id);
  const isConfirmation = current.severity === 'success' || current.severity === 'info';

  return (
    <Snackbar
      key={current.id}
      open
      autoHideDuration={isConfirmation ? CONFIRMATION_AUTO_HIDE_MS : AUTO_HIDE_MS}
      onClose={(_event, reason) => {
        // Clicking anywhere must not silently drop an error the user has not
        // read yet.
        if (reason !== 'clickaway') close();
      }}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
    >
      <Alert
        severity={current.severity}
        onClose={close}
        data-testid="toast"
        sx={{ width: '100%' }}
        action={
          current.action ? (
            <Button
              color="inherit"
              size="small"
              onClick={() => {
                current.action?.onClick();
                close();
              }}
            >
              {current.action.label}
            </Button>
          ) : undefined
        }
      >
        {current.message}
      </Alert>
    </Snackbar>
  );
};

export default ToastHost;
