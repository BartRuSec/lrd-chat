import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useUiStore } from './uiStore';

describe('UI Store', () => {
  beforeEach(() => {
    // Reset to defaults between tests
    act(() => {
      useUiStore.setState({
        sidebarOpen: true,
        settingsOpen: false,
        theme: { mode: 'dark', skin: 'graphite' },
      });
    });
  });

  it('should have default UI state', () => {
    const { result } = renderHook(() => useUiStore());
    expect(result.current.sidebarOpen).toBe(true);
    expect(result.current.theme.mode).toBe('dark');
  });

  it('should toggle sidebar', () => {
    const { result } = renderHook(() => useUiStore());

    act(() => {
      result.current.toggleSidebar();
    });

    expect(result.current.sidebarOpen).toBe(false);

    act(() => {
      result.current.toggleSidebar();
    });

    expect(result.current.sidebarOpen).toBe(true);
  });

  it('should set theme', () => {
    const { result } = renderHook(() => useUiStore());

    act(() => {
      result.current.setTheme({ mode: 'light', skin: 'graphite' });
    });

    expect(result.current.theme.mode).toBe('light');
  });

  it('should change theme mode and skin independently', () => {
    const { result } = renderHook(() => useUiStore());

    act(() => {
      result.current.setThemeSkin('midnight');
      result.current.setThemeMode('light');
    });

    expect(result.current.theme).toEqual({ mode: 'light', skin: 'midnight' });
  });
});

describe('UI Store — settings dialog', () => {
  beforeEach(() => {
    act(() => {
      useUiStore.setState({ settingsOpen: false });
    });
  });

  it('settingsOpen defaults to false', () => {
    const { result } = renderHook(() => useUiStore());
    expect(result.current.settingsOpen).toBe(false);
  });

  it('openSettings() sets settingsOpen to true', () => {
    const { result } = renderHook(() => useUiStore());

    act(() => {
      result.current.openSettings();
    });

    expect(result.current.settingsOpen).toBe(true);
  });

  it('closeSettings() sets settingsOpen to false', () => {
    const { result } = renderHook(() => useUiStore());

    act(() => {
      result.current.openSettings();
    });
    expect(result.current.settingsOpen).toBe(true);

    act(() => {
      result.current.closeSettings();
    });
    expect(result.current.settingsOpen).toBe(false);
  });
});
