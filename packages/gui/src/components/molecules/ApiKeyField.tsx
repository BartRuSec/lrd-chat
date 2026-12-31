import React, { useEffect, useState } from 'react';
import { Box, Checkbox, FormControlLabel, IconButton, InputAdornment, TextField, Typography } from '@mui/material';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
import { eventsChannel } from '../../utils/eventsChannel';
import InfoTooltip from '../atoms/InfoTooltip';

interface ApiKeyFieldProps {
  id: string;
  label: string;
  /** The literal secret (password input). Never parsed as an expression. */
  secret: string;
  onSecretChange: (value: string) => void;
  /** `${env:NAME}` / `${file:path}`; non-empty ⇒ Expression mode. */
  expression: string;
  onExpressionChange: (value: string) => void;
  /** Start in Expression mode even though no expression is typed yet (e.g. no secret stored → avoids the keychain by default). */
  defaultExpression?: boolean;
  /** Blur on either input (autosave callers). */
  onBlur?: () => void;
  /** Called after unticking Expression (the expression was cleared) — lets autosave callers persist the clear. */
  onExpressionCleared?: () => void;
  /** Validation message for the expression (e.g. from a rejected save). */
  expressionError?: string;
  /** Secret mode: short help shown next to the input (tooltip) … */
  secretTooltip?: string;
  /** … or below it. */
  secretHelperText?: string;
}

const STATUS_DEBOUNCE_MS = 400;

const EXPRESSION_HELP = (
  <>
    Read at every use — rotating the key needs no edit here.
    <br />
    <code>{'${env:NAME}'}</code> — environment variable
    <br />
    <code>{'${file:/path/to/key}'}</code> or <code>{'${file:~/path}'}</code> — file contents (trimmed)
    <br />
    The whole value must be one expression. Apps started from Finder/Dock do not inherit your shell
    environment, so <code>{'${file:…}'}</code> is the more reliable choice on macOS.
  </>
);

/** The check result is tied to the expression it was computed for, so a stale result is never shown for newer text. */
type Checked = { expression: string; ok: boolean; reason?: string };

/**
 * API key input with an explicit Secret ⇄ Expression switch. Secret = masked
 * literal key (as before). Expression = plain-text `${env:…}`/`${file:…}`
 * reference, checked via `secrets:checkExpression` (which never returns the
 * value). Unticking Expression clears the expression but keeps the literal.
 */
const ApiKeyField: React.FC<ApiKeyFieldProps> = ({
  id,
  label,
  secret,
  onSecretChange,
  expression,
  onExpressionChange,
  onBlur,
  defaultExpression = false,
  onExpressionCleared,
  expressionError,
  secretTooltip,
  secretHelperText,
}) => {
  const [showSecret, setShowSecret] = useState(false);
  // Ticking Expression with an empty value must stay on until text arrives.
  const [draftMode, setDraftMode] = useState(defaultExpression);
  const expressionMode = draftMode || expression !== '';
  const [checked, setChecked] = useState<Checked | null>(null);

  useEffect(() => {
    if (!expressionMode || !expression.trim()) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      eventsChannel()
        .checkApiKeyExpression(expression)
        .then((result) => {
          if (cancelled) return;
          setChecked({ expression, ok: result.ok, reason: result.ok ? undefined : result.reason });
        })
        .catch(() => {
          if (!cancelled) setChecked(null);
        });
    }, STATUS_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [expressionMode, expression]);

  const handleToggle = (checked: boolean) => {
    if (checked) {
      setDraftMode(true);
      return;
    }
    setDraftMode(false);
    onExpressionChange('');
    onExpressionCleared?.();
  };

  return (
    <Box sx={{ mb: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center' }}>
        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={expressionMode}
              onChange={(e) => handleToggle(e.target.checked)}
              inputProps={{ 'aria-label': `${label} expression` }}
            />
          }
          label="Expression"
        />
        {expressionMode && <InfoTooltip title={EXPRESSION_HELP} />}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'flex-start' }}>
        {expressionMode ? (
          <TextField
            fullWidth
            label={`${label} expression`}
            id={`${id}-expression`}
            value={expression}
            onChange={(e) => onExpressionChange(e.target.value)}
            onBlur={() => onBlur?.()}
            variant="outlined"
            size="small"
            error={Boolean(expressionError)}
            helperText={expressionError}
            placeholder="${env:OPENAI_API_KEY}"
            inputProps={{ type: 'text', autoComplete: 'off', spellCheck: false }}
          />
        ) : (
          <TextField
            fullWidth
            label={label}
            id={id}
            value={secret}
            onChange={(e) => onSecretChange(e.target.value)}
            onBlur={() => onBlur?.()}
            variant="outlined"
            size="small"
            helperText={secretHelperText}
            inputProps={{ type: showSecret ? 'text' : 'password', autoComplete: 'off', spellCheck: false }}
            InputProps={{
              endAdornment: (
                <InputAdornment position="end">
                  <IconButton
                    aria-label={showSecret ? 'Hide API key' : 'Show API key'}
                    onClick={() => setShowSecret((prev) => !prev)}
                    edge="end"
                    size="small"
                  >
                    {showSecret ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
                  </IconButton>
                </InputAdornment>
              ),
            }}
          />
        )}
        {!expressionMode && secretTooltip && (
          <Box sx={{ height: 40, display: 'flex', alignItems: 'center' }}>
            <InfoTooltip title={secretTooltip} />
          </Box>
        )}
      </Box>
      {expressionMode && expression.trim() !== '' && checked?.expression === expression && (
        <Typography
          variant="caption"
          role="status"
          color={checked.ok ? 'success.main' : 'warning.main'}
          sx={{ display: 'block', mt: 0.5 }}
        >
          {checked.ok ? '✓ Resolved' : `⚠ ${checked.reason}`}
        </Typography>
      )}
    </Box>
  );
};

export default ApiKeyField;
