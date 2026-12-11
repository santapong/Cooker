import { useLayoutEffect, useSyncExternalStore } from 'react';
import { useUIStore, type ThemeMode } from '../stores/uiStore';

const systemPreference = () => typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-color-scheme: light)');
const dark = (): ThemeMode => 'dark';
const systemTheme = (): ThemeMode => systemPreference()?.matches ? 'light' : 'dark';

function followSystem(update: () => void) {
  const media = systemPreference();
  media?.addEventListener?.('change', update);
  return () => media?.removeEventListener?.('change', update);
}

/** One owner for the document, including the public authentication routes. */
export default function useDocumentTheme() {
  const preference = useUIStore((s) => s.themeMode);
  const system = useSyncExternalStore(followSystem, systemTheme, dark);
  const theme = preference ?? system;
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    const surface = getComputedStyle(root).getPropertyValue('--hull-0').trim();
    if (surface) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', surface);
  }, [theme]);
  return theme;
}
