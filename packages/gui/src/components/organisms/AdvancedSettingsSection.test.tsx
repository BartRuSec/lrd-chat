import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AdvancedSettingsSection from './AdvancedSettingsSection';

const updateSetting = vi.fn();
const settings = { exposeAttachmentPaths: true, reasoningControlEnabled: false, updateSetting };

vi.mock('../../hooks/useSettings', () => ({ useSettings: () => settings }));

beforeEach(() => {
  vi.clearAllMocks();
  settings.exposeAttachmentPaths = true;
  settings.reasoningControlEnabled = false;
});

describe('AdvancedSettingsSection', () => {
  it('offers exactly two switches', () => {
    render(<AdvancedSettingsSection />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  });

  it('toggles path exposure', () => {
    render(<AdvancedSettingsSection />);
    fireEvent.click(screen.getByLabelText('Tell the model where files are'));
    expect(updateSetting).toHaveBeenCalledWith('exposeAttachmentPaths', false);
  });

  it('says plainly that the path leaves the machine', () => {
    render(<AdvancedSettingsSection />);
    expect(screen.getByText(/home directory — is sent to your configured backend/)).toBeTruthy();
  });

  it('toggles the reasoning-control master switch', () => {
    render(<AdvancedSettingsSection />);
    fireEvent.click(screen.getByLabelText('Allow toggling reasoning per message'));
    expect(updateSetting).toHaveBeenCalledWith('reasoningControlEnabled', true);
  });
});
