import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { TaskModal } from './TaskModal';
import { TaskTray } from './TaskTray';
import { CommandPalette } from './CommandPalette';
import { useApp } from '../store/app';
import { useRealtime } from '../lib/useRealtime';

export function Shell() {
  const setCommandOpen = useApp((s) => s.setCommandOpen);
  const setMobileOpen = useApp((s) => s.setSidebarMobileOpen);
  const location = useLocation();
  useRealtime();

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname, setMobileOpen]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen(true);
      }
      if (e.key === '/' && !typing) {
        e.preventDefault();
        setCommandOpen(true);
      }
      if (e.key === 'Escape') {
        useApp.getState().openTask(null);
        setCommandOpen(false);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [setCommandOpen]);

  return (
    <div className="flex h-full w-full overflow-hidden bg-bg">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar />
        <main className="min-h-0 flex-1 overflow-hidden">
          <Outlet />
        </main>
      </div>
      <TaskModal />
      <TaskTray />
      <CommandPalette />
    </div>
  );
}
