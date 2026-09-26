import React, { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { json } from '@codemirror/lang-json';
import { githubDark } from '@uiw/codemirror-theme-github';
import { EditorView } from '@codemirror/view';
import { FONT_FAMILY_MONO } from '../../theme';

type CodeEditorLanguage = 'markdown' | 'json';

interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  language: CodeEditorLanguage;
  /** Accessible name for the editor's textbox (mirrors a TextField's `label`). */
  ariaLabel: string;
  minHeight?: string;
  maxHeight?: string;
  error?: string | boolean;
  'data-testid'?: string;
  /** data-testid for the error message line, when `error` is a string. */
  errorTestId?: string;
}

const LANGUAGE_EXTENSIONS = {
  markdown: () => markdown(),
  json: () => json(),
};

const baseTheme = EditorView.theme({
  '&': { fontSize: '0.85rem' },
  '.cm-content': { fontFamily: FONT_FAMILY_MONO },
  '.cm-scroller': { fontFamily: FONT_FAMILY_MONO },
});

/**
 * Shared CodeMirror 6 wrapper used anywhere the app needs an editable field
 * with live syntax highlighting (as opposed to `ShikiCodeBlock`, which only
 * renders already-final, read-only code). One fixed dark theme, matching the
 * `github-dark` Shiki theme used to render code blocks in the chat.
 */
const CodeEditor: React.FC<CodeEditorProps> = ({
  value,
  onChange,
  language,
  ariaLabel,
  minHeight = '200px',
  maxHeight,
  error,
  'data-testid': dataTestId,
  errorTestId,
}) => {
  // aria-label must land on CodeMirror's own contenteditable (`.cm-content`),
  // not the wrapper div `@uiw/react-codemirror` renders — a plain `aria-label`
  // prop on <CodeMirror> would land on the wrong element and be invisible to
  // assistive tech / `getByRole('textbox', { name })`.
  const extensions = useMemo(
    () => [LANGUAGE_EXTENSIONS[language](), baseTheme, EditorView.contentAttributes.of({ 'aria-label': ariaLabel })],
    [language, ariaLabel],
  );
  const errorMessage = typeof error === 'string' ? error : undefined;

  return (
    <Box data-testid={dataTestId}>
      <Box
        sx={{
          border: 1,
          borderColor: error ? 'error.main' : 'divider',
          borderRadius: 1,
          overflow: 'hidden',
        }}
      >
        <CodeMirror
          value={value}
          onChange={onChange}
          extensions={extensions}
          theme={githubDark}
          minHeight={minHeight}
          maxHeight={maxHeight}
          basicSetup={{ foldGutter: false, closeBrackets: false }}
        />
      </Box>
      {errorMessage && (
        <Typography variant="body2" color="error" data-testid={errorTestId} sx={{ mt: 1 }}>
          {errorMessage}
        </Typography>
      )}
    </Box>
  );
};

export default CodeEditor;
