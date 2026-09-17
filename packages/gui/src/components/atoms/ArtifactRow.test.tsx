import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ArtifactRow from './ArtifactRow';
import type { ArtifactEvent } from '../../types';

const artifact: ArtifactEvent = {
  sessionId: 's1',
  filename: 'report.pdf',
  mimeType: 'application/pdf',
  size: 2048,
  path: '/tmp/report.pdf',
};

describe('ArtifactRow', () => {
  it('renders the filename and the formatted size', () => {
    render(<ArtifactRow artifact={artifact} isBusy={false} onSave={vi.fn()} onAttach={vi.fn()} />);
    expect(screen.getByText('report.pdf')).toBeInTheDocument();
    expect(screen.getByText('2.0 KB')).toBeInTheDocument();
  });

  it('calls onSave / onAttach with the artifact path', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onAttach = vi.fn();
    render(<ArtifactRow artifact={artifact} isBusy={false} onSave={onSave} onAttach={onAttach} />);
    await user.click(screen.getByRole('button', { name: 'Save as…' }));
    expect(onSave).toHaveBeenCalledWith('/tmp/report.pdf', 'report.pdf');
    await user.click(screen.getByRole('button', { name: 'Attach' }));
    expect(onAttach).toHaveBeenCalledWith('/tmp/report.pdf', 'application/pdf');
  });

  it('disables both buttons when isBusy', () => {
    render(<ArtifactRow artifact={artifact} isBusy onSave={vi.fn()} onAttach={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Save as…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Attach' })).toBeDisabled();
  });
});
