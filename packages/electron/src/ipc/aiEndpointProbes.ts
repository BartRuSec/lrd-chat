import { ipcMain } from 'electron';
import type { Model, EndpointCheckResult, ApiType } from '../types.js';
import { getModels, testConnection } from '../ai/ai.js';

export function registerAIEndpointProbeHandlers(): void {
  // Generic model listing — uses the PASSED apiEndpoint (fixed the hardcoded
  // DEFAULT_API_ENDPOINT bug) and an optional Authorization header.
  ipcMain.handle('ai:getModels', (_event, apiEndpoint: string, apiKey?: string, apiType?: ApiType): Promise<Model[]> =>
    getModels(apiEndpoint, apiKey, apiType),
  );

  ipcMain.handle('ai:testConnection', (_event, params: { apiEndpoint: string; apiKey?: string; apiType?: ApiType }): Promise<EndpointCheckResult> =>
    testConnection(params),
  );
}
