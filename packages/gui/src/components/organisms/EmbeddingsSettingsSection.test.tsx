import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { renderSettled } from '../../test/renderSettled';
import EmbeddingsSettingsSection from './EmbeddingsSettingsSection';
import type { LocalEmbeddingModelStatus } from '../../types';
import { setEventsChannel } from '../../test/eventsChannel';
import { settingsSnapshot as buildSnapshot } from '../../test/settingsSnapshot';

const MODELS: LocalEmbeddingModelStatus[] = [
  { id: 'Xenova/multilingual-e5-small', label: 'Multilingual (recommended)', approxSizeMb: 118, languageNote: '~100 languages', downloaded: false },
  { id: 'Xenova/all-MiniLM-L6-v2', label: 'English (smallest)', approxSizeMb: 23, languageNote: 'English', downloaded: true },
];

const settingsSnapshot = (ready: boolean) =>
  buildSnapshot({
    temperature: 0,
    maxTokens: 0,
    embeddingsProvider: 'local',
    localEmbeddingsModelId: 'Xenova/multilingual-e5-small',
    localEmbeddingsModelReady: ready,
  });

const mockListModels = vi.fn().mockResolvedValue(MODELS);
const mockGetSettings = vi.fn();
const mockDownloadModel = vi.fn().mockResolvedValue(undefined);
const mockOnProgress = vi.fn(() => () => {});
const mockCheckEligibility = vi.fn().mockResolvedValue({ eligible: false, qualifyingCategoryCount: 0, totalLabeledSessions: 0, perCategory: [] });
const mockCalibrateMatching = vi.fn();
const mockRefreshCentroids = vi.fn().mockResolvedValue(undefined);
let rebuildStatusListener: ((status: { pendingCount: number }) => void) | null = null;
const mockOnCentroidRebuildStatus = vi.fn((cb: (status: { pendingCount: number }) => void) => {
  rebuildStatusListener = cb;
  return () => {
    rebuildStatusListener = null;
  };
});

setEventsChannel({
  listLocalEmbeddingModels: mockListModels,
  getSettings: mockGetSettings,
  downloadLocalEmbeddingModel: mockDownloadModel,
  onEmbedDownloadProgress: mockOnProgress,
  checkCalibrationEligibility: mockCheckEligibility,
  calibrateMatching: mockCalibrateMatching,
  onCentroidRebuildStatus: mockOnCentroidRebuildStatus,
  refreshCentroids: mockRefreshCentroids,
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
    mockCheckEligibility.mockResolvedValue({ eligible: false, qualifyingCategoryCount: 0, totalLabeledSessions: 0, perCategory: [] });
    mockRefreshCentroids.mockResolvedValue(undefined);
    rebuildStatusListener = null;
    // Readiness is main-process-owned: the component's mount-time `settings:get`
    // fetch carries `localEmbeddingsModelReady` — default to "not ready".
    mockGetSettings.mockResolvedValue(settingsSnapshot(false));
  });

  it('renders the Local/API toggle defaulting to Local, with the model Select and a Download button', async () => {
    await renderSettled(<EmbeddingsSettingsSection {...makeProps()} />);
    expect(screen.getByRole('button', { name: 'Local' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'API' })).toBeInTheDocument();
    await waitFor(() => expect(mockListModels).toHaveBeenCalled());
    expect(screen.getByLabelText('Local model')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
  });

  it('shows a single "Downloaded" indicator (the button itself, recolored) for an already-downloaded model', async () => {
    await renderSettled(<EmbeddingsSettingsSection {...makeProps()} localEmbeddingsModelId="Xenova/all-MiniLM-L6-v2" />);
    await waitFor(() => expect(mockListModels).toHaveBeenCalled());
    expect(screen.getAllByText('Downloaded')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Downloaded' })).not.toBeDisabled();
  });

  it('clicking Download calls downloadLocalEmbeddingModel and refreshes readiness on completion', async () => {
    await renderSettled(<EmbeddingsSettingsSection {...makeProps()} />);
    await waitFor(() => expect(mockListModels).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: 'Download' }));

    expect(mockDownloadModel).toHaveBeenCalledWith('Xenova/multilingual-e5-small');
    await waitFor(() => expect(mockGetSettings).toHaveBeenCalledTimes(2)); // mount read + post-download refresh
  });

  it('switching to API mode shows the manual model-id text field instead of the picker', async () => {
    await renderSettled(<EmbeddingsSettingsSection {...makeProps()} embeddingsProvider="api" />);
    expect(screen.getByLabelText('Embeddings model')).toBeInTheDocument();
    expect(screen.queryByLabelText('Local model')).not.toBeInTheDocument();
  });

  it('the API toggle option is disabled on an Anthropic connection', async () => {
    await renderSettled(<EmbeddingsSettingsSection {...makeProps()} apiType="anthropic" />);
    expect(screen.getByRole('button', { name: 'API' })).toBeDisabled();
  });

  it('the API text field forwards change/blur to the parent-owned local state', async () => {
    const props = makeProps();
    await renderSettled(<EmbeddingsSettingsSection {...props} embeddingsProvider="api" />);
    const field = screen.getByLabelText('Embeddings model');
    fireEvent.change(field, { target: { value: 'text-embedding-3-small' } });
    expect(props.onApiEmbeddingsModelChange).toHaveBeenCalledWith('text-embedding-3-small');
    fireEvent.blur(field);
    expect(props.onApiEmbeddingsModelBlur).toHaveBeenCalled();
  });

  it('clicking the Local/API toggle calls onEmbeddingsProviderChange directly when few sessions are categorized, and eagerly refreshes centroids', async () => {
    const props = makeProps();
    await renderSettled(<EmbeddingsSettingsSection {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'API' }));
    expect(props.onEmbeddingsProviderChange).toHaveBeenCalledWith('api');
    // commitSwitch awaits the settings write (IPC) before re-embedding.
    await waitFor(() => expect(mockRefreshCentroids).toHaveBeenCalledTimes(1));
  });

  describe('confirming a model/provider switch above the session-count threshold', () => {
    const manySessions = { eligible: false, qualifyingCategoryCount: 1, totalLabeledSessions: 0, perCategory: [{ categoryId: 'c1', count: 100 }] };

    it('switching the local model id opens a confirm dialog instead of applying immediately', async () => {
      mockCheckEligibility.mockResolvedValue(manySessions);
      const props = makeProps();
      await renderSettled(<EmbeddingsSettingsSection {...props} />);
      await waitFor(() => expect(mockCheckEligibility).toHaveBeenCalled());

      fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Local model' }));
      fireEvent.click(screen.getByRole('option', { name: /English \(smallest\)/ }));

      expect(props.onLocalEmbeddingsModelIdChange).not.toHaveBeenCalled();
      expect(screen.getByTestId('switch-embeddings-model-confirm')).toBeInTheDocument();
    });

    it('"Switch anyway" applies the pending change and closes the dialog', async () => {
      mockCheckEligibility.mockResolvedValue(manySessions);
      const props = makeProps();
      await renderSettled(<EmbeddingsSettingsSection {...props} />);
      await waitFor(() => expect(mockCheckEligibility).toHaveBeenCalled());

      fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Local model' }));
      fireEvent.click(screen.getByRole('option', { name: /English \(smallest\)/ }));
      fireEvent.click(screen.getByTestId('switch-embeddings-model-confirm'));

      expect(props.onLocalEmbeddingsModelIdChange).toHaveBeenCalledWith('Xenova/all-MiniLM-L6-v2');
      await waitFor(() => expect(screen.queryByTestId('switch-embeddings-model-confirm')).not.toBeInTheDocument());
    });

    it('Cancel leaves the setting untouched', async () => {
      mockCheckEligibility.mockResolvedValue(manySessions);
      const props = makeProps();
      await renderSettled(<EmbeddingsSettingsSection {...props} />);
      await waitFor(() => expect(mockCheckEligibility).toHaveBeenCalled());

      fireEvent.click(screen.getByRole('button', { name: 'API' }));
      expect(screen.getByTestId('switch-embeddings-model-confirm')).toBeInTheDocument();

      fireEvent.click(screen.getByText('Cancel'));

      expect(props.onEmbeddingsProviderChange).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByTestId('switch-embeddings-model-confirm')).not.toBeInTheDocument());
    });
  });

  it('is a plain decimal text field (no native number-spinner), forwarding a clamped value to the parent', async () => {
    const props = makeProps();
    await renderSettled(<EmbeddingsSettingsSection {...props} />);
    const field = screen.getByLabelText('Match confidence threshold');
    expect(field).not.toHaveAttribute('type', 'number');
    fireEvent.change(field, { target: { value: '0.6' } });
    expect(props.onMatchThresholdChange).toHaveBeenCalledWith(0.6);
    fireEvent.change(field, { target: { value: '1.5' } });
    expect(props.onMatchThresholdChange).toHaveBeenCalledWith(1);
  });

  it('strips non-numeric characters as they are typed, so a trailing decimal point is preserved mid-edit', async () => {
    const props = makeProps();
    await renderSettled(<EmbeddingsSettingsSection {...props} matchThreshold={0.4} />);
    const field = screen.getByLabelText('Match confidence threshold');
    fireEvent.change(field, { target: { value: 'abc0.8xyz' } });
    expect(field).toHaveValue('0.8');
    // Typing a trailing "." is kept on screen (not yet a complete number) instead of being
    // snapped back by the committed prop round-tripping through `Number(...)`.
    fireEvent.change(field, { target: { value: '0.' } });
    expect(field).toHaveValue('0.');
    expect(props.onMatchThresholdChange).not.toHaveBeenCalledWith(NaN);
  });

  it('editing the match margin field forwards a clamped value to the parent; a minus sign cannot be typed at all (margin is never negative)', async () => {
    const props = makeProps();
    await renderSettled(<EmbeddingsSettingsSection {...props} />);
    const field = screen.getByLabelText('Auto-classify match margin');
    expect(field).not.toHaveAttribute('type', 'number');
    fireEvent.change(field, { target: { value: '0.02' } });
    expect(props.onMatchMarginChange).toHaveBeenCalledWith(0.02);
    fireEvent.change(field, { target: { value: '-1' } });
    expect(field).toHaveValue('1'); // the "-" was stripped, not parsed-then-clamped
    expect(props.onMatchMarginChange).toHaveBeenCalledWith(1);
  });

  describe('master auto-classify switch', () => {
    it('is enabled and checked from the setting alone, even when no embeddings backend is ready', async () => {
      await renderSettled(<EmbeddingsSettingsSection {...makeProps()} autoClassifyEnabled />);
      const toggle = screen.getByLabelText('Enable auto-classification');
      expect(toggle).not.toBeDisabled();
      expect(toggle).toBeChecked();
    });

    it('hides all related settings when switched off, leaving only the switch', async () => {
      await renderSettled(<EmbeddingsSettingsSection {...makeProps()} autoClassifyEnabled={false} />);
      const toggle = screen.getByLabelText('Enable auto-classification');
      expect(toggle).not.toBeDisabled();
      expect(toggle).not.toBeChecked();
      expect(screen.queryByText('Local')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Match confidence threshold')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Auto-classify match margin')).not.toBeInTheDocument();
      expect(screen.queryByTestId('calibrate-match-button')).not.toBeInTheDocument();
    });

    it('clicking it forwards the new value to the parent', async () => {
      mockGetSettings.mockResolvedValue(settingsSnapshot(true));
      const props = makeProps();
      await renderSettled(<EmbeddingsSettingsSection {...props} autoClassifyEnabled />);
      const toggle = screen.getByLabelText('Enable auto-classification');
      fireEvent.click(toggle);
      expect(props.onAutoClassifyEnabledChange).toHaveBeenCalledWith(false);
    });
  });

  describe('background centroid rebuild indicator', () => {
    it('is hidden while nothing is pending, appears once a rebuild is reported, and disappears once it clears', async () => {
      await renderSettled(<EmbeddingsSettingsSection {...makeProps()} />);
      expect(screen.queryByTestId('centroid-rebuild-indicator')).not.toBeInTheDocument();

      act(() => rebuildStatusListener?.({ pendingCount: 2 }));
      expect(screen.getByTestId('centroid-rebuild-indicator')).toBeInTheDocument();
      expect(screen.getByText('Re-indexing 2 categories…')).toBeInTheDocument();

      act(() => rebuildStatusListener?.({ pendingCount: 0 }));
      expect(screen.queryByTestId('centroid-rebuild-indicator')).not.toBeInTheDocument();
    });

    it('uses the singular "category" for a count of one', async () => {
      await renderSettled(<EmbeddingsSettingsSection {...makeProps()} />);
      act(() => rebuildStatusListener?.({ pendingCount: 1 }));
      expect(screen.getByText('Re-indexing 1 category…')).toBeInTheDocument();
    });
  });

  describe('Calibration', () => {
    it('is disabled when there is not enough categorized data yet', async () => {
      await renderSettled(<EmbeddingsSettingsSection {...makeProps()} />);
      await waitFor(() => expect(mockCheckEligibility).toHaveBeenCalled());
      expect(screen.getByTestId('calibrate-match-button')).toBeDisabled();
    });

    it('stays disabled with its own reason when data is sufficient but no embeddings backend is ready', async () => {
      mockCheckEligibility.mockResolvedValue({ eligible: true, qualifyingCategoryCount: 2, totalLabeledSessions: 20, perCategory: [] });
      await renderSettled(<EmbeddingsSettingsSection {...makeProps()} />);
      await waitFor(() => expect(mockCheckEligibility).toHaveBeenCalled());
      expect(screen.getByTestId('calibrate-match-button')).toBeDisabled();
    });

    it('is enabled once eligible AND an embeddings backend is ready, and running it shows the proposed values', async () => {
      mockGetSettings.mockResolvedValue(settingsSnapshot(true));
      mockCheckEligibility.mockResolvedValue({ eligible: true, qualifyingCategoryCount: 2, totalLabeledSessions: 20, perCategory: [] });
      mockCalibrateMatching.mockResolvedValue({
        eligible: true,
        result: { proposedThreshold: 0.83, proposedMargin: 0.01, sampleSize: 20, current: { correct: 15, wrong: 2, skipped: 3 }, proposed: { correct: 18, wrong: 0, skipped: 2 } },
      });
      await renderSettled(<EmbeddingsSettingsSection {...makeProps()} />);
      await waitFor(() => expect(screen.getByTestId('calibrate-match-button')).not.toBeDisabled());

      fireEvent.click(screen.getByTestId('calibrate-match-button'));
      expect(mockCalibrateMatching).toHaveBeenCalled();
      await waitFor(() => expect(screen.getByTestId('calibrate-dialog-apply')).toBeInTheDocument());
      expect(screen.getByText(/20 already-categorized chats/)).toBeInTheDocument();
    });

    it('Apply forwards the proposed threshold/margin to the parent and closes the dialog', async () => {
      mockGetSettings.mockResolvedValue(settingsSnapshot(true));
      mockCheckEligibility.mockResolvedValue({ eligible: true, qualifyingCategoryCount: 2, totalLabeledSessions: 20, perCategory: [] });
      mockCalibrateMatching.mockResolvedValue({
        eligible: true,
        result: { proposedThreshold: 0.83, proposedMargin: 0.01, sampleSize: 20, current: { correct: 15, wrong: 2, skipped: 3 }, proposed: { correct: 18, wrong: 0, skipped: 2 } },
      });
      const props = makeProps();
      await renderSettled(<EmbeddingsSettingsSection {...props} />);
      await waitFor(() => expect(screen.getByTestId('calibrate-match-button')).not.toBeDisabled());
      fireEvent.click(screen.getByTestId('calibrate-match-button'));
      await waitFor(() => expect(screen.getByTestId('calibrate-dialog-apply')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('calibrate-dialog-apply'));

      expect(props.onMatchThresholdChange).toHaveBeenCalledWith(0.83);
      expect(props.onMatchMarginChange).toHaveBeenCalledWith(0.01);
      await waitFor(() => expect(screen.queryByTestId('calibrate-dialog-apply')).not.toBeInTheDocument());
    });
  });
});
