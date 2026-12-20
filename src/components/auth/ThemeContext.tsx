import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

export type ThemePreference = 'light' | 'dark' | 'system';

interface ThemeContextValue {
  preference: ThemePreference;
  resolvedDark: boolean;
  setPreference: (pref: ThemePreference) => void;
  cycleTheme: () => void;
}

const STORAGE_KEY = 'retail360_theme';
const ThemeContext = createContext<ThemeContextValue | null>(null);

function readInitialPreference(): ThemePreference {
  try {
    const val = window.localStorage.getItem(STORAGE_KEY);
    if (val === 'light' || val === 'dark' || val === 'system') return val;
  } catch {
  }
  return 'system';
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPrefState] = useState<ThemePreference>(() => readInitialPreference());
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const resolvedDark = preference === 'dark' || (preference === 'system' && systemDark);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolvedDark);
    document.documentElement.setAttribute('data-theme', preference);
  }, [resolvedDark, preference]);

  const setPreference = useCallback((pref: ThemePreference) => {
    setPrefState(pref);
    try {
      window.localStorage.setItem(STORAGE_KEY, pref);
    } catch {
    }
  }, []);

  const cycleTheme = useCallback(() => {
    setPreference(resolvedDark ? 'light' : 'dark');
  }, [resolvedDark, setPreference]);

  return (
    <ThemeContext.Provider value={{ preference, resolvedDark, setPreference, cycleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider.');
  return ctx;
}
