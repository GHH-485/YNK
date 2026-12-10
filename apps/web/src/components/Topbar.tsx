import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Bell, Check, ChevronRight, Command, Download, Moon, PanelLeft, Play, Search, Sparkles, Square, Sun, Timer, Wifi, WifiOff, X,
} from 'lucide-react';
import { cn, fmtDuration, relTime } from '../lib/utils';
import { useApp } from '../store/app';
import { api, isDemo } from '../lib/api';
import { useMe, useNotifications, useTree, useWorkspace } from '../lib/queries';
import { isStaff } from '../lib/access';
import { usePwaInstall } from '../lib/pwa';
import { Avatar, Drawer, IconButton, Menu, MenuItem, MenuLabel, Tooltip } from './ui';

const CRUMB_LABELS: Record<string, string> = {
  everything: 'Everything', list: 'List', space: 'Space', folder: 'Folder',
  docs: 'Docs', chat: 'Chat', dashboard: 'Dashboards', teams: 'Teams Hub', whiteboard: 'Whiteboards',
  goals: 'Goals', time: 'Time tracking', ai: 'YNK Brain', settings: 'Settings', admin: 'Server admin',
};

export function Topbar() {
  const pwa = usePwaInstall();
  const navigate = useNavigate();
  const location = useLocation();
  const { data: tree } = useTree();
  const { data: me } = useMe();
  const { data: workspace } = useWorkspace();
  const staff = isStaff(workspace?.role);
  const timeAllowed = staff && workspace?.features?.time !== false;
  const aiAllowed = staff && workspace?.features?.ai !== false;
  const { data: notifications = [] } = useNotifications();
  const toggleSidebar = useApp((s) => s.toggleSidebar);
  const setMobileOpen = useApp((s) => s.setSidebarMobileOpen);
  const toggleTheme = useApp((s) => s.toggleTheme);
  const theme = useApp((s) => s.theme);
  const setCommandOpen = useApp((s) => s.setCommandOpen);
  const notifOpen = useApp((s) => s.notificationsOpen);
  const setNotifOpen = useApp((s) => s.setNotificationsOpen);
  const [timer, setTimer] = useState<{ taskId: number; startedAt: number } | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (location.pathname !== '/' || params.get('notifications') !== '1') return;
    setNotifOpen(true);
    params.delete('notifications');
    params.delete('company');
    navigate({ pathname: '/', search: params.toString() }, { replace: true });
  }, [location.pathname, location.search, navigate, setNotifOpen]);

  const segments = location.pathname.split('/').filter(Boolean);
  const list = tree?.spaces.flatMap((s) => s.lists).find((l) => l.id === segments[1]);
  const space = tree?.spaces.find((s) => s.id === segments[1]);
  const folder = tree?.spaces.flatMap((s) => s.folders).find((f) => f.id === segments[1]);
  const crumb =
    segments[0] === 'list' ? list?.name ?? 'List'
    : segments[0] === 'space' ? space?.name ?? 'Space'
    : segments[0] === 'folder' ? folder?.name ?? 'Folder'
    : CRUMB_LABELS[segments[0] ?? ''] ?? 'Home';

  useEffect(() => {
    if (!timeAllowed) return;
    let alive = true;
    api.time.active().then((t) => alive && setTimer(t)).catch(() => undefined);
    return () => { alive = false; };
  }, [timeAllowed]);

  useEffect(() => {
    if (!timer) return;
    const interval = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(interval);
  }, [timer]);

  const activeTask = timer ? tree?.spaces.flatMap((s) => s.lists).length : null;
  const unread = notifications.filter((n) => !n.read_at).length;

  const stopTimer = async () => {
    await api.time.stop();
    setTimer(null);
  };

  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line bg-surface/80 px-2 backdrop-blur-md sm:gap-2 sm:px-3">
      <IconButton icon={PanelLeft} label="Toggle sidebar" className="hidden md:inline-flex" onClick={toggleSidebar} />
      <IconButton
        icon={PanelLeft}
        label="Open sidebar"
        className="h-11 w-11 md:hidden"
        onClick={() => setMobileOpen(true)}
      />
      <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
        <span className="hidden text-muted sm:inline">YNK</span>
        <ChevronRight size={12} className="hidden text-faint sm:inline" />
        <span className="truncate font-medium">{crumb}</span>
      </div>

      <div className="flex-1" />

      {timer && timeAllowed && (
        <button
          onClick={stopTimer}
          className="flex h-7 items-center gap-1.5 rounded-full border border-success/30 bg-success/10 pl-1 pr-2 text-2xs font-medium text-success transition-colors hover:bg-success/20"
          title="Stop timer"
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-success/20">
            <Square size={8} className="fill-current" />
          </span>
          <span className="tabular-nums">{fmtDuration((Date.now() - timer.startedAt) / 1000)}</span>
          <span className="hidden opacity-70 sm:inline">tracking</span>
        </button>
      )}

      <button
        onClick={() => setCommandOpen(true)}
        className="hidden h-7 items-center gap-1.5 rounded-md border border-line px-2 text-2xs text-faint hover:border-faint/40 hover:text-muted lg:flex"
      >
        <Search size={12} />
        Search
        <span className="kbd ml-1 h-4">⌘K</span>
      </button>

      <IconButton icon={Search} label="Search" className="h-11 w-11 lg:hidden" onClick={() => setCommandOpen(true)} />

      <Tooltip label={isDemo() ? 'Demo workspace · no server connected' : 'Connected to local YNK server'}>
        <span className={cn('hidden items-center gap-1 rounded-full px-1.5 py-0.5 text-2xs sm:flex', isDemo() ? 'bg-warning/10 text-warning' : 'bg-success/10 text-success')}>
          {isDemo() ? <WifiOff size={10} /> : <Wifi size={10} />}
          {isDemo() ? 'Demo' : 'Local'}
        </span>
      </Tooltip>

      {aiAllowed && <IconButton icon={Sparkles} label="Ask YNK AI" className="hidden sm:inline-flex" onClick={() => navigate('/ai')} />}

      <button
        onClick={() => setNotifOpen(true)}
        className="icon-btn relative h-11 w-11 sm:h-7 sm:w-7"
        aria-label="Notifications"
      >
        <Bell size={15} />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-bold text-white">
            {unread}
          </span>
        )}
      </button>

      <IconButton icon={theme === 'dark' ? Sun : Moon} label="Toggle theme" className="h-11 w-11 sm:h-7 sm:w-7" onClick={toggleTheme} />

      <Menu
        align="right"
        width={220}
        trigger={
          <button aria-label="Account menu" className="ml-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full ring-offset-2 ring-offset-surface hover:ring-2 hover:ring-brand/40 sm:h-auto sm:w-auto">
            <Avatar name={me?.name ?? 'Account'} src={me?.avatar_url} size={26} />
          </button>
        }
      >
        <div className="px-2.5 py-2">
          <p className="text-[13px] font-semibold">{me?.name ?? 'Account'}</p>
          <p className="text-2xs text-faint">{me?.email}</p>
        </div>
        <div className="divider my-1" />
        {staff && <>
          {aiAllowed && <MenuItem icon={Sparkles} onClick={() => navigate('/ai')}>YNK Brain</MenuItem>}
          {timeAllowed && <MenuItem icon={Timer} onClick={() => navigate('/time')}>Timesheets</MenuItem>}
        </>}
        <MenuItem icon={Check} onClick={() => navigate('/settings')}>Preferences</MenuItem>
        {pwa.canInstall && <MenuItem icon={Download} onClick={pwa.install}>Install App</MenuItem>}
        {pwa.showAppleTip && <p className="px-2.5 py-2 text-xs text-muted">To install YNK, tap Share, then Add to Home Screen.</p>}
        <div className="divider my-1" />
        <MenuItem icon={Play} onClick={async () => { await api.logout(); window.location.replace('/login'); }}>Switch account</MenuItem>
        <MenuItem icon={Square} onClick={async () => { await api.logout(); window.location.replace('/login'); }}>Sign out</MenuItem>
      </Menu>

      <Drawer open={notifOpen} onClose={() => setNotifOpen(false)} width="w-[400px]">
        <div className="flex h-12 items-center justify-between border-b border-line px-4">
          <div className="flex items-center gap-2">
            <Bell size={15} />
            <span className="text-sm font-semibold">Inbox</span>
            {unread > 0 && <span className="rounded-full bg-danger/15 px-1.5 text-2xs font-semibold text-danger">{unread} new</span>}
          </div>
          <div className="flex items-center gap-2">
            <button
              className="text-2xs text-muted hover:text-ink"
              onClick={async () => {
                await api.notifications.readAll();
                setNotifOpen(false);
              }}
            >
              Mark all read
            </button>
            <IconButton icon={X} label="Close notifications" className="h-11 w-11" onClick={() => setNotifOpen(false)} />
          </div>
        </div>
        <div className="h-[calc(100%-3rem)] overflow-y-auto scroll-thin">
          {notifications.length === 0 && (
            <div className="p-6 text-center text-xs text-muted">You’re all caught up.</div>
          )}
          {notifications.map((n) => (
            <button
              key={n.id}
              onClick={() => {
                if (n.entity_type === 'task') navigate(`/everything?task=${n.entity_id}`);
                if (staff && n.entity_type === 'channel') navigate(`/chat/${n.entity_id}`);
                setNotifOpen(false);
              }}
              className={cn(
                'flex w-full gap-2.5 border-b border-line/60 px-4 py-3 text-left transition-colors hover:bg-elevated',
                !n.read_at && 'bg-brand/[0.03]',
              )}
            >
              <div className={cn('mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full', n.important ? 'bg-danger/10 text-danger' : 'bg-elevated text-muted')}>
                <Bell size={11} />
              </div>
              <div className="min-w-0 flex-1">
                <p className={cn('text-xs leading-snug', !n.read_at ? 'font-medium text-ink' : 'text-muted')}>{n.title}</p>
                {n.body && <p className="mt-0.5 line-clamp-2 text-2xs text-faint">{n.body}</p>}
                <p className="mt-1 text-2xs text-faint">{relTime(n.created_at)}</p>
              </div>
              {!n.read_at && <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />}
            </button>
          ))}
        </div>
      </Drawer>
    </header>
  );
}
