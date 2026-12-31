import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { setEventsChannel } from '../../test/eventsChannel';
import ApiKeyField from './ApiKeyField';

const checkApiKeyExpression = vi.fn();

const makeProps = (over: Partial<React.ComponentProps<typeof ApiKeyField>> = {}) => ({
  id: 'api-key',
  label: 'API Key',
  secret: 'sk-1',
  onSecretChange: vi.fn(),
  expression: '',
  onExpressionChange: vi.fn(),
  onBlur: vi.fn(),
  onExpressionCleared: vi.fn(),
  ...over,
});

beforeEach(() => {
  checkApiKeyExpression.mockReset().mockResolvedValue({ ok: true });
  setEventsChannel({ checkApiKeyExpression });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('ApiKeyField', () => {
  it('starts in Secret mode: masked input, Expression unchecked', () => {
    render(<ApiKeyField {...makeProps()} />);
    expect(screen.getByLabelText('API Key')).toHaveAttribute('type', 'password');
    expect(screen.getByRole('checkbox', { name: 'API Key expression' })).not.toBeChecked();
  });

  it('ticking Expression swaps to a plain-text input and shows the (i) tooltip trigger', () => {
    render(<ApiKeyField {...makeProps()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'API Key expression' }));
    const input = screen.getByLabelText('API Key expression', { selector: 'input[type="text"]' });
    expect(input).toHaveAttribute('type', 'text');
    expect(screen.queryByLabelText('API Key')).toBeNull();
    expect(screen.getByLabelText('More info')).toBeInTheDocument();
  });

  it('starts in Expression mode when an expression is stored', () => {
    render(<ApiKeyField {...makeProps({ expression: '${env:K}' })} />);
    expect(screen.getByRole('checkbox', { name: 'API Key expression' })).toBeChecked();
  });

  it('unticking clears the expression (keeping the literal) and reports it', () => {
    const props = makeProps({ expression: '${env:K}' });
    render(<ApiKeyField {...props} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'API Key expression' }));
    expect(props.onExpressionChange).toHaveBeenCalledWith('');
    expect(props.onSecretChange).not.toHaveBeenCalled();
    expect(props.onExpressionCleared).toHaveBeenCalled();
  });

  it('reports typing and blur', () => {
    const props = makeProps({ expression: '${env:K}' });
    render(<ApiKeyField {...props} />);
    const input = screen.getByDisplayValue('${env:K}');
    fireEvent.change(input, { target: { value: '${env:L}' } });
    expect(props.onExpressionChange).toHaveBeenCalledWith('${env:L}');
    fireEvent.blur(input);
    expect(props.onBlur).toHaveBeenCalled();
  });

  it('shows ✓ Resolved / ⚠ reason from the main-process check (debounced)', async () => {
    vi.useFakeTimers();
    checkApiKeyExpression.mockResolvedValueOnce({ ok: false, reason: 'file not found: /x' });
    const { rerender } = render(<ApiKeyField {...makeProps({ expression: '${file:/x}' })} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(checkApiKeyExpression).toHaveBeenCalledWith('${file:/x}');
    expect(screen.getByRole('status')).toHaveTextContent('⚠ file not found: /x');
    rerender(<ApiKeyField {...makeProps({ expression: '${env:OK}' })} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(screen.getByRole('status')).toHaveTextContent('✓ Resolved');
  });
});
