import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import SettingsPanel from './SettingsPanel';
import { setEventsChannel } from '../../test/eventsChannel';
import type { Category } from '../../types';

// Regression: the panel's blur-autosave fields are `useState` local state.
// With per-component settings state (no shared cache), the facade is UNLOADED
// on first render — the shell must gate the body's mount on the first
// response, or every field initializer bakes in the placeholder values
// (empty endpoint, 0 max tokens, ...) and never catches up. This file uses
// the REAL `useSettings` facade (no vi.mock) against a channel that answers
// asynchronously, exactly like the main process does.
const savedSettings = {
  apiEndpoint: 'http://localhost:9999/v1',
  systemPrompt: 'A custom prompt.',
  temperature: 0.4,
  maxTokens: 131072,
  contextTokens: 8192,
  selectedModel: '',
  apiType: 'openai',
  embeddingsProvider: 'local',
  localEmbeddingsModelId: 'Xenova/multilingual-e5-small',
  localEmbeddingsModelReady: false,
  embeddingsModel: '',
};

const categoryList: Category[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  categoryList.length = 0;
  setEventsChannel({
    getSettings: vi.fn().mockResolvedValue({ ...savedSettings }),
    getAvailableModels: vi.fn().mockResolvedValue([]),
    getCategories: vi.fn(async () => [...categoryList]),
    mcpList: vi.fn().mockResolvedValue([]),
    mcpStatus: vi.fn().mockResolvedValue([]),
    listLocalEmbeddingModels: vi.fn().mockResolvedValue([]),
    isLocalEmbeddingModelReady: vi.fn().mockResolvedValue(false),
    checkCalibrationEligibility: vi.fn().mockResolvedValue({ eligible: false, qualifyingCategoryCount: 0, totalLabeledSessions: 0, perCategory: [] }),
    onCentroidRebuildStatus: vi.fn(() => () => {}),
    onEmbedDownloadProgress: vi.fn(() => () => {}),
    downloadLocalEmbeddingModel: vi.fn().mockResolvedValue(undefined),
    deleteLocalEmbeddingModel: vi.fn().mockResolvedValue(undefined),
  });
});

const getEndpointInput = () => document.getElementById('api-endpoint') as HTMLInputElement;
const getMaxTokensInput = () => document.getElementById('max-tokens') as HTMLInputElement;
const getContextInput = () => document.getElementById('context-tokens') as HTMLInputElement;

describe('SettingsPanel — load gate (real facade)', () => {
  it('shows the spinner until the first response, then seeds every field from the saved values', async () => {
    render(<SettingsPanel />);

    // First render: the facade is UNLOADED — the body (and its fields) must
    // not have mounted with placeholder values.
    expect(screen.getByText('Loading settings…')).toBeInTheDocument();
    expect(getEndpointInput()).toBeNull();

    await waitFor(() => expect(getEndpointInput()).not.toBeNull());

    // The saved values, not the UNLOADED placeholders (empty / 0 / defaults).
    expect(getEndpointInput()).toHaveValue('http://localhost:9999/v1');
    expect(getMaxTokensInput()).toHaveValue('131072');
    expect(getContextInput()).toHaveValue('8192');
    expect(screen.getByText('Temperature: 0.4')).toBeInTheDocument();
  });

  it('reopens fresh each time and still shows the saved values', async () => {
    const first = render(<SettingsPanel />);
    await waitFor(() => expect(getEndpointInput()).not.toBeNull());
    expect(getEndpointInput()).toHaveValue('http://localhost:9999/v1');
    first.unmount();

    // A fresh mount fetches again — same guarantee on every open.
    render(<SettingsPanel />);
    await waitFor(() => expect(getEndpointInput()).not.toBeNull());
    expect(getEndpointInput()).toHaveValue('http://localhost:9999/v1');
    expect(getMaxTokensInput()).toHaveValue('131072');
  });
});
