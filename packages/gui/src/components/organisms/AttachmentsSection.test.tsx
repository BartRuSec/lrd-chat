import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AttachmentsSection from './AttachmentsSection';

const updateSetting = vi.fn();
const settings = { exposeAttachmentPaths: true, updateSetting };

vi.mock('../../hooks/useSettings', () => ({ useSettings: () => settings }));

beforeEach(() => {
  vi.clearAllMocks();
  settings.exposeAttachmentPaths = true;
});

describe('AttachmentsSection', () => {
  it('offers exactly one switch — everything else is automatic', () => {
    render(<AttachmentsSection />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  });

  it('toggles path exposure', () => {
    render(<AttachmentsSection />);
    fireEvent.click(screen.getByLabelText('Tell the model where files are'));
    expect(updateSetting).toHaveBeenCalledWith('exposeAttachmentPaths', false);
  });

  it('says plainly that the path leaves the machine', () => {
    render(<AttachmentsSection />);
    expect(screen.getByText(/home directory — is sent to your configured backend/)).toBeTruthy();
  });
});
