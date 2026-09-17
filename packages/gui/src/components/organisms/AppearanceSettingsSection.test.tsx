import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AppearanceSettingsSection from './AppearanceSettingsSection';

describe('AppearanceSettingsSection', () => {
  it('renders the color-skin select with the current skin selected', () => {
    render(<AppearanceSettingsSection themeSkin="midnight" onThemeSkinChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: /Color skin/ })).toBeInTheDocument();
    expect(screen.getByText('Midnight')).toBeInTheDocument();
  });

  it('changing the skin calls onThemeSkinChange', () => {
    const onThemeSkinChange = vi.fn();
    render(<AppearanceSettingsSection themeSkin="midnight" onThemeSkinChange={onThemeSkinChange} />);
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Color skin/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Forest' }));
    expect(onThemeSkinChange).toHaveBeenCalledWith('forest');
  });
});
