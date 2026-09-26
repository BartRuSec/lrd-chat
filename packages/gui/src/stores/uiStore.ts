import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Theme, ThemeSkin, Toast, ToastInput } from '../types';

export const DEFAULT_SIDEBAR_WIDTH = 248;

interface UiState {
  sidebarOpen: boolean;
  /** Session column width in px — right-edge drag handle, persisted. */
  sidebarWidth: number;
  settingsOpen: boolean;
  theme: Theme;
  /**
   * The app's ONE notification slot. Every user-facing error/success message
   * goes through `showToast` — before this there were four independent
   * Snackbar mount sites with their own local state and three different
   * auto-hide durations.
   *
   * Holds at most one entry: a new message REPLACES the one on screen rather
   * than queueing behind it. A backlog would let a stale "New chat created"
   * pop back up after the failure the user was reading, and would replay a
   * burst in reverse, six seconds each.
   *
   * Transient by construction: never persisted (see `partialize`).
   */
  toasts: Toast[];
  showToast: (toast: ToastInput) => string;
  dismissToast: (id: string) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  openSettings: () => void;
  closeSettings: () => void;
  setTheme: (theme: Theme) => void;
  setThemeMode: (mode: Theme['mode']) => void;
  setThemeSkin: (skin: ThemeSkin) => void;
}

export const useUiStore = create<UiState>()(persist((set) => ({
  sidebarOpen: true,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  settingsOpen: false,
  theme: { mode: 'dark', skin: 'midnight' },
  toasts: [],

  showToast: (toast) => {
    const id = crypto.randomUUID();
    set({ toasts: [{ ...toast, id }] });
    return id;
  },

  dismissToast: (id) => {
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
  },

  toggleSidebar: () => {
    set((state) => ({ sidebarOpen: !state.sidebarOpen }));
  },

  setSidebarWidth: (width) => {
    set({ sidebarWidth: width });
  },

  openSettings: () => {
    set({ settingsOpen: true });
  },

  closeSettings: () => {
    set({ settingsOpen: false });
  },

  setTheme: (theme: Theme) => {
    set({ theme });
  },

  setThemeMode: (mode) => set((state) => ({ theme: { ...state.theme, mode } })),
  setThemeSkin: (skin) => set((state) => ({ theme: { ...state.theme, skin } })),
}), {
  name: 'lrd-chat-ui',
  // sidebarOpen + sidebarWidth persist so the layout choice survives a restart.
  // Pre-feature localStorage entries lack the keys and merge over the defaults (no migration).
  partialize: (state) => ({ theme: state.theme, sidebarOpen: state.sidebarOpen, sidebarWidth: state.sidebarWidth }),
}));
