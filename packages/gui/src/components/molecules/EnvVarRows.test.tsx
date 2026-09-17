import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import EnvVarRows from './EnvVarRows';
import type { EnvVarRow } from './EnvVarRows';

const rows: EnvVarRow[] = [
  { key: 'TOKEN', value: 'abc' },
  { key: 'MODE', value: 'dev' },
];

const renderRows = (extra: Record<string, unknown> = {}) => {
  const onUpdateRow = vi.fn();
  const onRemoveRow = vi.fn();
  const onAddRow = vi.fn();
  const utils = render(
    <EnvVarRows rows={rows} onUpdateRow={onUpdateRow} onRemoveRow={onRemoveRow} onAddRow={onAddRow} {...extra} />,
  );
  return { utils, onUpdateRow, onRemoveRow, onAddRow };
};

describe('EnvVarRows', () => {
  it('renders the label and one key/value pair per row', () => {
    const { utils } = renderRows();
    expect(screen.getByText('Environment variables')).toBeTruthy();
    expect(utils.container.querySelector('input[aria-label="Env 1 key"]')).toHaveValue('TOKEN');
    expect(utils.container.querySelector('input[aria-label="Env 1 value"]')).toHaveValue('abc');
    expect(utils.container.querySelector('input[aria-label="Env 2 key"]')).toHaveValue('MODE');
  });

  it('typing a key calls onUpdateRow(index, field, value)', () => {
    const { onUpdateRow } = renderRows();
    fireEvent.change(screen.getByLabelText('Env 1 key'), { target: { value: 'NEW' } });
    expect(onUpdateRow).toHaveBeenCalledWith(0, 'key', 'NEW');
  });

  it('typing a value calls onUpdateRow(index, field, value)', () => {
    const { onUpdateRow } = renderRows();
    fireEvent.change(screen.getByLabelText('Env 2 value'), { target: { value: 'prod' } });
    expect(onUpdateRow).toHaveBeenCalledWith(1, 'value', 'prod');
  });

  it('the per-row delete button calls onRemoveRow(index)', () => {
    const { onRemoveRow } = renderRows();
    fireEvent.click(screen.getByLabelText('Remove env 1'));
    expect(onRemoveRow).toHaveBeenCalledWith(0);
  });

  it('"Add variable" calls onAddRow', () => {
    const { onAddRow } = renderRows();
    fireEvent.click(screen.getByRole('button', { name: /Add variable/ }));
    expect(onAddRow).toHaveBeenCalledTimes(1);
  });

  it('shows the error text only when error is set', () => {
    const { utils } = renderRows();
    const { rerender } = utils;
    expect(screen.queryByTestId('mcp-env-error')).toBeNull();
    rerender(
      <EnvVarRows
        rows={rows}
        error="Environment variable keys cannot contain spaces."
        onUpdateRow={vi.fn()}
        onRemoveRow={vi.fn()}
        onAddRow={vi.fn()}
      />,
    );
    expect(screen.getByTestId('mcp-env-error')).toHaveTextContent('Environment variable keys cannot contain spaces.');
    expect(utils.container).toBeTruthy();
  });
});
