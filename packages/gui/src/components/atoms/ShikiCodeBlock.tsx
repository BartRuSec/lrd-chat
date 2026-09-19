import React, { useEffect, useState } from 'react';
import { Box } from '@mui/material';
import { createHighlighter } from 'shiki';
import CopyCodeButton from './CopyCodeButton';

type HighlighterInstance = Awaited<ReturnType<typeof createHighlighter>>;

const THEME = 'github-dark';

const LANGS = [
  'javascript', 'typescript', 'jsx', 'tsx', 'json', 'jsonc', 'python',
  'bash', 'shell', 'sh', 'zsh', 'shellscript', 'markdown', 'mdx', 'html',
  'vue', 'css', 'scss', 'less', 'sql', 'go', 'rust', 'java', 'c', 'cpp',
  'csharp', 'cs', 'ruby', 'php', 'swift', 'kotlin', 'yaml', 'yml', 'toml',
  'ini', 'dockerfile', 'graphql', 'xml', 'diff', 'lua', 'r', 'perl',
  'scala', 'elixir', 'zig', 'haskell', 'powershell', 'ps1', 'proto',
  'make', 'cmake', 'nginx', 'terraform', 'batch', 'cmd', 'properties',
];

// Map common fenced-block language labels to the shiki IDs we load above.
const LANG_ALIASES: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  golang: 'go',
  'c++': 'cpp',
  'c#': 'csharp',
  md: 'markdown',
  console: 'shell',
  terminal: 'shell',
  docker: 'dockerfile',
  txt: 'text',
  plain: 'text',
  plaintext: 'text',
};

let highlighterPromise: Promise<HighlighterInstance> | null = null;
function getHighlighter(): Promise<HighlighterInstance> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({ themes: [THEME], langs: LANGS });
  }
  return highlighterPromise;
}

function resolveLang(raw: string): string {
  const lower = raw.toLowerCase();
  return LANG_ALIASES[lower] || lower;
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
    const resolved = resolveLang(lang);
    getHighlighter()
      .then((highlighter) => {
        if (cancelled) return;
        let out: string;
        try {
          out = highlighter.codeToHtml(code, { lang: resolved, theme: THEME });
        } catch {
          // Language not loaded — fall back to plain text rather than failing.
          out = highlighter.codeToHtml(code, { lang: 'text', theme: THEME });
        }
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
