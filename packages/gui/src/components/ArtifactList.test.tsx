import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ArtifactList from './ArtifactList';
import type { ArtifactEvent, LRDChatAPI } from '../types';

const mockSendMessage = vi.fn();
vi.mock('../hooks/useChat', () => ({ useChat: () => ({ sendMessage: mockSendMessage }) }));

let artifacts: ArtifactEvent[] = [];
vi.mock('../stores/chatStore', () => ({
  useChatStore: (selector: (s: { artifacts: ArtifactEvent[] }) => unknown) => selector({ artifacts }),
}));

const pdf: ArtifactEvent = {
  sessionId: 's1',
  filename: 'umowa.pdf',
  mimeType: 'application/pdf',
  size: 2048,
  path: '/tmp/out/umowa.pdf',
};

const saveArtifact = vi.fn().mockResolvedValue(true);
const readArtifact = vi.fn().mockResolvedValue({
  name: 'umowa.pdf',
  mimeType: 'application/pdf',
  data: new Uint8Array([1, 2]),
});

beforeEach(() => {
  vi.clearAllMocks();
  artifacts = [];
  (window as unknown as { electron?: Partial<LRDChatAPI> }).electron = {
    saveArtifact,
    readArtifact,
  } as unknown as LRDChatAPI;
});

describe('ArtifactList', () => {
  it('renders nothing when the model produced no file', () => {
    const { container } = render(<ArtifactList />);
    expect(container.firstChild).toBeNull();
  });

  it('shows a produced file with its name and size', () => {
    artifacts = [pdf];
    render(<ArtifactList />);
    expect(screen.getByText('umowa.pdf')).toBeTruthy();
    expect(screen.getByText('2.0 KB')).toBeTruthy();
  });

  it('saves the file where the user picks, leaving the original in place', async () => {
    artifacts = [pdf];
    render(<ArtifactList />);
    fireEvent.click(screen.getByText('Save as…'));
    await waitFor(() => expect(saveArtifact).toHaveBeenCalledWith('/tmp/out/umowa.pdf', 'umowa.pdf'));
  });

  it('attaches the produced file back into the conversation', async () => {
    artifacts = [pdf];
    render(<ArtifactList />);
    fireEvent.click(screen.getByText('Attach'));
    await waitFor(() => expect(readArtifact).toHaveBeenCalledWith('/tmp/out/umowa.pdf'));
    await waitFor(() =>
      expect(mockSendMessage).toHaveBeenCalledWith('', [
        expect.objectContaining({ name: 'umowa.pdf', mimeType: 'application/pdf' }),
      ]),
    );
  });

  it('does not send anything when the file can no longer be read', async () => {
    artifacts = [pdf];
    readArtifact.mockResolvedValueOnce(null);
    render(<ArtifactList />);
    fireEvent.click(screen.getByText('Attach'));
    await waitFor(() => expect(readArtifact).toHaveBeenCalled());
    expect(mockSendMessage).not.toHaveBeenCalled();
  });
});
