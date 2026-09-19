import React, { useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Box, Typography } from '@mui/material';
import ShikiCodeBlock from '../atoms/ShikiCodeBlock';
import CopyCodeButton from '../atoms/CopyCodeButton';

interface MarkdownRendererProps {
  content: string;
  streaming?: boolean;
}

// Stable identity — react-markdown is synchronous and rebuilds its whole
// processor on every render; a fresh array per render would force needless
// re-parsing of unchanged messages when a parent re-renders (streaming).
const REMARK_PLUGINS = [remarkGfm];

const ACCENT = '#64b5f6';
const INLINE_CODE_COLOR = '#f5b47f';
const MONO = "'JetBrains Mono', 'Fira Code', 'SF Mono', Menlo, Consolas, monospace";

const HEADINGS: Record<number, string> = {
  1: '1.5rem',
  2: '1.3rem',
  3: '1.15rem',
  4: '1.05rem',
  5: '1rem',
  6: '0.95rem',
};

// Light, un-highlighted code container used while a message is still streaming.
const PlainCodeBlock: React.FC<{ code: string }> = ({ code }) => (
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
    <pre
      style={{
        margin: 0,
        padding: 12,
        fontSize: 13,
        lineHeight: 1.5,
        overflowX: 'auto',
        fontFamily: MONO,
      }}
    >
      <code>{code}</code>
    </pre>
  </Box>
);

const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({ content, streaming = false }) => {
  // Stable identity across renders — flips only when `streaming` changes.
  const components = useMemo<Components>(
    () => ({
        p: (props) => (
          <Typography
            variant="body1"
            sx={{
              margin: '0 0 0.75rem',
              '&:last-child': { marginBottom: 0 },
              lineHeight: 1.6,
            }}
          >
            {props.children}
          </Typography>
        ),
        h1: heading(1),
        h2: heading(2),
        h3: heading(3),
        h4: heading(4),
        h5: heading(5),
        h6: heading(6),
        a: (props) => (
          <a
            href={props.href}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: ACCENT, textDecoration: 'underline' }}
          >
            {props.children}
          </a>
        ),
        strong: (props) => (
               <strong style={{ fontWeight: 600 }}>{props.children}</strong>
        ),
        em: (props) => <em>{props.children}</em>,
        del: (props) => <del>{props.children}</del>,
        ul: (props) => (
          <ul style={{ margin: '0 0 0.75rem', paddingLeft: '1.4rem' }}>
            {props.children}
          </ul>
        ),
        ol: (props) => (
          <ol style={{ margin: '0 0 0.75rem', paddingLeft: '1.4rem' }}>
            {props.children}
          </ol>
        ),
        li: (props) => (
          <li style={{ margin: '0.15rem 0', lineHeight: 1.6 }}>{props.children}</li>
        ),
        blockquote: (props) => (
          <blockquote
            style={{
              margin: '0.75rem 0',
              paddingLeft: '0.9rem',
              borderLeft: `3px solid ${ACCENT}`,
               color: 'inherit',
            }}
          >
            {props.children}
          </blockquote>
        ),
        hr: () => (
          <hr style={{ border: 'none', borderTop: '1px solid rgba(255,255,255,0.15)', margin: '0.75rem 0' }} />
        ),
        table: (props) => (
          <Box
            component="table"
            sx={{
              borderCollapse: 'collapse',
              margin: '0.75rem 0',
              width: '100%',
              fontSize: '0.92em',
            }}
          >
            {props.children}
          </Box>
        ),
        th: (props) => (
          <th
            style={{
              border: '1px solid rgba(255,255,255,0.15)',
              padding: '6px 10px',
              textAlign: 'left',
              backgroundColor: 'action.hover',
              fontWeight: 600,
            }}
          >
            {props.children}
          </th>
        ),
        td: (props) => (
          <td
            style={{
              border: '1px solid rgba(255,255,255,0.15)',
              padding: '6px 10px',
              textAlign: 'left',
            }}
          >
            {props.children}
          </td>
        ),
        // Inline vs fenced code. Fenced blocks get shiki highlighting once the
        // message is no longer streaming (plain rendering while streaming).
        code: (props) => {
          const match = /language-(.+)$/.exec(props.className || '');
          const codeText = String(props.children).replace(/\n$/, '');
          const isBlock = Boolean(match) || codeText.includes('\n');
          if (isBlock) {
            return streaming ? (
              <PlainCodeBlock code={codeText} />
            ) : (
              <ShikiCodeBlock code={codeText} lang={match?.[1] || 'text'} />
            );
          }
          return (
            <code
              style={{
                backgroundColor: 'action.selected',
                color: INLINE_CODE_COLOR,
                padding: '2px 6px',
                borderRadius: '4px',
                fontFamily: MONO,
                fontSize: '0.875em',
              }}
            >
              {codeText}
            </code>
          );
        },
        // Let the `code` override fully own fenced blocks — no extra wrapper.
        pre: (props) => <>{props.children}</>,
      }),
    [streaming],
  );

  return (
    <Box
      sx={{
       color: 'text.primary',
        overflowWrap: 'break-word',
        wordBreak: 'break-word',
        '& a': { wordBreak: 'break-all' },
      }}
    >
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {content}
      </ReactMarkdown>
    </Box>
  );
};

function heading(level: number) {
  return function Heading(props: { children?: React.ReactNode }) {
    return (
      <Typography
        variant="h6"
        component={`h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'}
        sx={{
          fontSize: HEADINGS[level],
          fontWeight: 600,
          color: 'text.primary',
          margin: '1rem 0 0.5rem',
          '&:first-child': { marginTop: 0 },
        }}
      >
        {props.children}
      </Typography>
    );
  };
}

export default MarkdownRenderer;
