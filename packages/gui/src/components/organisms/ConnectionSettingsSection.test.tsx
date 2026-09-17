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
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(props.onTest).toHaveBeenCalled();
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
});
