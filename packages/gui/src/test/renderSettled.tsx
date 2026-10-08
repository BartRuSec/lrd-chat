import type { ReactElement } from 'react';
import { act, render, type RenderOptions, type RenderResult } from '@testing-library/react';

/**
 * `render` that also lets the mount-time backend fetches (`useBackendSettings`,
 * `useSessions`, …) resolve inside `act`, so their state updates don't trip
 * React's "not wrapped in act(...)" warning. Await it.
 */
export const renderSettled = async (ui: ReactElement, options?: RenderOptions): Promise<RenderResult> => {
  let result!: RenderResult;
  await act(async () => {
    result = render(ui, options);
  });
  return result;
};
