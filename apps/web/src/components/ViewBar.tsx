import { useState } from 'react';
import {
  ArrowUpDown, BarChart3, CalendarDays, CheckSquare, ChevronDown, Columns3, Filter,
  GanttChart, Grid3x3, Layers, List, Map as MapIcon, Network, Plus, Search,
  SlidersHorizontal, Sparkles, Table2, Timer, Users, X,
} from 'lucide-react';
import { cn, PRIORITY_META } from '../lib/utils';
import type { Status, User, ViewType } from '../lib/types';
import { Badge, Button, Checkbox, IconButton, Menu, MenuItem, MenuLabel, Popover, Tabs, Tooltip } from './ui';

export const VIEW_META: Array<{ type: ViewType; label: string; icon: any }> = [
  { type: 'list', label: 'List', icon: List },
  { type: 'board', label: 'Board', icon: Columns3 },
  { type: 'table', label: 'Table', icon: Table2 },
  { type: 'calendar', label: 'Calendar', icon: CalendarDays },
  { type: 'gantt', label: 'Gantt', icon: GanttChart },
  { type: 'timeline', label: 'Timeline', icon: Layers },
  { type: 'workload', label: 'Workload', icon: Users },
  { type: 'box', label: 'Box', icon: Grid3x3 },
  { type: 'mindmap', label: 'Mind map', icon: Network },
  { type: 'map', label: 'Map', icon: MapIcon },
  { type: 'activity', label: 'Activity', icon: BarChart3 },
];

export interface Filters {
  status: string;
  assignee: string;
  priority: string;
  tag: string;
}

export const TASK_SORTS = {
  manual: 'Manual order',
  due: 'Due date',
  priority: 'Priority',
  updated: 'Recently updated',
};
export type TaskSort = keyof typeof TASK_SORTS;

export function ViewBar({
  view, setView, savedViews, groupBy, setGroupBy, search, setSearch,
  showClosed, setShowClosed, filters, setFilters, statuses, members, onCreate,
  selectedCount, onClearSelection, onBulkStatus, onBulkDelete, taskCount, onSaveView, quickAddOpen, sort, setSort,
}: {
  view: ViewType;
  setView: (v: ViewType) => void;
  savedViews: Array<{ id: string; name: string; view_type: ViewType }>;
  groupBy: string;
  setGroupBy: (v: string) => void;
  search: string;
  setSearch: (v: string) => void;
  showClosed: boolean;
  setShowClosed: (v: boolean) => void;
  filters: Filters;
  setFilters: (f: Filters) => void;
  statuses: Status[];
  members: User[];
  onCreate: (title: string, assigneeId?: string) => Promise<boolean>;
  selectedCount: number;
  onClearSelection: () => void;
  onBulkStatus: (statusId: string) => void;
  onBulkDelete: () => void;
  taskCount: number;
  onSaveView?: () => void;
  quickAddOpen: boolean;
  sort: TaskSort;
  setSort: (value: TaskSort) => void;
}) {
  const [quickTitle, setQuickTitle] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [creating, setCreating] = useState(false);
  const activeFilters = Object.values(filters).filter(Boolean).length + (showClosed ? 1 : 0);

  const create = async (title: string) => {
    if (creating || !title.trim()) return;
    setCreating(true);
    try {
      if (await onCreate(title.trim(), assigneeId || undefined)) setQuickTitle('');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="border-b border-line bg-surface/60">
      {selectedCount > 0 ? (
        <div className="flex h-11 items-center gap-2 px-3">
          <span className="text-xs font-medium">{selectedCount} selected</span>
          <div className="mx-1 h-4 w-px bg-line" />
          <Menu
            trigger={<Button size="sm" variant="ghost">Status <ChevronDown size={11} /></Button>}
            width={190}
          >
            <MenuLabel>Set status</MenuLabel>
            {statuses.map((s) => (
              <MenuItem key={s.id} onClick={() => onBulkStatus(s.id)}>
                <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name}
              </MenuItem>
            ))}
          </Menu>
          <Button size="sm" variant="ghost" onClick={() => onBulkStatus('')}>Clear status</Button>
          <div className="flex-1" />
          <Button size="sm" variant="ghost" onClick={onBulkDelete} className="text-danger">Delete</Button>
          <IconButton icon={X} label="Clear selection" onClick={onClearSelection} />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5 sm:px-3">
          <div className="flex items-center gap-0.5 rounded-lg bg-bg p-0.5">
            {VIEW_META.slice(0, 7).map((v) => (
              <Tooltip key={v.type} label={v.label}>
                <button
                  onClick={() => setView(v.type)}
                  className={cn(
                    'flex h-6 items-center gap-1 rounded-md px-1.5 text-2xs transition-colors',
                    view === v.type ? 'bg-elevated text-ink shadow-sm' : 'text-muted hover:text-ink',
                  )}
                >
                  <v.icon size={12} />
                  <span className="hidden xl:inline">{v.label}</span>
                </button>
              </Tooltip>
            ))}
            <Menu
              width={170}
              trigger={<button className="flex h-6 items-center rounded-md px-1 text-muted hover:text-ink"><ChevronDown size={12} /></button>}
            >
              <MenuLabel>More views</MenuLabel>
              {VIEW_META.slice(7).map((v) => (
                <MenuItem key={v.type} icon={v.icon} active={view === v.type} onClick={() => setView(v.type)}>{v.label}</MenuItem>
              ))}
              <div className="divider my-1" />
              <MenuItem icon={CheckSquare} onClick={onSaveView}>Save current view…</MenuItem>
            </Menu>
          </div>

          {savedViews.length > 0 && (
            <div className="hidden items-center gap-0.5 border-l border-line pl-2 lg:flex">
              {savedViews.slice(0, 4).map((sv) => (
                <button
                  key={sv.id}
                  onClick={() => setView(sv.view_type)}
                  className={cn('rounded-md px-1.5 py-1 text-2xs transition-colors', view === sv.view_type ? 'text-ink' : 'text-faint hover:text-muted')}
                >
                  {sv.name}
                </button>
              ))}
            </div>
          )}

          <div className="mx-1 hidden h-4 w-px bg-line sm:block" />

          <Menu
            width={200}
            trigger={
              <Button size="sm" variant="ghost" className="text-xs">
                <Filter size={12} /> Filter
                {activeFilters > 0 && <span className="rounded-full bg-brand/15 px-1 text-2xs text-brand">{activeFilters}</span>}
              </Button>
            }
          >
            <MenuLabel>Status</MenuLabel>
            <MenuItem active={!filters.status} onClick={() => setFilters({ ...filters, status: '' })}>Any status</MenuItem>
            {statuses.map((s) => (
              <MenuItem key={s.id} onClick={() => setFilters({ ...filters, status: s.id })} active={filters.status === s.id}>
                <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name}
              </MenuItem>
            ))}
            <div className="divider my-1" />
            <MenuLabel>Priority</MenuLabel>
            {['urgent', 'high', 'normal', 'low'].map((p) => (
              <MenuItem key={p} onClick={() => setFilters({ ...filters, priority: filters.priority === p ? '' : p })} active={filters.priority === p}>
                <span className="h-2 w-2 rounded-sm" style={{ background: PRIORITY_META[p].color }} />{PRIORITY_META[p].label}
              </MenuItem>
            ))}
            <div className="divider my-1" />
            <MenuItem icon={CheckSquare} active={showClosed} onClick={() => setShowClosed(!showClosed)}>Show closed</MenuItem>
          </Menu>

          <Menu
            width={190}
            trigger={<Button size="sm" variant="ghost" className="text-xs"><SlidersHorizontal size={12} /> Group</Button>}
          >
            <MenuLabel>Group by</MenuLabel>
            {[
              ['status', 'Status'], ['assignee', 'Assignee'], ['priority', 'Priority'],
              ['tag', 'Tag'], ['list', 'List'], ['none', 'None'],
            ].map(([key, label]) => (
              <MenuItem key={key} active={groupBy === key} onClick={() => setGroupBy(key)}>{label}</MenuItem>
            ))}
          </Menu>

          <Menu
            width={190}
            trigger={<Button size="sm" variant="ghost" className="text-xs"><ArrowUpDown size={12} /> Sort</Button>}
          >
            <MenuLabel>Sort by</MenuLabel>
            {(Object.keys(TASK_SORTS) as TaskSort[]).map((key) => (
              <MenuItem key={key} active={sort === key} onClick={() => setSort(key)}>{TASK_SORTS[key]}</MenuItem>
            ))}
          </Menu>

          <div className="relative ml-auto hidden w-40 md:block lg:w-56">
            <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-faint" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter tasks…"
              className="h-7 w-full rounded-md border border-line bg-bg pl-7 pr-2 text-xs placeholder:text-faint focus:border-brand/50 focus:outline-none"
            />
          </div>

          <span className="hidden text-2xs tabular-nums text-faint sm:inline">{taskCount}</span>

          <Popover
            align="right"
            defaultOpen={quickAddOpen}
            className="w-[260px]"
            trigger={<Button size="sm" variant="primary"><Plus size={13} /> New task</Button>}
          >
            <form onSubmit={(event) => { event.preventDefault(); void create(quickTitle); }}>
            <p className="mb-1.5 text-2xs font-semibold uppercase tracking-wider text-faint">Quick add</p>
            <input
              autoFocus
              value={quickTitle}
              onChange={(e) => setQuickTitle(e.target.value)}
              placeholder="Task title, press Enter"
              className="input"
            />
            <label className="mt-2 block text-xs text-muted">Assignee
              <select aria-label="Assignee" className="input mt-1" value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}>
                <option value="">Unassigned</option>
                {members.filter((member) => !member.status || member.status === 'active').map((member) => (
                  <option key={member.id} value={member.id}>{member.name}</option>
                ))}
              </select>
            </label>
            <Button type="submit" className="mt-2" size="sm" variant="primary" loading={creating} disabled={!quickTitle.trim()}>Create task</Button>
            <div className="mt-2 flex flex-wrap gap-1">
              {['Design review', 'Bug: login loop', 'Write launch post'].map((t) => (
                <button type="button" key={t} disabled={creating} onClick={() => void create(t)} className="rounded-full border border-line px-1.5 py-0.5 text-2xs text-muted hover:border-brand/40 hover:text-brand">
                  {t}
                </button>
              ))}
            </div>
            </form>
          </Popover>
        </div>
      )}
    </div>
  );
}
