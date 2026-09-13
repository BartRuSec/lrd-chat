import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import StreamingIndicator from './StreamingIndicator';

describe('StreamingIndicator', () => {
  it('renders "Thinking..." when thinking=true', () => {
    render(<StreamingIndicator thinking />);
    expect(screen.getByText('Thinking...')).toBeInTheDocument();
  });

  it('renders "Generating..." when generating=true', () => {
    render(<StreamingIndicator generating />);
    expect(screen.getByText('Generating...')).toBeInTheDocument();
  });

  it('returns null when all props are false', () => {
    const { container } = render(<StreamingIndicator />);
    expect(container.firstChild).toBeNull();
  });

  it('thinking takes priority over generating', () => {
    render(<StreamingIndicator thinking generating />);
    expect(screen.getByText('Thinking...')).toBeInTheDocument();
    expect(screen.queryByText('Generating...')).not.toBeInTheDocument();
  });

  it('renders "Generating in background..." text when backgroundGenerating=true', () => {
    render(<StreamingIndicator backgroundGenerating />);
    expect(screen.getByText('Generating in background...')).toBeInTheDocument();
  });

  it('renders autorenew icon when backgroundGenerating=true', () => {
    const { container } = render(<StreamingIndicator backgroundGenerating />);
    const icon = container.querySelector('svg');
    expect(icon).toBeInTheDocument();
  });

  it('backgroundGenerating takes lower priority than generating', () => {
    render(<StreamingIndicator generating backgroundGenerating />);
    expect(screen.getByText('Generating...')).toBeInTheDocument();
    expect(screen.queryByText('Generating in background...')).not.toBeInTheDocument();
  });
});
