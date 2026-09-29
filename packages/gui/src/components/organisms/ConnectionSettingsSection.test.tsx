import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ConnectionSettingsSection from './ConnectionSettingsSection';
import type { EndpointCheckResult } from '../../types';

const makeProps = () => ({
  localEndpoint: 'http://localhost:8000/v1',
  onEndpointChange: vi.fn(),
  onEndpointBlur: vi.fn(),
  endpointError: false,
  apiType: 'openai' as const,
  onApiTypeChange: vi.fn(),
  localApiKey: 'key',
  onApiKeyChange: vi.fn(),
  onApiKeyBlur: vi.fn(),
  isTesting: false,
  onTest: vi.fn(),
  lastCheck: null as EndpointCheckResult | null,
  localEmbeddingsModel: '',
  onEmbeddingsModelChange: vi.fn(),
  onEmbeddingsModelBlur: vi.fn(),
  availableModelIds: [] as string[],
});

describe('ConnectionSettingsSection', () => {
  it('renders the endpoint, api-type and api-key fields plus the Test button', () => {
    render(<ConnectionSettingsSection {...makeProps()} />);
    expect(screen.getByLabelText('API Endpoint')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /API type/ })).toBeInTheDocument();
    expect(screen.getByLabelText('API Key')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeInTheDocument();
  });

  it('change / blur / test callbacks fire', () => {
    const props = makeProps();
    render(<ConnectionSettingsSection {...props} />);
    fireEvent.change(screen.getByLabelText('API Endpoint'), { target: { value: 'http://x/v1' } });
    expect(props.onEndpointChange).toHaveBeenCalledWith('http://x/v1');
    fireEvent.blur(screen.getByLabelText('API Endpoint'));
    expect(props.onEndpointBlur).toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'k2' } });
    expect(props.onApiKeyChange).toHaveBeenCalledWith('k2');
    fireEvent.blur(screen.getByLabelText('API Key'));
    expect(props.onApiKeyBlur).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(props.onTest).toHaveBeenCalled();
  });

  it('toggles the API key field between masked and plain text', () => {
    render(<ConnectionSettingsSection {...makeProps()} />);
    const apiKeyInput = screen.getByLabelText('API Key') as HTMLInputElement;
    expect(apiKeyInput).toHaveAttribute('type', 'password');

    fireEvent.click(screen.getByRole('button', { name: 'Show API key' }));
    expect(apiKeyInput).toHaveAttribute('type', 'text');

    fireEvent.click(screen.getByRole('button', { name: 'Hide API key' }));
    expect(apiKeyInput).toHaveAttribute('type', 'password');
  });

  it('shows the error border when endpointError is set', () => {
    render(<ConnectionSettingsSection {...makeProps()} endpointError />);
    expect(screen.getByLabelText('API Endpoint')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows the last-check alert for a failed probe', () => {
    render(
      <ConnectionSettingsSection
        {...makeProps()}
        lastCheck={{ ok: false, errorKind: 'invalid-url' }}
      />,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('the embeddings model field is editable for an openai connection', () => {
    const props = makeProps();
    render(<ConnectionSettingsSection {...props} localEmbeddingsModel="text-embedding-3-small" />);
    const field = screen.getByLabelText('Embeddings model') as HTMLInputElement;
    expect(field).not.toBeDisabled();
    expect(field.value).toBe('text-embedding-3-small');
    fireEvent.change(field, { target: { value: 'other-model' } });
    expect(props.onEmbeddingsModelChange).toHaveBeenCalledWith('other-model');
  });

  it('the embeddings model field is disabled for an anthropic connection — Anthropic has no embeddings API', () => {
    render(<ConnectionSettingsSection {...makeProps()} apiType="anthropic" localEmbeddingsModel="text-embedding-3-small" />);
    expect(screen.getByLabelText('Embeddings model')).toBeDisabled();
  });

  it('offers this connection’s fetched model ids as pickable options, without restricting typed input to them', () => {
    const props = makeProps();
    render(
      <ConnectionSettingsSection
        {...props}
        availableModelIds={['gpt-4o', 'bge-small-en']}
      />,
    );
    const field = screen.getByLabelText('Embeddings model') as HTMLInputElement;
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'bge' } });
    expect(props.onEmbeddingsModelChange).toHaveBeenCalledWith('bge');
    expect(screen.getByRole('option', { name: 'bge-small-en' })).toBeInTheDocument();

    // freeSolo: a value absent from the list is still accepted, not rejected.
    fireEvent.change(field, { target: { value: 'a-model-the-endpoint-does-not-list' } });
    expect(props.onEmbeddingsModelChange).toHaveBeenCalledWith('a-model-the-endpoint-does-not-list');
  });

  it('still calls the blur handler through the Autocomplete wrapper', () => {
    const props = makeProps();
    render(<ConnectionSettingsSection {...props} availableModelIds={['gpt-4o']} />);
    const field = screen.getByLabelText('Embeddings model');
    fireEvent.blur(field);
    expect(props.onEmbeddingsModelBlur).toHaveBeenCalled();
  });
});
