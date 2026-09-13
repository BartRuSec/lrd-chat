import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Theme, ThemeSkin } from '../types';

interface UiState {
  sidebarOpen: boolean;
  settingsOpen: boolean;
  theme: Theme;
  toggleSidebar: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  setTheme: (theme: Theme) => void;
  setThemeMode: (mode: Theme['mode']) => void;
  setThemeSkin: (skin: ThemeSkin) => void;
}

export const useUiStore = create<UiState>()(persist((set) => ({
  sidebarOpen: true,
  settingsOpen: false,
  theme: { mode: 'dark', skin: 'graphite' },

  toggleSidebar: () => {
    set((state) => ({ sidebarOpen: !state.sidebarOpen }));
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
  partialize: (state) => ({ theme: state.theme }),
}));
