import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import AttachmentsSection from './AttachmentsSection';
import type { FileHandler, LRDChatAPI } from '../types';

const updateSetting = vi.fn();
const settings = {
  autoPreprocess: true,
  exposeAttachmentPaths: true,
  disabledFileHandlers: [] as string[],
  updateSetting,
};

vi.mock('../hooks/useSettings', () => ({ useSettings: () => settings }));
const statuses = new Map();
vi.mock('../stores/mcpStore', () => ({
  useMcpStore: (selector: (s: { statuses: Map<string, unknown> }) => unknown) => selector({ statuses }),
}));

const tika: FileHandler = {
  mimePattern: 'pdf, docx, xlsx, …',
  serverId: 's1',
  serverName: 'Tika',
  toolName: 'Extract_Text_from_Document',
  pathArg: 'input_file_path',
};

const setHandlers = (handlers: FileHandler[]): void => {
  (window as unknown as { electron?: Partial<LRDChatAPI> }).electron = {
    detectFileHandlers: vi.fn().mockResolvedValue(handlers),
  } as unknown as LRDChatAPI;
};

beforeEach(() => {
  vi.clearAllMocks();
  settings.disabledFileHandlers = [];
  setHandlers([]);
});

describe('AttachmentsSection', () => {
  it('says plainly when no server can read documents', async () => {
    render(<AttachmentsSection />);
    expect(await screen.findByTestId('no-file-handlers')).toBeTruthy();
  });

  it('lists a detected handler with the argument it fills', async () => {
    setHandlers([tika]);
    render(<AttachmentsSection />);
    await waitFor(() => expect(screen.getByText(/Extract_Text_from_Document/)).toBeTruthy());
    expect(screen.getByText(/input_file_path/)).toBeTruthy();
  });

  it('switching a handler off records it by server id and tool name', async () => {
    setHandlers([tika]);
    render(<AttachmentsSection />);
    const toggle = await screen.findByLabelText('Use Extract_Text_from_Document');
    fireEvent.click(toggle);
    // Keyed on {serverId, toolName} — a renamed server must not orphan it.
    expect(updateSetting).toHaveBeenCalledWith('disabledFileHandlers', [
      's1::Extract_Text_from_Document',
    ]);
  });

  it('switching it back on removes the entry', async () => {
    settings.disabledFileHandlers = ['s1::Extract_Text_from_Document'];
    setHandlers([tika]);
    render(<AttachmentsSection />);
    const toggle = await screen.findByLabelText('Use Extract_Text_from_Document');
    fireEvent.click(toggle);
    expect(updateSetting).toHaveBeenCalledWith('disabledFileHandlers', []);
  });

  it('toggles the two attachment settings', async () => {
    render(<AttachmentsSection />);
    await screen.findByTestId('no-file-handlers');
    fireEvent.click(screen.getByLabelText('Extract text automatically'));
    expect(updateSetting).toHaveBeenCalledWith('autoPreprocess', false);
    fireEvent.click(screen.getByLabelText('Tell the model where files are'));
    expect(updateSetting).toHaveBeenCalledWith('exposeAttachmentPaths', false);
  });

  it('degrades quietly when detection is unavailable', async () => {
    (window as unknown as { electron?: unknown }).electron = {
      detectFileHandlers: vi.fn().mockRejectedValue(new Error('no ipc')),
    };
    render(<AttachmentsSection />);
    expect(await screen.findByTestId('no-file-handlers')).toBeTruthy();
  });
});
