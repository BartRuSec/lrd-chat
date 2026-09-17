import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import GenerationSettingsSection from './GenerationSettingsSection';

const makeProps = () => ({
  localSystemPrompt: 'Be nice',
  onSystemPromptChange: vi.fn(),
  temperature: 0.7,
  onTemperatureChange: vi.fn(),
  localMaxTokens: '4096',
  onMaxTokensChange: vi.fn(),
  maxTokensError: false,
  localContextTokens: '8192',
  onContextTokensChange: vi.fn(),
  onBlur: vi.fn(),
});

describe('GenerationSettingsSection', () => {
  it('renders prompt, temperature, max-tokens and context fields', () => {
    render(<GenerationSettingsSection {...makeProps()} />);
    expect(screen.getByLabelText('System Prompt')).toBeInTheDocument();
    expect(screen.getByText('Temperature: 0.7')).toBeInTheDocument();
    expect(screen.getByLabelText('Max Tokens')).toBeInTheDocument();
    expect(screen.getByLabelText('Context Window (tokens)')).toBeInTheDocument();
  });

  it('change callbacks fire with the field values', () => {
    const props = makeProps();
    render(<GenerationSettingsSection {...props} />);
    fireEvent.change(screen.getByLabelText('System Prompt'), { target: { value: 'Be terse' } });
    expect(props.onSystemPromptChange).toHaveBeenCalledWith('Be terse');
    fireEvent.change(screen.getByLabelText('Max Tokens'), { target: { value: '2048' } });
    expect(props.onMaxTokensChange).toHaveBeenCalledWith('2048');
    fireEvent.change(screen.getByLabelText('Context Window (tokens)'), { target: { value: '4096' } });
    expect(props.onContextTokensChange).toHaveBeenCalledWith('4096');
  });

  it('onBlur fires when a token field is blurred', () => {
    const props = makeProps();
    render(<GenerationSettingsSection {...props} />);
    fireEvent.blur(screen.getByLabelText('Max Tokens'));
    expect(props.onBlur).toHaveBeenCalled();
  });

  it('shows the error border when maxTokensError is set', () => {
    render(<GenerationSettingsSection {...makeProps()} maxTokensError />);
    expect(screen.getByLabelText('Max Tokens')).toHaveAttribute('aria-invalid', 'true');
  });
});
