import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import EmbeddingsSettingsSection from './EmbeddingsSettingsSection';
import { useSettingsStore } from '../../stores/settingsStore';
import type { LocalEmbeddingModelStatus } from '../../types';

const MODELS: LocalEmbeddingModelStatus[] = [
  { id: 'Xenova/multilingual-e5-small', label: 'Multilingual (recommended)', approxSizeMb: 118, languageNote: '~100 languages', downloaded: false },
  { id: 'Xenova/all-MiniLM-L6-v2', label: 'English (smallest)', approxSizeMb: 23, languageNote: 'English', downloaded: true },
];

const mockListModels = vi.fn().mockResolvedValue(MODELS);
const mockIsModelReady = vi.fn().mockResolvedValue(false);
const mockDownloadModel = vi.fn().mockResolvedValue(undefined);
const mockOnProgress = vi.fn(() => () => {});

vi.stubGlobal('electron', {
  listLocalEmbeddingModels: mockListModels,
  isLocalEmbeddingModelReady: mockIsModelReady,
  downloadLocalEmbeddingModel: mockDownloadModel,
  onEmbedDownloadProgress: mockOnProgress,
});

const makeProps = () => ({
  embeddingsProvider: 'local' as const,
  onEmbeddingsProviderChange: vi.fn(),
  apiType: 'openai' as const,
  localEmbeddingsModelId: 'Xenova/multilingual-e5-small',
  onLocalEmbeddingsModelIdChange: vi.fn(),
  localApiEmbeddingsModel: '',
  onApiEmbeddingsModelChange: vi.fn(),
  onApiEmbeddingsModelBlur: vi.fn(),
  matchThreshold: 0.4,
  onMatchThresholdChange: vi.fn(),
  matchMargin: 0.005,
  onMatchMarginChange: vi.fn(),
  autoClassifyEnabled: true,
  onAutoClassifyEnabledChange: vi.fn(),
});

describe('EmbeddingsSettingsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListModels.mockResolvedValue(MODELS);
    mockDownloadModel.mockResolvedValue(undefined);
    useSettingsStore.setState({ localEmbeddingsModelReady: false });
  });

  it('renders the Local/API toggle defaulting to Local, with the model Select and a Download button', async () => {
    render(<EmbeddingsSettingsSection {...makeProps()} />);
    expect(screen.getByRole('button', { name: 'Local' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'API' })).toBeInTheDocument();
    await waitFor(() => expect(mockListModels).toHaveBeenCalled());
    expect(screen.getByLabelText('Local model')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
    expect(screen.getByText('Not downloaded')).toBeInTheDocument();
  });

  it('shows "Downloaded" and disables the button when the selected model is already downloaded', async () => {
    render(<EmbeddingsSettingsSection {...makeProps()} localEmbeddingsModelId="Xenova/all-MiniLM-L6-v2" />);
    await waitFor(() => expect(mockListModels).toHaveBeenCalled());
    expect(screen.getAllByText('Downloaded').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Downloaded' })).toBeDisabled();
  });

  it('clicking Download calls downloadLocalEmbeddingModel and refreshes readiness on completion', async () => {
    render(<EmbeddingsSettingsSection {...makeProps()} />);
    await waitFor(() => expect(mockListModels).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: 'Download' }));

    expect(mockDownloadModel).toHaveBeenCalledWith('Xenova/multilingual-e5-small');
    await waitFor(() => expect(mockIsModelReady).toHaveBeenCalled());
  });

  it('switching to API mode shows the manual model-id text field instead of the picker', () => {
    render(<EmbeddingsSettingsSection {...makeProps()} embeddingsProvider="api" />);
    expect(screen.getByLabelText('Embeddings model')).toBeInTheDocument();
    expect(screen.queryByLabelText('Local model')).not.toBeInTheDocument();
  });

  it('the API toggle option is disabled on an Anthropic connection', () => {
    render(<EmbeddingsSettingsSection {...makeProps()} apiType="anthropic" />);
    expect(screen.getByRole('button', { name: 'API' })).toBeDisabled();
  });

  it('the API text field forwards change/blur to the parent-owned local state', () => {
    const props = makeProps();
    render(<EmbeddingsSettingsSection {...props} embeddingsProvider="api" />);
    const field = screen.getByLabelText('Embeddings model');
    fireEvent.change(field, { target: { value: 'text-embedding-3-small' } });
    expect(props.onApiEmbeddingsModelChange).toHaveBeenCalledWith('text-embedding-3-small');
    fireEvent.blur(field);
    expect(props.onApiEmbeddingsModelBlur).toHaveBeenCalled();
  });

  it('clicking the Local/API toggle calls onEmbeddingsProviderChange', () => {
    const props = makeProps();
    render(<EmbeddingsSettingsSection {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'API' }));
    expect(props.onEmbeddingsProviderChange).toHaveBeenCalledWith('api');
  });

  it('editing the match threshold field forwards a clamped value to the parent', () => {
    const props = makeProps();
    render(<EmbeddingsSettingsSection {...props} />);
    const field = screen.getByLabelText('Match confidence threshold');
    fireEvent.change(field, { target: { value: '0.6' } });
    expect(props.onMatchThresholdChange).toHaveBeenCalledWith(0.6);
    fireEvent.change(field, { target: { value: '1.5' } });
    expect(props.onMatchThresholdChange).toHaveBeenCalledWith(1);
  });

  it('editing the match margin field forwards a clamped value to the parent', () => {
    const props = makeProps();
    render(<EmbeddingsSettingsSection {...props} />);
    const field = screen.getByLabelText('Auto-classify match margin');
    fireEvent.change(field, { target: { value: '0.02' } });
    expect(props.onMatchMarginChange).toHaveBeenCalledWith(0.02);
    fireEvent.change(field, { target: { value: '-1' } });
    expect(props.onMatchMarginChange).toHaveBeenCalledWith(0);
  });

  describe('master auto-classify switch', () => {
    it('is disabled and unchecked when no embeddings backend is ready, even if the setting is on', () => {
      // beforeEach already sets localEmbeddingsModelReady: false.
      render(<EmbeddingsSettingsSection {...makeProps()} autoClassifyEnabled />);
      const toggle = screen.getByLabelText('Enable auto-classification');
      expect(toggle).toBeDisabled();
      expect(toggle).not.toBeChecked();
    });

    it('is enabled and reflects the setting once an embeddings backend is ready', () => {
      useSettingsStore.setState({ localEmbeddingsModelReady: true });
      render(<EmbeddingsSettingsSection {...makeProps()} autoClassifyEnabled />);
      const toggle = screen.getByLabelText('Enable auto-classification');
      expect(toggle).not.toBeDisabled();
      expect(toggle).toBeChecked();
    });

    it('clicking it forwards the new value to the parent', () => {
      useSettingsStore.setState({ localEmbeddingsModelReady: true });
      const props = makeProps();
      render(<EmbeddingsSettingsSection {...props} autoClassifyEnabled />);
      fireEvent.click(screen.getByLabelText('Enable auto-classification'));
      expect(props.onAutoClassifyEnabledChange).toHaveBeenCalledWith(false);
    });
  });
});
