import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CustomModelField from './CustomModelField';

const renderField = (value = 'meta/llama', extra: Record<string, unknown> = {}) => {
  const onChange = vi.fn();
  const onLoad = vi.fn();
  const onCancel = vi.fn();
  render(<CustomModelField value={value} onChange={onChange} onLoad={onLoad} onCancel={onCancel} {...extra} />);
  return { onChange, onLoad, onCancel };
};

describe('CustomModelField', () => {
  it('renders the model-name input with the locked placeholder', () => {
    render(<CustomModelField value="" onChange={vi.fn()} onLoad={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByPlaceholderText('e.g. meta/llama-3.1-405b-instruct')).toBeTruthy();
  });

  it('onChange forwards typed values', () => {
    const { onChange } = renderField();
    fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'abc' } });
    expect(onChange).toHaveBeenCalledWith('abc');
  });

  it('Load model button calls onLoad', () => {
    const { onLoad } = renderField();
    fireEvent.click(screen.getByRole('button', { name: 'Load model' }));
    expect(onLoad).toHaveBeenCalledTimes(1);
  });

  it('Enter in the input calls onLoad', () => {
    const { onLoad } = renderField();
    fireEvent.keyDown(screen.getByLabelText('Model name'), { key: 'Enter' });
    expect(onLoad).toHaveBeenCalledTimes(1);
  });

  it('Cancel calls onCancel', () => {
    const { onCancel } = renderField();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('Load model is disabled when the value is blank', () => {
    renderField('   ');
    expect(screen.getByRole('button', { name: 'Load model' })).toBeDisabled();
  });
});
