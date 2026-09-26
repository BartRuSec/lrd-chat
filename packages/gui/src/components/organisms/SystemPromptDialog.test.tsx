import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SystemPromptDialog from './SystemPromptDialog';

const editor = () => screen.getByRole('textbox', { name: 'System Prompt' });
// Full-content replace: move to doc start (repeated ArrowUp — unlike Mod-Home/
// Mod-a, plain arrow keys aren't platform-dependent), extend the selection
// past the end of any realistic prompt, then paste over it.
const SELECT_ALL_KEYS = `${'{ArrowUp}'.repeat(30)}{Home}{Shift>}${'{ArrowDown}'.repeat(30)}{End}{/Shift}`;

describe('SystemPromptDialog', () => {
  it('renders nothing when closed', () => {
    render(<SystemPromptDialog open={false} onClose={vi.fn()} value="Be nice" onSave={vi.fn()} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('seeds the editor from `value` and shows the markdown source (no rendered preview)', () => {
    render(<SystemPromptDialog open onClose={vi.fn()} value={'# Heading\n\nBe **nice**.'} onSave={vi.fn()} />);
    expect(editor()).toHaveTextContent('# Heading');
    expect(editor()).toHaveTextContent('Be **nice**.');
  });

  it('Cancel closes without saving', () => {
    const onClose = vi.fn();
    const onSave = vi.fn();
    render(<SystemPromptDialog open onClose={onClose} value="Be nice" onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('Save pushes the edited draft and closes', async () => {
    const onClose = vi.fn();
    const onSave = vi.fn();
    render(<SystemPromptDialog open onClose={onClose} value="Be nice" onSave={onSave} />);

    await userEvent.click(editor());
    await userEvent.keyboard(SELECT_ALL_KEYS);
    await userEvent.paste('Be terse');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSave).toHaveBeenCalledWith('Be terse');
    expect(onClose).toHaveBeenCalled();
  });
});
