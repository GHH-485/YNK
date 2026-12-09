import { useMemo, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  BarChart3, Bot, Brain, CalendarClock, Check, ChevronDown, ChevronRight,
  CircleDollarSign, Code2, FileText, Folder as FolderIcon, Hash, Inbox,
  Layers, LayoutDashboard, List as ListIcon, Lock, Megaphone, MessageSquare,
  MoreHorizontal, PenTool, Plus, Rocket, Search, Settings, Shield, Smartphone,
  Sparkles, SquareKanban, Target, Timer, Trash2, TrendingUp, Users, X, Zap,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { useApp } from '../store/app';
import { useMe, useTree, useWorkspace } from '../lib/queries';
import { companyPageAllowed, isCompanyAdmin, isStaff, managesTasks } from '../lib/access';
import { api } from '../lib/api';
import { Avatar, IconButton, Menu, MenuItem, MenuLabel } from './ui';
import type { Folder, Space } from '../lib/types';

const ICONS: Record<string, any> = {
  layers: Layers, code: Code2, megaphone: Megaphone, rocket: Rocket, server: Code2,
  smartphone: Smartphone, list: ListIcon, 'list-checks': Check, 'pen-line': PenTool,
  inbox: Inbox, map: TrendingUp, calendar: CalendarClock, 'book-open': FileText,
  'circle-dollar-sign': CircleDollarSign, siren: Zap, 'file-text': FileText,
};

const iconFor = (name?: string | null) => ICONS[name ?? ''] ?? FileText;

function ListRow({ list, spaceColor, depth = 0 }: { list: any; spaceColor: string; depth?: number }) {
  const navigate = useNavigate();
  const activeView = useApp((s) => s.activeViewByScope[list.id]);
  return (
    <button
      onClick={() => navigate(`/list/${list.id}`)}
      className={cn(
        'group flex w-full items-center gap-2 rounded-md py-[5px] pr-2 text-[13px] text-muted transition-colors hover:bg-elevated hover:text-ink',
      )}
      style={{ paddingLeft: 10 + depth * 12 }}
    >
      <ListIcon size={13} className="shrink-0 opacity-70" style={{ color: list.color ?? spaceColor }} />
      <span className="flex-1 truncate text-left">{list.name}</span>
      {activeView && <span className="text-2xs text-faint">{activeView}</span>}
      {typeof list.open_tasks === 'number' && list.open_tasks > 0 && (
        <span className="text-2xs tabular-nums text-faint">{list.open_tasks}</span>
      )}
    </button>
  );
}

function FolderNode({ folder, all, lists, spaceColor, depth = 0 }: {
  folder: Folder; all: Folder[]; lists: any[]; spaceColor: string; depth?: number;
}) {
  const expanded = useApp((s) => s.expandedFolders.includes(folder.id));
  const toggle = useApp((s) => s.toggleFolder);
  const navigate = useNavigate();
  const children = all.filter((f) => f.parent_folder_id === folder.id);
  const folderLists = lists.filter((l) => l.folder_id === folder.id);
  const Icon = iconFor(folder.icon);

  return (
    <div>
      <div className="group flex items-center">
        <button
          onClick={() => toggle(folder.id)}
          className="ml-1 flex h-5 w-4 shrink-0 items-center justify-center text-faint hover:text-ink"
        >
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
        <button
          onClick={() => navigate(`/folder/${folder.id}`)}
          className="flex flex-1 items-center gap-2 rounded-md py-[5px] pr-2 text-[13px] text-muted hover:bg-elevated hover:text-ink"
          style={{ paddingLeft: 4 + depth * 12 }}
        >
          <Icon size={13} style={{ color: folder.color ?? spaceColor }} />
          <span className="flex-1 truncate text-left">{folder.name}</span>
          <span className="text-2xs text-faint">{folderLists.length || ''}</span>
        </button>
      </div>
      {expanded && (
        <>
          {children.map((child) => (
            <FolderNode key={child.id} folder={child} all={all} lists={lists} spaceColor={spaceColor} depth={depth + 1} />
          ))}
          {folderLists.map((list) => (
            <ListRow key={list.id} list={list} spaceColor={spaceColor} depth={depth + 1} />
          ))}
        </>
      )}
    </div>
  );
}

function SpaceNode({ space, staff, admin }: { space: Space; staff: boolean; admin: boolean }) {
  const expanded = useApp((s) => s.expandedSpaces.includes(space.id));
  const toggle = useApp((s) => s.toggleSpace);
  const navigate = useNavigate();
  const Icon = iconFor(space.icon);
  const folders = space.folders ?? [];
  const lists = space.lists ?? [];

  return (
    <div className="mb-0.5">
      <div className="group flex items-center">
        <button onClick={() => toggle(space.id)} className="ml-1 flex h-6 w-4 items-center justify-center text-faint hover:text-ink">
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
        <button
          onClick={() => navigate(`/space/${space.id}`)}
          className="flex flex-1 items-center gap-2 rounded-md py-1 pr-1.5 text-[13px] font-medium text-ink hover:bg-elevated"
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-md" style={{ background: `${space.color}22` }}>
            <Icon size={12} style={{ color: space.color }} />
          </span>
          <span className="flex-1 truncate text-left">{space.name}</span>
          {space.privacy === 'private' && <Lock size={10} className="text-faint" />}
        </button>
        <Menu
          align="right"
          trigger={<button className="icon-btn h-5 w-5 opacity-0 group-hover:opacity-100"><MoreHorizontal size={13} /></button>}
        >
          {staff && <MenuItem icon={Plus} onClick={() => navigate(`/space/${space.id}?new=list`)}>New list</MenuItem>}
          <MenuItem icon={FolderIcon} onClick={() => navigate(`/space/${space.id}`)}>Open space</MenuItem>
          {admin && <MenuItem icon={Settings} onClick={() => navigate(`/settings?tab=spaces`)}>Space settings</MenuItem>}
        </Menu>
      </div>
      {expanded && (
        <div className="mt-0.5">
          {folders.filter((f) => !f.parent_folder_id).map((folder) => (
            <FolderNode key={folder.id} folder={folder} all={folders} lists={lists} spaceColor={space.color} />
          ))}
          {lists.filter((l) => !l.folder_id).map((list) => (
            <ListRow key={list.id} list={list} spaceColor={space.color} />
          ))}
          {!folders.length && !lists.length && (
            <p className="py-1 pl-9 text-2xs italic text-faint">No lists yet</p>
          )}
          {staff && <button
            onClick={() => navigate(`/space/${space.id}?new=list`)}
            className="ml-8 flex w-[calc(100%-2rem)] items-center gap-1.5 rounded-md py-1 text-2xs text-faint hover:bg-elevated hover:text-ink"
          >
            <Plus size={11} /> New list
          </button>}
        </div>
      )}
    </div>
  );
}

export function Sidebar() {
  const navigate = useNavigate();
  const { data: tree } = useTree();
  const { data: workspace } = useWorkspace();
  const { data: me } = useMe();
  const staff = isStaff(workspace?.role);
  const admin = isCompanyAdmin(workspace?.role);
  const collapsed = useApp((s) => s.sidebarCollapsed);
  const mobileOpen = useApp((s) => s.sidebarMobileOpen);
  const setMobileOpen = useApp((s) => s.setSidebarMobileOpen);
  const setCommandOpen = useApp((s) => s.setCommandOpen);
  const theme = useApp((s) => s.theme);
  const toggleTheme = useApp((s) => s.toggleTheme);
  const [showSpaces, setShowSpaces] = useState(true);

  const navItems = useMemo(
    () => [
      { to: '/', icon: LayoutDashboard, label: 'Home' },
      { to: '/everything', icon: Inbox, label: 'Everything' },
      { to: '/docs', icon: FileText, label: 'Docs & Wiki' },
      { to: '/chat', icon: MessageSquare, label: 'Chat' },
      { to: '/dashboard', icon: BarChart3, label: 'Dashboards' },
      { to: '/teams', icon: Users, label: 'Teams Hub' },
      { to: '/whiteboard', icon: SquareKanban, label: 'Whiteboards' },
      { to: '/goals', icon: Target, label: 'Goals & OKRs' },
      { to: '/time', icon: Timer, label: 'Time tracking' },
      { to: '/ai', icon: Brain, label: 'YNK Brain' },
    ].filter((item) => companyPageAllowed(item.to, workspace?.role, false, workspace?.features, workspace?.roleKey)),
    [workspace?.role, workspace?.features, workspace?.roleKey],
  );

  if (collapsed && !mobileOpen) {
    return (
      <aside className="hidden w-[58px] shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-3 md:flex">
        <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-sm font-black text-brand-ink">Y</div>
        {navItems.slice(0, 6).map((item) => (
          <NavLink key={item.to} to={item.to} className={({ isActive }) => cn('icon-btn h-8 w-8', isActive && 'bg-elevated text-ink')} title={item.label}>
            <item.icon size={16} />
          </NavLink>
        ))}
        <div className="divider my-2 w-6" />
        <button className="icon-btn h-8 w-8" onClick={() => setCommandOpen(true)} title="Search"><Search size={16} /></button>
        <button className="icon-btn h-8 w-8" onClick={() => navigate('/settings')} title="Settings"><Settings size={16} /></button>
      </aside>
    );
  }

  return (
    <>
      {mobileOpen && <div className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setMobileOpen(false)} />}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-30 flex w-[264px] shrink-0 flex-col border-r border-line bg-surface transition-transform md:static md:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        {/* Brand + workspace */}
        <div className="flex h-12 items-center gap-2 px-3">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-brand to-indigo-600 text-[13px] font-black text-white shadow-sm">
            Y
          </div>
          <Menu
            align="left"
            width={250}
            trigger={
              <button className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1 text-left hover:bg-elevated">
                <span className="truncate text-[13px] font-semibold">{workspace?.name ?? 'YNK HQ'}</span>
                <ChevronDown size={12} className="shrink-0 text-faint" />
              </button>
            }
          >
            <MenuLabel>Workspaces</MenuLabel>
            <MenuItem icon={Check} active onClick={() => undefined}>{workspace?.name ?? 'YNK HQ'}</MenuItem>
            <div className="divider my-1" />
            <MenuItem icon={Settings} onClick={() => navigate('/settings')}>Workspace settings</MenuItem>
            {admin && <MenuItem icon={Users} onClick={() => navigate('/settings?tab=members')}>Invite people</MenuItem>}
            {me?.isServerAdmin && <MenuItem icon={Shield} onClick={() => navigate('/admin')}>Server admin</MenuItem>}
            <div className="divider my-1" />
            <MenuItem icon={Plus} onClick={() => navigate('/companies')}>Switch or create company</MenuItem>
          </Menu>
          <button className="icon-btn md:hidden" aria-label="Close sidebar" onClick={() => setMobileOpen(false)}><X size={15} /></button>
        </div>

        {/* Search */}
        <div className="px-2.5 pb-2">
          <button
            onClick={() => setCommandOpen(true)}
            className="flex h-8 w-full items-center gap-2 rounded-lg border border-line bg-bg px-2 text-left text-xs text-faint transition-colors hover:border-faint/40 hover:text-muted"
          >
            <Search size={13} />
            <span className="flex-1">Search or jump to…</span>
            <span className="kbd">⌘K</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-2.5 pb-4 scroll-thin">
          <nav className="space-y-0.5">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-2 rounded-md px-2 py-[5px] text-[13px] transition-colors',
                    isActive ? 'bg-elevated font-medium text-ink' : 'text-muted hover:bg-elevated hover:text-ink',
                  )
                }
              >
                <item.icon size={14} className="opacity-80" />
                <span className="flex-1">{item.label}</span>
              </NavLink>
            ))}
          </nav>

          <div className="mt-5 flex items-center justify-between px-1">
            <button onClick={() => setShowSpaces((v) => !v)} className="flex items-center gap-1 text-2xs font-semibold uppercase tracking-wider text-faint hover:text-muted">
              {showSpaces ? <ChevronDown size={11} /> : <ChevronRight size={11} />} Spaces
            </button>
            {admin && <IconButton icon={Plus} label="New space" className="h-5 w-5" onClick={() => navigate('/settings?tab=spaces')} />}
          </div>

          <div className="mt-1.5">
            {showSpaces && (tree?.spaces ?? []).map((space) => <SpaceNode key={space.id} space={space} staff={managesTasks(workspace?.role)} admin={admin} />)}
            {admin && <button
              onClick={() => navigate('/settings?tab=spaces')}
              className="mt-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-faint hover:bg-elevated hover:text-ink"
            >
              <Plus size={13} /> New space
            </button>}
          </div>

          {staff && <div className="mt-5 px-1 text-2xs font-semibold uppercase tracking-wider text-faint">Recent docs</div>}
          <div className="mt-1">
            {(tree?.docs ?? []).slice(0, 4).map((doc) => (
              <NavLink
                key={doc.id}
                to={`/docs/${doc.id}`}
                className={({ isActive }) =>
                  cn('flex items-center gap-2 rounded-md px-2 py-[5px] text-[13px] text-muted hover:bg-elevated hover:text-ink', isActive && 'bg-elevated text-ink')
                }
              >
                <FileText size={13} className="opacity-70" />
                <span className="flex-1 truncate">{doc.title}</span>
                {doc.verified && <span className="text-2xs text-success">✓</span>}
              </NavLink>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="border-t border-line p-2">
          <div className="mb-1 flex items-center gap-1">
            <button onClick={toggleTheme} className="icon-btn" title="Toggle theme">
              {theme === 'dark' ? <Sparkles size={14} /> : <Bot size={14} />}
            </button>
            <button onClick={() => navigate('/settings')} className="icon-btn" title="Settings"><Settings size={14} /></button>
            {admin && <button onClick={() => navigate('/settings?tab=trash')} className="icon-btn" title="Trash"><Trash2 size={14} /></button>}
            <div className="flex-1" />
            <button onClick={() => navigate('/settings')} className="flex items-center gap-1.5 rounded-md px-1 py-1 hover:bg-elevated">
              <Avatar name={me?.name ?? 'Account'} size={22} />
              <ChevronDown size={11} className="text-faint" />
            </button>
          </div>
          {staff && <button
            onClick={() => navigate('/ai')}
            className="flex w-full items-center gap-2 rounded-lg border border-brand/25 bg-brand-soft/60 px-2 py-1.5 text-left text-xs text-brand transition-colors hover:bg-brand-soft"
          >
            <Sparkles size={13} />
            <span className="flex-1">Ask YNK Brain</span>
            <span className="text-2xs opacity-60">local</span>
          </button>}
        </div>
      </aside>
    </>
  );
}
