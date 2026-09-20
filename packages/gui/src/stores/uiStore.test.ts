import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useUiStore, DEFAULT_SIDEBAR_WIDTH } from './uiStore';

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

describe('uiStore — toasts', () => {
  beforeEach(() => {
    useUiStore.setState({ toasts: [] });
  });

  it('showToast puts one message on screen and returns its id', () => {
    const { result } = renderHook(() => useUiStore());
    let id = '';
    act(() => {
      id = result.current.showToast({ severity: 'error', message: 'boom' });
    });
    expect(result.current.toasts).toEqual([{ id, severity: 'error', message: 'boom' }]);
  });

  it('a newer message replaces the one on screen instead of queueing behind it', () => {
    const { result } = renderHook(() => useUiStore());
    act(() => {
      result.current.showToast({ severity: 'success', message: 'New chat created' });
      result.current.showToast({ severity: 'error', message: 'Error 401: Authentication failed.' });
    });
    expect(result.current.toasts).toHaveLength(1);
    expect(result.current.toasts[0].message).toBe('Error 401: Authentication failed.');
  });

  it('dismissing leaves nothing behind — an older message never pops back up', () => {
    const { result } = renderHook(() => useUiStore());
    let id = '';
    act(() => {
      result.current.showToast({ severity: 'success', message: 'New chat created' });
      id = result.current.showToast({ severity: 'error', message: 'boom' });
    });
    act(() => {
      result.current.dismissToast(id);
    });
    expect(result.current.toasts).toEqual([]);
  });
});

describe('uiStore — sidebar width', () => {
  beforeEach(() => {
    useUiStore.setState({ sidebarWidth: DEFAULT_SIDEBAR_WIDTH });
  });

  it('defaults to DEFAULT_SIDEBAR_WIDTH', () => {
    const { result } = renderHook(() => useUiStore());
    expect(result.current.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it('setSidebarWidth updates the column width', () => {
    const { result } = renderHook(() => useUiStore());
    act(() => {
      result.current.setSidebarWidth(320);
    });
    expect(result.current.sidebarWidth).toBe(320);
  });
});

