/**
 * Explicit secret expressions for API keys: `${env:NAME}` or `${file:path}`.
 *
 * An expression is ONLY ever interpreted when it lives in an `apiKeyExpression`
 * field (the user ticked "Expression"). A literal `apiKey` is never parsed, so a
 * key that happens to look like `${env:X}` is sent verbatim.
 *
 * Grammar: the WHOLE value must match `${env:NAME}` or `${file:path}` — no
 * interpolation inside a larger string, no nesting, no fallback to a literal.
 */
export type ParsedExpression =
  | { kind: 'env'; name: string }
  | { kind: 'file'; path: string }
  | { error: string };

const EXPRESSION_PATTERN = /^\$\{(env|file):(.+)\}$/s;

export const parseExpression = (expression: string): ParsedExpression => {
  const match = EXPRESSION_PATTERN.exec(expression.trim());
  if (!match) {
    return { error: 'Expected ${env:NAME} or ${file:/path} (the whole value must be one expression)' };
  }
  const [, kind, rawValue] = match;
  const value = rawValue.trim();
  if (!value) {
    return { error: kind === 'env' ? 'Environment variable name is empty' : 'File path is empty' };
  }
  return kind === 'env' ? { kind: 'env', name: value } : { kind: 'file', path: value };
};
