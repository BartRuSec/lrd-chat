/**
 * Splits a full command line into an executable + argument list using
 * shell-like rules: whitespace-separated tokens, single/double quotes
 * preserve spaces, a backslash escapes the next character (outside quotes;
 * inside double quotes only `\"` and `\\` are special).
 *
 * Returns `[]` for empty or whitespace-only input.
 */
export const parseCommandLine = (input: string): string[] => {
  const tokens: string[] = [];
  let current = '';
  let hasToken = false;
  let i = 0;

  const push = (): void => {
    if (hasToken) {
      tokens.push(current);
      current = '';
      hasToken = false;
    }
  };

  while (i < input.length) {
    const ch = input[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let closed = false;
      while (i < input.length) {
        const c = input[i];
        if (c === '\\' && quote === '"' && (input[i + 1] === '"' || input[i + 1] === '\\')) {
          current += input[i + 1];
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          closed = true;
          break;
        }
        current += c;
        i += 1;
      }
      if (!closed) break; // Unterminated quote — stop tokenizing.
      hasToken = true;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 < input.length) {
        current += input[i + 1];
        hasToken = true;
        i += 2;
        continue;
      }
      i += 1; // Trailing backslash — ignore.
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      i += 1;
      continue;
    }
    current += ch;
    hasToken = true;
    i += 1;
  }
  push();
  return tokens;
};

const needsQuoting = (token: string): boolean => token === '' || /[\s"\\]/.test(token);

const quoteToken = (token: string): string => {
  if (!needsQuoting(token)) return token;
  const escaped = token.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
};

/**
 * Inverse of `parseCommandLine`: joins a command + args into a single
 * editable line, double-quoting (and escaping `"`/`\` within) any token
 * that contains whitespace, a quote, a backslash, or is empty — so
 * `parseCommandLine(formatCommandLine(command, args))` round-trips back to
 * `[command, ...args]` losslessly. An empty command with no args formats to
 * `''` (the dialog's empty/add-mode state), not `'""'`.
 */
export const formatCommandLine = (command: string, args?: string[]): string => {
  const list = args ?? [];
  if (command === '' && list.length === 0) return '';
  return [command, ...list].map(quoteToken).join(' ');
};
