import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AdvancedSettingsSection from './AdvancedSettingsSection';

const updateSetting = vi.fn();
const settings = { exposeAttachmentPaths: true, reasoningControlEnabled: false };

vi.mock('../../hooks/useSettings', () => ({ useSettings: () => ({ settings, update: updateSetting }) }));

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

  it('says on hover that the path leaves the machine', async () => {
    render(<AdvancedSettingsSection />);
    fireEvent.mouseOver(screen.getAllByLabelText('More info')[0]);
    await waitFor(() => {
      expect(screen.getByRole('tooltip')).toHaveTextContent(/home directory — is sent to your configured backend/);
    });
  });

  it('toggles the reasoning-control master switch', () => {
    render(<AdvancedSettingsSection />);
    fireEvent.click(screen.getByLabelText('Allow toggling reasoning per message'));
    expect(updateSetting).toHaveBeenCalledWith('reasoningControlEnabled', true);
  });
});
