import { useEffect } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { TaskModal } from './TaskModal';
import { TaskTray } from './TaskTray';
import { CommandPalette } from './CommandPalette';
import { useApp } from '../store/app';
import { useRealtime } from '../lib/useRealtime';
import { useMe, useWorkspace } from '../lib/queries';
import { companyPageAllowed, isStaff } from '../lib/access';

export function Shell() {
  const setCommandOpen = useApp((s) => s.setCommandOpen);
  const setMobileOpen = useApp((s) => s.setSidebarMobileOpen);
  const location = useLocation();
  const { data: workspace, isPending } = useWorkspace();
  const { data: me, isPending: accountPending } = useMe();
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
          {isPending || (location.pathname === '/admin' && accountPending) ? <p className="p-4 text-sm text-muted">Loading access…</p> :
            companyPageAllowed(location.pathname, workspace?.role, me?.isServerAdmin, workspace?.features, workspace?.roleKey) ? <Outlet /> :
              <div className="space-y-2 p-4 text-sm"><p role="status">Your role does not have access to this page. Contact your workspace administrator if you need access.</p>
                <Link to="/" className="inline-flex min-h-11 items-center text-brand">Back to Home</Link>
              </div>}
        </main>
      </div>
      {workspace?.features?.tasks !== false && <TaskModal />}
      {isStaff(workspace?.role) && workspace?.features?.tasks !== false && <TaskTray timeAllowed={workspace?.features?.time !== false} />}
      <CommandPalette />
    </div>
  );
}
