import { create } from 'zustand';
import { persist } from 'zustand/middleware';

type Theme = 'dark' | 'light' | 'system';

interface AppState {
  theme: Theme;
  sidebarCollapsed: boolean;
  sidebarMobileOpen: boolean;
  commandOpen: boolean;
  notificationsOpen: boolean;
  aiOpen: boolean;
  taskModalId: number | null;
  taskTray: number[];
  trayOpen: boolean;
  selectedTaskIds: number[];
  expandedSpaces: string[];
  expandedFolders: string[];
  expandedDocs: string[];
  activeWorkspaceId: string | null;
  activeViewByScope: Record<string, string>;

  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  toggleSidebar: () => void;
  setSidebarMobileOpen: (open: boolean) => void;
  setCommandOpen: (open: boolean) => void;
  setNotificationsOpen: (open: boolean) => void;
  setAiOpen: (open: boolean) => void;
  openTask: (id: number | null) => void;
  addToTray: (id: number) => void;
  removeFromTray: (id: number) => void;
  toggleTray: () => void;
  setSelected: (ids: number[]) => void;
  toggleSelected: (id: number) => void;
  clearSelected: () => void;
  toggleSpace: (id: string) => void;
  toggleFolder: (id: string) => void;
  toggleDoc: (id: string) => void;
  setActiveWorkspace: (id: string) => void;
  setActiveView: (scopeKey: string, viewId: string) => void;
}

function applyTheme(theme: Theme) {
  const resolved =
    theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
      : theme;
  document.documentElement.dataset.theme = resolved;
  localStorage.setItem('ynk.theme', theme);
}

export const useApp = create<AppState>()(
  persist(
    (set, get) => ({
      theme: 'dark',
      sidebarCollapsed: false,
      sidebarMobileOpen: false,
      commandOpen: false,
      notificationsOpen: false,
      aiOpen: false,
      taskModalId: null,
      taskTray: [],
      trayOpen: false,
      selectedTaskIds: [],
      expandedSpaces: [],
      expandedFolders: [],
      expandedDocs: [],
      activeWorkspaceId: null,
      activeViewByScope: {},

      setTheme: (theme) => {
        applyTheme(theme);
        set({ theme });
      },
      toggleTheme: () => {
        const next: Theme = get().theme === 'dark' ? 'light' : 'dark';
        applyTheme(next);
        set({ theme: next });
      },
      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      setSidebarMobileOpen: (sidebarMobileOpen) => set({ sidebarMobileOpen }),
      setCommandOpen: (commandOpen) => set({ commandOpen }),
      setNotificationsOpen: (notificationsOpen) => set({ notificationsOpen }),
      setAiOpen: (aiOpen) => set({ aiOpen }),
      openTask: (taskModalId) => set({ taskModalId }),
      addToTray: (id) =>
        set((s) => ({ taskTray: s.taskTray.includes(id) ? s.taskTray : [...s.taskTray, id].slice(-8) })),
      removeFromTray: (id) => set((s) => ({ taskTray: s.taskTray.filter((t) => t !== id) })),
      toggleTray: () => set((s) => ({ trayOpen: !s.trayOpen })),
      setSelected: (selectedTaskIds) => set({ selectedTaskIds }),
      toggleSelected: (id) =>
        set((s) => ({
          selectedTaskIds: s.selectedTaskIds.includes(id)
            ? s.selectedTaskIds.filter((x) => x !== id)
            : [...s.selectedTaskIds, id],
        })),
      clearSelected: () => set({ selectedTaskIds: [] }),
      toggleSpace: (id) =>
        set((s) => ({
          expandedSpaces: s.expandedSpaces.includes(id)
            ? s.expandedSpaces.filter((x) => x !== id)
            : [...s.expandedSpaces, id],
        })),
      toggleFolder: (id) =>
        set((s) => ({
          expandedFolders: s.expandedFolders.includes(id)
            ? s.expandedFolders.filter((x) => x !== id)
            : [...s.expandedFolders, id],
        })),
      toggleDoc: (id) =>
        set((s) => ({
          expandedDocs: s.expandedDocs.includes(id)
            ? s.expandedDocs.filter((x) => x !== id)
            : [...s.expandedDocs, id],
        })),
      setActiveWorkspace: (activeWorkspaceId) => set({ activeWorkspaceId }),
      setActiveView: (scopeKey, viewId) =>
        set((s) => ({ activeViewByScope: { ...s.activeViewByScope, [scopeKey]: viewId } })),
    }),
    {
      name: 'ynk.app',
      partialize: (s) => ({
        theme: s.theme,
        sidebarCollapsed: s.sidebarCollapsed,
        taskTray: s.taskTray,
        expandedSpaces: s.expandedSpaces,
        expandedFolders: s.expandedFolders,
        expandedDocs: s.expandedDocs,
        activeWorkspaceId: s.activeWorkspaceId,
        activeViewByScope: s.activeViewByScope,
      }),
    },
  ),
);

if (typeof window !== 'undefined') applyTheme(useApp.getState().theme);
