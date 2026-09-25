import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import KeyValueRows from './KeyValueRows';
import type { KeyValueRow } from './KeyValueRows';

const rows: KeyValueRow[] = [
  { key: 'TOKEN', value: 'abc' },
  { key: 'MODE', value: 'dev' },
];

const envProps = {
  label: 'Environment variables',
  keyPlaceholder: 'NAME',
  valuePlaceholder: 'value',
  ariaPrefix: 'Env',
  addLabel: 'Add variable',
  errorTestId: 'mcp-env-error',
};

const headerProps = {
  label: 'Headers',
  keyPlaceholder: 'Header-Name',
  valuePlaceholder: 'value',
  ariaPrefix: 'Header',
  addLabel: 'Add header',
  errorTestId: 'mcp-headers-error',
};

const renderRows = (extra: Record<string, unknown> = {}, base = envProps) => {
  const onUpdateRow = vi.fn();
  const onRemoveRow = vi.fn();
  const onAddRow = vi.fn();
  const utils = render(
    <KeyValueRows rows={rows} {...base} onUpdateRow={onUpdateRow} onRemoveRow={onRemoveRow} onAddRow={onAddRow} {...extra} />,
  );
  return { utils, onUpdateRow, onRemoveRow, onAddRow };
};

describe('KeyValueRows (env instantiation)', () => {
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
    expect(screen.queryByTestId('mcp-env-error')).toBeNull();
    utils.rerender(
      <KeyValueRows
        rows={rows}
        {...envProps}
        error="Duplicate environment variable name"
        onUpdateRow={vi.fn()}
        onRemoveRow={vi.fn()}
        onAddRow={vi.fn()}
      />,
    );
    expect(screen.getByTestId('mcp-env-error')).toHaveTextContent('Duplicate environment variable name');
  });
});

describe('KeyValueRows (headers instantiation)', () => {
  it('renders the Headers label and rows using the header-scoped aria-labels', () => {
    const { utils } = renderRows({}, headerProps);
    expect(screen.getByText('Headers')).toBeTruthy();
    expect(utils.container.querySelector('input[aria-label="Header 1 key"]')).toHaveValue('TOKEN');
    expect(utils.container.querySelector('input[aria-label="Header 1 value"]')).toHaveValue('abc');
  });

  it('"Add header" calls onAddRow', () => {
    const { onAddRow } = renderRows({}, headerProps);
    fireEvent.click(screen.getByRole('button', { name: /Add header/ }));
    expect(onAddRow).toHaveBeenCalledTimes(1);
  });

  it('the per-row delete button uses the header-scoped aria-label', () => {
    const { onRemoveRow } = renderRows({}, headerProps);
    fireEvent.click(screen.getByLabelText('Remove header 1'));
    expect(onRemoveRow).toHaveBeenCalledWith(0);
  });

  it('shows the header-scoped error and optional helper text', () => {
    renderRows(
      { error: 'Duplicate header name', helperText: 'The API key wins over a custom Authorization header.' },
      headerProps,
    );
    expect(screen.getByTestId('mcp-headers-error')).toHaveTextContent('Duplicate header name');
    expect(screen.getByText('The API key wins over a custom Authorization header.')).toBeInTheDocument();
  });
});
