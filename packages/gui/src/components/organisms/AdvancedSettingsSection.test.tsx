import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DEFAULT_MCP_ENV_BLOCKLIST } from '@lrd-chat/shared/constants';
import AdvancedSettingsSection from './AdvancedSettingsSection';

const updateSetting = vi.fn();
const settings: { exposeAttachmentPaths: boolean; reasoningControlEnabled: boolean; mcpEnvBlocklist?: string } = {
  exposeAttachmentPaths: true,
  reasoningControlEnabled: false,
};

vi.mock('../../hooks/useSettings', () => ({ useSettings: () => ({ settings, update: updateSetting }) }));

beforeEach(() => {
  vi.clearAllMocks();
  settings.exposeAttachmentPaths = true;
  settings.reasoningControlEnabled = false;
  settings.mcpEnvBlocklist = undefined;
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

  describe('MCP environment blocklist', () => {
    const field = (): HTMLInputElement => screen.getByLabelText('MCP environment blocklist') as HTMLInputElement;

    it('shows the default list when nothing is stored', () => {
      render(<AdvancedSettingsSection />);
      expect(field().value).toBe(DEFAULT_MCP_ENV_BLOCKLIST);
    });

    it('saves an edited list on blur', () => {
      render(<AdvancedSettingsSection />);
      fireEvent.change(field(), { target: { value: 'AWS_*, FOO' } });
      expect(updateSetting).not.toHaveBeenCalled();
      fireEvent.blur(field());
      expect(updateSetting).toHaveBeenCalledWith('mcpEnvBlocklist', 'AWS_*, FOO');
    });

    it('does not write when blurred unchanged', () => {
      render(<AdvancedSettingsSection />);
      fireEvent.blur(field());
      expect(updateSetting).not.toHaveBeenCalled();
    });

    it('saves an emptied list (block nothing)', () => {
      settings.mcpEnvBlocklist = 'AWS_*';
      render(<AdvancedSettingsSection />);
      fireEvent.change(field(), { target: { value: '' } });
      fireEvent.blur(field());
      expect(updateSetting).toHaveBeenCalledWith('mcpEnvBlocklist', '');
    });

    it('resets to the default list', () => {
      settings.mcpEnvBlocklist = 'AWS_*';
      render(<AdvancedSettingsSection />);
      fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
      expect(updateSetting).toHaveBeenCalledWith('mcpEnvBlocklist', DEFAULT_MCP_ENV_BLOCKLIST);
    });
  });
});
