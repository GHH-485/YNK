import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight, Command, FileText, Hash, LayoutDashboard, List, Plus, Search,
  Settings, Sparkles, Target, Timer, User, X,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { api } from '../lib/api';
import { useApp } from '../store/app';
import { useTree, useWorkspace } from '../lib/queries';
import { companyPageAllowed, isStaff, managesTasks } from '../lib/access';
import type { SearchResults } from '../lib/types';
import { Avatar, Kbd } from './ui';

interface Action {
  id: string;
  label: string;
  hint?: string;
  icon: any;
  run: () => void;
  group: string;
}

export function CommandPalette() {
  const open = useApp((s) => s.commandOpen);
  const setOpen = useApp((s) => s.setCommandOpen);
  const openTask = useApp((s) => s.openTask);
  const navigate = useNavigate();
  const { data: tree } = useTree();
  const { data: workspace } = useWorkspace();
  const staff = isStaff(workspace?.role);
  const manager = managesTasks(workspace?.role);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [results, setResults] = useState<SearchResults | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setResults(null);
    setActive(0);
    setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  useEffect(() => {
    if (!query.trim()) { setResults(null); return; }
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const res = await api.search(query.trim());
        if (alive) setResults(res);
      } catch {
        if (alive) setResults({ tasks: [], docs: [], people: [], channels: [] });
      }
    }, 120);
    return () => { alive = false; clearTimeout(timer); };
  }, [query]);

  const actions: Action[] = useMemo(() => {
    const base: Action[] = [
      { id: 'home', group: 'Navigate', label: 'Go to Home', icon: LayoutDashboard, run: () => navigate('/') },
      { id: 'everything', group: 'Navigate', label: 'Everything (all work)', icon: List, run: () => navigate('/everything') },
      { id: 'docs', group: 'Navigate', label: 'Docs & Wiki', icon: FileText, run: () => navigate('/docs') },
      { id: 'chat', group: 'Navigate', label: 'Chat', icon: Hash, run: () => navigate('/chat') },
      { id: 'dashboard', group: 'Navigate', label: 'Dashboards', icon: LayoutDashboard, run: () => navigate('/dashboard') },
      { id: 'teams', group: 'Navigate', label: 'Teams Hub', icon: LayoutDashboard, run: () => navigate('/teams') },
      { id: 'goals', group: 'Navigate', label: 'Goals & OKRs', icon: Target, run: () => navigate('/goals') },
      { id: 'time', group: 'Navigate', label: 'Time tracking', icon: Timer, run: () => navigate('/time') },
      { id: 'ai', group: 'Navigate', label: 'Ask YNK Brain', icon: Sparkles, run: () => navigate('/ai') },
      { id: 'settings', group: 'Navigate', label: 'Workspace settings', icon: Settings, run: () => navigate('/settings') },
      { id: 'newtask', group: 'Actions', label: 'Create a task', hint: 'In the first list', icon: Plus, run: () => navigate(`/list/${tree?.spaces[0]?.lists[0]?.id ?? ''}?new=1`) },
      { id: 'newdoc', group: 'Actions', label: 'Create a doc', icon: FileText, run: () => navigate('/docs?new=1') },
      { id: 'theme', group: 'Actions', label: 'Toggle dark / light theme', icon: Sparkles, run: () => useApp.getState().toggleTheme() },
    ];
    const spaces = (tree?.spaces ?? []).map((space) => ({
      id: `space-${space.id}`, group: 'Jump to space', label: space.name, icon: List,
      run: () => navigate(`/space/${space.id}`),
    }));
    const lists = (tree?.spaces ?? []).flatMap((space) =>
      space.lists.map((list) => ({
        id: `list-${list.id}`, group: 'Jump to list', label: `${space.name} / ${list.name}`, icon: List,
        run: () => navigate(`/list/${list.id}`),
      })),
    );
    const actions = base.filter(({ id }) => {
      if (id === 'newtask') return manager && workspace?.features?.tasks !== false;
      if (!companyPageAllowed(id === 'newdoc' ? '/docs' : `/${id}`, workspace?.role, false, workspace?.features, workspace?.roleKey)) return false;
      return staff || ['home', 'everything', 'settings', 'theme'].includes(id);
    });
    return workspace?.features?.tasks === false ? actions : [...actions, ...spaces, ...lists];
  }, [navigate, tree, staff, manager, workspace]);

  const filteredActions = query
    ? actions.filter((a) => a.label.toLowerCase().includes(query.toLowerCase())).slice(0, 5)
    : actions.slice(0, 6);

  const rows = useMemo(() => {
    const out: Array<{ key: string; group: string; label: string; hint?: string; icon?: any; avatar?: string; run: () => void }> = [];
    if (query && results) {
      results.tasks.forEach((task) => out.push({
        key: `t-${task.id}`, group: 'Tasks', label: task.title,
        hint: `${task.status_name ?? ''} · ${task.list_name ?? ''}`, icon: List,
        run: () => { openTask(Number(task.id)); setOpen(false); },
      }));
      results.docs.forEach((doc) => out.push({
        key: `d-${doc.id}`, group: 'Docs', label: doc.title, hint: doc.verified ? 'Verified wiki' : 'Doc',
        icon: FileText, run: () => { navigate(`/docs/${doc.id}`); setOpen(false); },
      }));
      results.people.forEach((person) => out.push({
        key: `p-${person.id}`, group: 'People', label: person.name, hint: person.email,
        avatar: person.avatar_url ?? undefined, run: () => { navigate('/settings?tab=members'); setOpen(false); },
      }));
      results.channels.forEach((channel) => out.push({
        key: `c-${channel.id}`, group: 'Channels', label: `#${channel.name}`, icon: Hash,
        run: () => { navigate(`/chat/${channel.id}`); setOpen(false); },
      }));
    }
    filteredActions.forEach((action) => out.push({
      key: action.id, group: action.group, label: action.label, hint: action.hint,
      icon: action.icon, run: () => { action.run(); setOpen(false); },
    }));
    return out;
  }, [query, results, filteredActions, navigate, openTask, setOpen]);

  useEffect(() => setActive(0), [query]);

  if (!open) return null;

  const grouped = rows.reduce<Record<string, typeof rows>>((acc, row) => {
    (acc[row.group] ??= []).push(row);
    return acc;
  }, {});

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/50 p-4 pt-[12vh] backdrop-blur-[2px]" onMouseDown={() => setOpen(false)}>
      <div
        className="w-full max-w-[600px] animate-slide-up overflow-hidden rounded-2xl border border-line bg-surface shadow-pop"
        role="dialog"
        aria-modal="true"
        aria-label="Search workspace"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search size={16} className="text-faint" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(rows.length - 1, a + 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
              if (e.key === 'Enter') { e.preventDefault(); rows[active]?.run(); }
            }}
            placeholder="Search tasks, docs, people, or jump anywhere…"
            className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
          />
          {query ? <button onClick={() => setQuery('')} className="text-faint hover:text-ink"><X size={14} /></button> : <Kbd>esc</Kbd>}
        </div>
        <div className="max-h-[54vh] overflow-y-auto scroll-thin p-1.5">
          {rows.length === 0 && (
            <div className="px-3 py-8 text-center text-xs text-muted">
              {query ? `No results for “${query}”.` : 'Type to search across your workspace.'}
            </div>
          )}
          {Object.entries(grouped).map(([group, items]) => (
            <div key={group} className="mb-1">
              <p className="px-2 py-1 text-2xs font-semibold uppercase tracking-wider text-faint">{group}</p>
              {items.map((row) => {
                const index = rows.indexOf(row);
                return (
                  <button
                    key={row.key}
                    onMouseEnter={() => setActive(index)}
                    onClick={row.run}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13px]',
                      index === active ? 'bg-elevated text-ink' : 'text-muted',
                    )}
                  >
                    {row.avatar !== undefined ? <Avatar name={row.label} src={row.avatar} size={18} /> : row.icon ? <row.icon size={14} className="shrink-0 opacity-70" /> : null}
                    <span className="flex-1 truncate">{row.label}</span>
                    {row.hint && <span className="hidden max-w-[180px] truncate text-2xs text-faint sm:inline">{row.hint}</span>}
                    <ArrowRight size={12} className={cn('text-faint', index === active ? 'opacity-100' : 'opacity-0')} />
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3 border-t border-line bg-bg/50 px-3 py-1.5 text-2xs text-faint">
          <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> navigate</span>
          <span className="flex items-center gap-1"><Kbd>↵</Kbd> open</span>
          <span className="ml-auto flex items-center gap-1"><Command size={10} />K anywhere</span>
        </div>
      </div>
    </div>
  );
}
