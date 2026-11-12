export const DEFAULT_CONTEXT_TOKENS = 8192;
export const MIN_INPUT_BUDGET = 1024;
/** Slack for the chars/4 token estimate being off and for request framing. */
export const SAFETY_BUFFER_TOKENS = 512;

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export const computeInputBudget = (
  ctx: number,
  maxOutput: number,
): number => {
  const budget = ctx - Math.min(maxOutput, ctx / 2) - SAFETY_BUFFER_TOKENS;
  return Math.max(budget, Math.min(MIN_INPUT_BUDGET, ctx));
};
