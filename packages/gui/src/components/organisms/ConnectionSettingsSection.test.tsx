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
  localApiKeyExpression: '',
  onApiKeyExpressionChange: vi.fn(),
  onApiKeyExpressionCleared: vi.fn(),
  localFirstChunkTimeout: '300',
  onFirstChunkTimeoutChange: vi.fn(),
  onFirstChunkTimeoutBlur: vi.fn(),
  isTesting: false,
  onTest: vi.fn(),
  lastCheck: null as EndpointCheckResult | null,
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

  it('edits the response timeout and saves on blur', () => {
    const props = makeProps();
    render(<ConnectionSettingsSection {...props} />);
    const field = screen.getByLabelText('Response timeout (seconds)');
    expect(field).toHaveValue('300');
    fireEvent.change(field, { target: { value: '600' } });
    expect(props.onFirstChunkTimeoutChange).toHaveBeenCalledWith('600');
    fireEvent.blur(field);
    expect(props.onFirstChunkTimeoutBlur).toHaveBeenCalled();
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

  it('shows the Expression checkbox and switches the key field to an expression input', () => {
    const props = { ...makeProps(), localApiKeyExpression: '${env:OPENAI_API_KEY}' };
    render(<ConnectionSettingsSection {...props} />);
    expect(screen.getByRole('checkbox', { name: 'API Key expression' })).toBeChecked();
    expect(screen.queryByLabelText('API Key')).toBeNull();
    fireEvent.change(screen.getByDisplayValue('${env:OPENAI_API_KEY}'), { target: { value: '${env:X}' } });
    expect(props.onApiKeyExpressionChange).toHaveBeenCalledWith('${env:X}');
  });

  it('prefers the main-process message in the failed-check alert', () => {
    render(<ConnectionSettingsSection {...makeProps()} lastCheck={{ ok: false, errorKind: 'auth-required', message: 'Failed to resolve API key expression: file not found: /k' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('file not found: /k');
  });
});
