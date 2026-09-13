import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AddMcpDialog from './AddMcpDialog';
import type { NewMcpServerInput } from '../types';

const mockAddServer = vi.fn().mockResolvedValue(undefined);
const mockOnClose = vi.fn();

vi.mock('../stores/mcpStore', () => ({
  useMcpStore: (selector?: (s: unknown) => unknown) => {
    const state = { addServer: mockAddServer };
    return selector ? selector(state) : state;
  },
}));

const openDialog = () => render(<AddMcpDialog open onClose={() => mockOnClose()} />);

const selectType = (label: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: /Transport/ }));
  fireEvent.click(screen.getByRole('option', { name: label }));
};

describe('AddMcpDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAddServer.mockResolvedValue(undefined);
  });

  it('renders nothing when closed', () => {
    render(<AddMcpDialog open={false} onClose={() => mockOnClose()} />);
    expect(screen.queryByText('Add MCP Server')).not.toBeInTheDocument();
  });

  it('renders the form with the stdio transport by default', () => {
    openDialog();
    expect(screen.getByText('Add MCP Server')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Command')).toBeInTheDocument();
    expect(screen.queryByLabelText('URL')).not.toBeInTheDocument();
  });

  it('rejects an empty name with the field error and does not submit', () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'node x.js' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  it('rejects stdio without a command', () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('Command is required')).toBeInTheDocument();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  it('submits a valid stdio server with trimmed fields and closes', async () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Echo  ' } });
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: '  node x.js --flag ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
    expect(mockAddServer).toHaveBeenCalledWith({
      name: 'Echo',
      type: 'stdio',
      command: 'node x.js --flag',
      url: undefined,
      enabled: true,
    });
    await waitFor(() => expect(mockOnClose).toHaveBeenCalled());
  });

  it('switching to http swaps the Command field for a URL field', () => {
    openDialog();
    selectType('http(s)');
    expect(screen.queryByLabelText('Command')).not.toBeInTheDocument();
    expect(screen.getByLabelText('URL')).toBeInTheDocument();
  });

  it('rejects an invalid http url', () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
    selectType('http(s)');
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'not a url' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByText('URL is not a valid URL')).toBeInTheDocument();
    expect(mockAddServer).not.toHaveBeenCalled();
  });

  it('submits a valid http server with the url and no command', async () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beta' } });
    selectType('http(s)');
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'http://beta:9000/mcp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockAddServer).toHaveBeenCalledTimes(1));
    expect(mockAddServer).toHaveBeenCalledWith({
      name: 'Beta',
      type: 'http',
      command: undefined,
      url: 'http://beta:9000/mcp',
      enabled: true,
    } satisfies NewMcpServerInput);
  });

  it('cancel closes the dialog without submitting', () => {
    openDialog();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockOnClose).toHaveBeenCalled();
    expect(mockAddServer).not.toHaveBeenCalled();
  });
});
