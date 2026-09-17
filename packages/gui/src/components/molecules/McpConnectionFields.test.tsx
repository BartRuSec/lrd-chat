import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import McpConnectionFields from './McpConnectionFields';

const baseProps = {
  type: 'stdio' as const,
  onTypeChange: vi.fn(),
  name: '',
  onNameChange: vi.fn(),
  command: '',
  onCommandChange: vi.fn(),
  url: '',
  onUrlChange: vi.fn(),
  errors: {},
};

describe('McpConnectionFields', () => {
  it('renders the Transport select, Name and Command fields in stdio mode', () => {
    render(<McpConnectionFields {...baseProps} />);
    expect(screen.getByRole('combobox', { name: /Transport/ })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Command')).toBeInTheDocument();
    expect(screen.queryByLabelText('URL')).not.toBeInTheDocument();
  });

  it('renders the URL field instead of Command in http mode', () => {
    render(<McpConnectionFields {...baseProps} type="http" />);
    expect(screen.getByLabelText('URL')).toBeInTheDocument();
    expect(screen.queryByLabelText('Command')).not.toBeInTheDocument();
  });

  it('switching the Transport select calls onTypeChange', () => {
    const onTypeChange = vi.fn();
    render(<McpConnectionFields {...baseProps} onTypeChange={onTypeChange} />);
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Transport/ }));
    fireEvent.click(screen.getByRole('option', { name: 'http(s)' }));
    expect(onTypeChange).toHaveBeenCalledWith('http');
  });

  it('typing in Name calls onNameChange', () => {
    const onNameChange = vi.fn();
    render(<McpConnectionFields {...baseProps} onNameChange={onNameChange} />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    expect(onNameChange).toHaveBeenCalledWith('Echo');
  });

  it('typing in Command/URL calls the matching change handler per transport', () => {
    const onCommandChange = vi.fn();
    const onUrlChange = vi.fn();
    render(
      <McpConnectionFields
        {...baseProps}
        onCommandChange={onCommandChange}
        onUrlChange={onUrlChange}
      />,
    );
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    expect(onCommandChange).toHaveBeenCalledWith('node x.js');
    expect(onUrlChange).not.toHaveBeenCalled();
  });

  it('renders the name error as helper text with the error state', () => {
    render(<McpConnectionFields {...baseProps} errors={{ name: 'Name is required' }} />);
    const name = screen.getByLabelText('Name');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Name is required')).toBeInTheDocument();
  });
});
