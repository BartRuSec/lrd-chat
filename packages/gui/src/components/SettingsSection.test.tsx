import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button } from '@mui/material';
import SettingsSection, { sectionTestId } from './SettingsSection';

describe('SettingsSection', () => {
  it('renders the title, the action node and the children', () => {
    render(
      <SettingsSection title="MCP Servers" action={<Button size="small">Add Server</Button>}>
        <div>section-body</div>
      </SettingsSection>,
    );
    expect(screen.getByText('MCP Servers')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Server' })).toBeInTheDocument();
    expect(screen.getByText('section-body')).toBeInTheDocument();
  });

  it('derives the data-testid from the title', () => {
    render(<SettingsSection title="MCP Servers">x</SettingsSection>);
    expect(screen.getByTestId('settings-section-mcp-servers')).toBeInTheDocument();
    expect(sectionTestId('Connection')).toBe('settings-section-connection');
    expect(sectionTestId('MCP Servers')).toBe('settings-section-mcp-servers');
  });

  it('renders no action slot when action is absent', () => {
    render(
      <SettingsSection title="Connection">
        <div>body</div>
      </SettingsSection>,
    );
    expect(screen.getByText('Connection')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
