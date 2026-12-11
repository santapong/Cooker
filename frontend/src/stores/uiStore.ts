import { create } from 'zustand';
import { persist } from 'zustand/middleware';

// Accepted charcoal and Paper workspace themes share semantic tokens.
export type ThemeMode = 'light' | 'dark';

export type UIMode = 'simple' | 'pro';

interface UIStore {
  sidebarCollapsed: boolean;
  activeTab: string;
  mode: UIMode;
  themeMode: ThemeMode | null;
  /**
   * Calm mode — the WCAG 2.2.2 pause/stop control. When true the shell sets
   * `data-calm="true"` on <html>; CSS swaps every animation for its
   * opacity-only substitute and pauses looping motion (comet, drift,
   * skeleton). JS/WAAPI motion must consult useMotionAllowed().
   */
  calmMode: boolean;
  toggleSidebar: () => void;
  setActiveTab: (tab: string) => void;
  setMode: (mode: UIMode) => void;
  setThemeMode: (mode: ThemeMode) => void;
  setCalmMode: (on: boolean) => void;
  toggleCalmMode: () => void;
}

export const useUIStore = create<UIStore>()(
  persist(
    (set) => ({
      sidebarCollapsed: false,
      activeTab: 'apps',
      mode: 'pro',
      themeMode: null,
      calmMode: false,
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setActiveTab: (tab) => set({ activeTab: tab }),
      setMode: (mode) => set({ mode }),
      setThemeMode: (themeMode) => set({ themeMode }),
      setCalmMode: (calmMode) => set({ calmMode }),
      toggleCalmMode: () => set((state) => ({ calmMode: !state.calmMode })),
    }),
    {
      name: 'cooker-ui',
      partialize: (s) => ({ mode: s.mode, themeMode: s.themeMode, calmMode: s.calmMode }),
      merge: (persisted, current) => {
        const saved = persisted as Partial<Pick<UIStore, 'mode' | 'themeMode' | 'calmMode'>> | null;
        return {
          ...current,
          mode: saved?.mode === 'simple' || saved?.mode === 'pro' ? saved.mode : current.mode,
          themeMode: saved?.themeMode === 'light' || saved?.themeMode === 'dark' ? saved.themeMode : null,
          calmMode: typeof saved?.calmMode === 'boolean' ? saved.calmMode : current.calmMode,
        };
      },
    },
  ),
);
