import React, { createContext, useContext, useState, useCallback, useEffect, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Colors as LightColors } from '../constants/theme';

// --- Theme accent presets (accent colours shared across light/dark) ---

export interface ThemeAccent {
  id: string;
  label: string;
  ember: string;
  spice: string;
  leaf: string;
  honey: string;
  honeyDark: string;         // dark-mode honey variant
  healthBg: string;
  healthBgDark: string;
  healthFg: string;
  bgTint: string;            // light mode tinted bg
  bgTintDark: string;        // dark mode tinted bg
  borderTint: string;
  borderTintDark: string;
}

// Pure-white system: surfaces are always white/neutral; presets only vary the
// accent hue. Success stays green across every theme. Dark-mode fields are
// retained for type-compatibility but unused (dark mode is disabled).
const NEUTRAL_SURFACES = {
  leaf: '#16A34A',
  healthBg: '#F0FDF4',
  healthBgDark: '#F0FDF4',
  healthFg: '#15803D',
  bgTint: '#F5F5F5',
  bgTintDark: '#F5F5F5',
  borderTint: '#E5E7EB',
  borderTintDark: '#E5E7EB',
};

export const THEME_PRESETS: ThemeAccent[] = [
  {
    id: 'warm',
    label: 'Sunset (Default)',
    ember: '#FF8A5C',
    spice: '#FF6B35',
    honey: '#FFF1EB',
    honeyDark: '#FFF1EB',
    ...NEUTRAL_SURFACES,
  },
  {
    id: 'ocean',
    label: 'Ocean',
    ember: '#3B9EBE',
    spice: '#0E7490',
    honey: '#ECFEFF',
    honeyDark: '#ECFEFF',
    ...NEUTRAL_SURFACES,
  },
  {
    id: 'forest',
    label: 'Forest',
    ember: '#52A85C',
    spice: '#15803D',
    honey: '#F0FDF4',
    honeyDark: '#F0FDF4',
    ...NEUTRAL_SURFACES,
  },
  {
    id: 'midnight',
    label: 'Violet',
    ember: '#8B6BE8',
    spice: '#6D28D9',
    honey: '#F5F3FF',
    honeyDark: '#F5F3FF',
    ...NEUTRAL_SURFACES,
  },
  {
    id: 'rose',
    label: 'Rose',
    ember: '#F472A0',
    spice: '#DB2777',
    honey: '#FDF2F8',
    honeyDark: '#FDF2F8',
    ...NEUTRAL_SURFACES,
  },
];

export type AppColors = typeof LightColors;


interface ThemeContextValue {
  accent: ThemeAccent;
  colors: AppColors;
  isDark: false;
  setAccent: (id: string) => void;
  setBrandColor: (hex: string | null) => void;
  setDarkOverride: (v: 'auto' | 'light' | 'dark') => void;
  darkOverride: 'light';
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const ACCENT_KEY = '@app_theme_accent';
const BRAND_COLOR_KEY = '@brand_primary_color';

// --- Readable accent text ---
// Accent fills (buttons, icons) can be light, but accent-coloured TEXT on a white
// surface needs WCAG AA contrast (4.5:1). Darken the accent just until it passes,
// keeping its hue, so creator brand colours get a readable variant too.
const AA_TEXT_CONTRAST = 4.5;

function channelLuminance(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function contrastOnWhite(r: number, g: number, b: number): number {
  const L = 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
  return 1.05 / (L + 0.05);
}

export function readableTextOnWhite(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return LightColors.textInk;
  const n = parseInt(m[1], 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  for (let i = 0; i < 40 && contrastOnWhite(r, g, b) < AA_TEXT_CONTRAST; i++) {
    r = Math.round(r * 0.95); g = Math.round(g * 0.95); b = Math.round(b * 0.95);
  }
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function buildColorsWithBrand(accent: ThemeAccent, brandPrimary: string | null): AppColors {
  const spice = brandPrimary ?? accent.spice;
  const ember = brandPrimary ?? accent.ember;
  // The default orange uses the hand-picked orange-700; anything else is derived.
  const spiceText = spice.toUpperCase() === LightColors.spice ? LightColors.spiceText : readableTextOnWhite(spice);
  return {
    ...LightColors,
    ember,
    spice,
    spiceText,
    primary: spice,
    leaf: accent.leaf,
    honey: accent.honey,
    healthBg: accent.healthBg,
    healthFg: accent.healthFg,
    successFg: accent.leaf,
    successBg: accent.healthBg,
    bgCook: accent.bgTint,
    cream: accent.bgTint,
    borderWarm: accent.borderTint,
  };
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [accent, setAccentState] = useState<ThemeAccent>(THEME_PRESETS[0]);
  const [brandColor, setBrandColorState] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem(ACCENT_KEY),
      AsyncStorage.getItem(BRAND_COLOR_KEY),
    ]).then(([accentId, saved]) => {
      if (accentId) {
        const preset = THEME_PRESETS.find(p => p.id === accentId);
        if (preset) setAccentState(preset);
      }
      if (saved) setBrandColorState(saved);
    });
  }, []);

  const setAccent = useCallback((id: string) => {
    const preset = THEME_PRESETS.find(p => p.id === id);
    if (!preset) return;
    setAccentState(preset);
    AsyncStorage.setItem(ACCENT_KEY, id);
  }, []);

  const setBrandColor = useCallback((hex: string | null) => {
    setBrandColorState(hex);
    if (hex) AsyncStorage.setItem(BRAND_COLOR_KEY, hex);
    else AsyncStorage.removeItem(BRAND_COLOR_KEY);
  }, []);

  // Dark mode is permanently disabled — system dark maps to FOODS light theme
  const setDarkOverride = useCallback((_v: 'auto' | 'light' | 'dark') => {}, []);

  const colors = useMemo(() => buildColorsWithBrand(accent, brandColor), [accent, brandColor]);

  return (
    <ThemeContext.Provider value={{ accent, colors, isDark: false, setAccent, setBrandColor, setDarkOverride, darkOverride: 'light' }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}

export function useColors(): AppColors {
  return useTheme().colors;
}

export function useIsDark(): boolean {
  return useTheme().isDark;
}
