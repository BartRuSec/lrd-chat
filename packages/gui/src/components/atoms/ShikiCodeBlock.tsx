import React, { useEffect, useState } from 'react';
import { Box } from '@mui/material';
import { createHighlighter, type BundledLanguage } from 'shiki';
import CopyCodeButton from './CopyCodeButton';

type HighlighterInstance = Awaited<ReturnType<typeof createHighlighter>>;

const THEME = 'github-dark';

// Special languages Shiki always understands without loading a grammar.
const SPECIAL_LANGS = new Set(['text', 'plaintext', 'txt', 'plain', 'ansi']);

let highlighterPromise: Promise<HighlighterInstance> | null = null;
function getHighlighter(): Promise<HighlighterInstance> {
  if (!highlighterPromise) {
    // No eager language list — grammars load on demand via loadLanguage.
    highlighterPromise = createHighlighter({ themes: [THEME], langs: [] });
  }
  return highlighterPromise;
}

const MONO = "'JetBrains Mono', 'Fira Code', 'SF Mono', Menlo, Consolas, monospace";

// NOTE: string units on purpose — this object is also applied through MUI
// `sx` (below), where BARE NUMBERS are multiplied by the 8px spacing scale
// (padding: 12 would compile to 96px).
const preStyle: React.CSSProperties = {
  margin: 0,
  padding: '12px',
  fontSize: '13px',
  lineHeight: 1.5,
  overflowX: 'auto',
  fontFamily: MONO,
};

interface ShikiCodeBlockProps {
  code: string;
  lang: string;
}

const ShikiCodeBlock: React.FC<ShikiCodeBlockProps> = ({ code, lang }) => {
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const resolved = lang.toLowerCase();
    getHighlighter()
      .then(async (highlighter) => {
        if (cancelled) return;
        let out: string;
        try {
          if (!SPECIAL_LANGS.has(resolved)) {
            await highlighter.loadLanguage(resolved as BundledLanguage);
          }
          out = highlighter.codeToHtml(code, { lang: resolved, theme: THEME });
        } catch {
          // Unknown language or grammar failed to load — fall back to plain text.
          out = highlighter.codeToHtml(code, { lang: 'text', theme: THEME });
        }
        if (cancelled) return;
        setHtml(out);
      })
      .catch(() => {
        // Highlighter failed to initialize — keep the raw fallback in place.
      });
    return () => {
      cancelled = true;
    };
  }, [code, lang]);

  return (
    <Box
      sx={{
        position: 'relative',
        backgroundColor: 'background.paper',
        borderRadius: '8px',
        margin: '0.75rem 0',
        overflow: 'hidden',
        border: 1,
        borderColor: 'divider',
      }}
    >
      <CopyCodeButton code={code} />
      {html ? (
        <Box
          component="div"
          sx={{
            '& pre': preStyle,
            '& code': { fontFamily: 'inherit', fontSize: 'inherit' },
          }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre style={preStyle}>
          <code>{code}</code>
        </pre>
      )}
    </Box>
  );
};

export default ShikiCodeBlock;
