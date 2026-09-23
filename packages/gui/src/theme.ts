import { createTheme, type PaletteMode, type Theme as MuiTheme } from '@mui/material/styles';
import type { ThemeSkin } from './types';

export const FONT_FAMILY_MONO = "'JetBrains Mono', 'Fira Code', 'SF Mono', Menlo, Consolas, monospace";

type SkinColors = {
  primary: string;
  secondary: string;
  background: string;
  paper: string;
  sidebar: string;
  divider: string;
};

const skinColors: Record<ThemeSkin, Record<PaletteMode, SkinColors>> = {
  dark: {
    dark: { primary: '#b8c7ff', secondary: '#ff9ec4', background: '#000000', paper: '#050505', sidebar: '#020202', divider: '#171717' },
    light: { primary: '#4b5f9e', secondary: '#a44770', background: '#f1f1f1', paper: '#ffffff', sidebar: '#e6e6e6', divider: '#cccccc' },
  },
  midnight: {
    dark: { primary: '#aab8d6', secondary: '#8fa8d8', background: '#0d1017', paper: '#171c28', sidebar: '#0b0e14', divider: '#252c3a' },
    light: { primary: '#50658f', secondary: '#536f9f', background: '#eef1f6', paper: '#ffffff', sidebar: '#e3e8f0', divider: '#c7d0df' },
  },
  graphite: {
    dark: { primary: '#90caf9', secondary: '#f48fb1', background: '#121212', paper: '#1e1e1e', sidebar: '#181818', divider: '#333333' },
    light: { primary: '#356fa8', secondary: '#ad4770', background: '#f4f5f7', paper: '#ffffff', sidebar: '#e9edf2', divider: '#d5dbe3' },
  },
  ocean: {
    dark: { primary: '#68c7d9', secondary: '#8ea8ff', background: '#0c1b24', paper: '#122b38', sidebar: '#0e222d', divider: '#245060' },
    light: { primary: '#087f94', secondary: '#536acb', background: '#eef8fa', paper: '#ffffff', sidebar: '#dff1f4', divider: '#b8dce2' },
  },
  forest: {
    dark: { primary: '#8bcf9b', secondary: '#d7b56d', background: '#101a14', paper: '#1a2a20', sidebar: '#142219', divider: '#31513a' },
    light: { primary: '#287a40', secondary: '#9a6919', background: '#f1f7f1', paper: '#ffffff', sidebar: '#e2efe3', divider: '#c1d8c4' },
  },
  sunset: {
    dark: { primary: '#ffad72', secondary: '#f47f9b', background: '#211416', paper: '#342020', sidebar: '#2a191b', divider: '#5e3635' },
    light: { primary: '#bd5a26', secondary: '#b33e5b', background: '#fff6f0', paper: '#ffffff', sidebar: '#f9e5d9', divider: '#ebc9b6' },
  },
  plum: {
    dark: { primary: '#c7a3f5', secondary: '#70d0c0', background: '#17121f', paper: '#261b31', sidebar: '#1e1727', divider: '#49345a' },
    light: { primary: '#7546a8', secondary: '#237d70', background: '#f8f3fc', paper: '#ffffff', sidebar: '#eee4f6', divider: '#d8c8e5' },
  },
};

export const THEME_SKIN_LABELS: Record<ThemeSkin, string> = {
  dark: 'Dark',
  midnight: 'Midnight',
  graphite: 'Graphite',
  ocean: 'Ocean',
  forest: 'Forest',
  sunset: 'Sunset',
  plum: 'Plum',
};

export const THEME_SKINS = Object.keys(THEME_SKIN_LABELS) as ThemeSkin[];

export const createAppTheme = (skin: ThemeSkin, mode: PaletteMode): MuiTheme => {
  const colors = (skinColors[skin] ?? skinColors.graphite)[mode];

  return createTheme({
    spacing: 4,
    palette: {
      mode,
      primary: { main: colors.primary },
      secondary: { main: colors.secondary },
      background: { default: colors.background, paper: colors.paper },
      divider: colors.divider,
    },
    typography: {
      fontFamily: '"Inter", "Roboto", "Helvetica", sans-serif',
      fontSize: 13,
      body1: { fontSize: '0.875rem', lineHeight: 1.6 },
      body2: { fontSize: '0.8125rem', lineHeight: 1.45 },
      h6: { fontSize: '1rem', fontWeight: 600 },
      subtitle1: { fontWeight: 400 },
    },
    components: {
      MuiButton: { styleOverrides: { root: { minHeight: 32, borderRadius: 6, textTransform: 'none', fontWeight: 500, padding: '5px 10px' } } },
      MuiTextField: { styleOverrides: { root: { '& .MuiOutlinedInput-root': { borderRadius: 6, minHeight: 34 } } } },
      MuiPaper: { styleOverrides: { root: { borderRadius: 6 } } },
      MuiDrawer: { styleOverrides: { paper: { backgroundColor: colors.sidebar } } },
      MuiListItemButton: { styleOverrides: { root: { borderRadius: 6, minHeight: 34, margin: '1px 4px' } } },
      MuiIconButton: { styleOverrides: { root: { borderRadius: 6, padding: 6 } } },
      MuiChip: { styleOverrides: { root: { fontWeight: 500, height: 24 } } },
      MuiAutocomplete: { styleOverrides: { paper: { borderRadius: 6 } } },
      MuiSlider: { styleOverrides: { track: { height: 4 }, rail: { height: 4 }, thumb: { width: 16, height: 16 } } },
      MuiLinearProgress: { styleOverrides: { bar: { borderRadius: 4 } } },
      MuiSnackbar: { styleOverrides: { root: { '& .MuiSnackbarContent-root': { borderRadius: 8 } } } },
      MuiAlert: { styleOverrides: { root: { borderRadius: 8 } } },
      MuiDialog: { styleOverrides: { paper: { borderRadius: 8 } } },
    },
  });
};

export const getSkinColors = (skin: ThemeSkin, mode: PaletteMode) => skinColors[skin][mode];
