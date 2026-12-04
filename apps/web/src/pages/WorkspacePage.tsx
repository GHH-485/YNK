import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { ChevronRight, Lock, MoreHorizontal, Plus, Share2, Sparkles, Users } from 'lucide-react';
import { useCreateTask, useMembers, useTasks, useTree } from '../lib/queries';
import { useUpdateTask } from '../lib/queries';
import { useApp } from '../store/app';
import { ViewBar, type Filters } from '../components/ViewBar';
import { ViewRenderer } from '../views';
import { AvatarStack, Button, Menu, MenuItem, Spinner } from '../components/ui';
import { cn, fmtDate } from '../lib/utils';
import type { Status, ViewType } from '../lib/types';
import { api, currentWorkspaceId } from '../lib/api';

const FALLBACK_STATUSES: Status[] = [
  { id: 'st1', name: 'Backlog', color: '#94a3b8', bucket: 'not_started', position: 0 },
  { id: 'st2', name: 'To Do', color: '#60a5fa', bucket: 'not_started', position: 1 },
  { id: 'st3', name: 'In Progress', color: '#f59e0b', bucket: 'active', position: 2 },
  { id: 'st4', name: 'In Review', color: '#a78bfa', bucket: 'active', position: 3 },
  { id: 'st5', name: 'Complete', color: '#22c55e', bucket: 'done', position: 4 },
  { id: 'st6', name: 'Closed', color: '#475569', bucket: 'closed', position: 5 },
];

export function WorkspacePage({ scope }: { scope: 'list' | 'space' | 'folder' | 'everything' }) {
  const params = useParams();
  const [searchParams] = useSearchParams();
  const scopeId = scope === 'everything' ? 'everything' : params.id ?? '';
  const { data: tree, isLoading } = useTree();
  const { data: members = [] } = useMembers();
  const setViewPref = useApp((s) => s.setActiveView);
  const activeViewPref = useApp((s) => s.activeViewByScope[scopeId]);
  const openTask = useApp((s) => s.openTask);
  const selected = useApp((s) => s.selectedTaskIds);
  const clearSelected = useApp((s) => s.clearSelected);
  const [view, setView] = useState<ViewType>('list');
  const [groupBy, setGroupBy] = useState('status');
  const [search, setSearch] = useState('');
  const [showClosed, setShowClosed] = useState(false);
  const [filters, setFilters] = useState<Filters>({ status: '', assignee: '', priority: '', tag: '' });
  const [savedViews, setSavedViews] = useState<Array<{ id: string; name: string; view_type: ViewType }>>([]);

  const list = tree?.spaces.flatMap((s) => s.lists).find((l) => l.id === scopeId);
  const space = tree?.spaces.find((s) => s.id === scopeId) ?? (list ? tree?.spaces.find((s) => s.id === list.space_id) : undefined);
  const folder = tree?.spaces.flatMap((s) => s.folders).find((f) => f.id === scopeId);
  const statuses = (list?.statuses?.length ? list.statuses : space?.lists[0]?.statuses) ?? FALLBACK_STATUSES;

  const query = useMemo(
    () => ({
      listId: scope === 'list' ? scopeId : undefined,
      spaceId: scope === 'space' ? scopeId : undefined,
      folderId: scope === 'folder' ? scopeId : undefined,
      everything: scope === 'everything',
      showClosed,
      includeSubtasks: false,
      search: search || undefined,
      limit: 2000,
    }),
    [scope, scopeId, showClosed, search],
  );

  const { data: tasks = [], isLoading: tasksLoading } = useTasks(query);
  const createTask = useCreateTask();
  const updateTask = useUpdateTask();

  const scopeType = scope === 'everything' ? 'workspace' : scope;
  const viewScopeId = scope === 'everything' ? currentWorkspaceId() : scopeId;

  useEffect(() => {
    api.views({ type: scopeType, id: viewScopeId }).then((views) => {
      setSavedViews(views);
      const preferred = activeViewPref ?? views.find((v) => v.view_type)?.view_type;
      if (preferred) setView(preferred as ViewType);
    }).catch(() => undefined);
  }, [scopeType, viewScopeId]);

  const saveCurrentView = async () => {
    const name = window.prompt('Name this view', `${title} · ${view}`);
    if (!name) return;
    const saved = await api.saveView({
      scopeType,
      scopeId: viewScopeId,
      name,
      viewType: view,
      config: {
        group_by: groupBy,
        show_closed: showClosed,
        filters: Object.entries(filters)
          .filter(([, value]) => value)
          .map(([field, value]) => ({ field, op: 'eq', value })),
      },
    });
    setSavedViews((views) => [...views, saved]);
  };

  useEffect(() => {
    const deepTask = searchParams.get('task');
    if (deepTask) openTask(Number(deepTask));
  }, [searchParams, openTask]);

  const filtered = useMemo(() => {
    return tasks.filter((task) => {
      if (filters.status && task.status_id !== filters.status) return false;
      if (filters.priority && task.priority !== filters.priority) return false;
      if (filters.assignee && !task.assignees?.some((a) => a.user_id === filters.assignee)) return false;
      if (filters.tag && !task.tags?.some((t) => t.id === filters.tag)) return false;
      return true;
    });
  }, [tasks, filters]);

  const changeView = (next: ViewType) => {
    setView(next);
    setViewPref(scopeId, next);
  };

  const handleCreate = async (title: string, statusId?: string) => {
    const targetList = scope === 'list' ? list : tree?.spaces[0]?.lists[0];
    if (!targetList) return;
    const created = await createTask.mutateAsync({
      listId: targetList.id,
      title,
      fields: { status_id: statusId ?? statuses[1]?.id, priority: 'normal' },
    });
    openTask(created.id);
  };

  const breadcrumb = [space?.name, folder?.name].filter(Boolean).join(' / ');
  const title = scope === 'everything' ? 'Everything' : list?.name ?? space?.name ?? folder?.name ?? 'Workspace';
  const subtitle =
    scope === 'everything' ? 'All work you can access across every space'
    : scope === 'list' ? breadcrumb
    : scope === 'space' ? space?.description ?? `${space?.lists.length ?? 0} lists`
    : scope === 'folder' ? breadcrumb
    : '';
  const scopeMembers = useMemo(() => {
    const ids = new Set(filtered.flatMap((t) => t.assignees.map((a) => a.user_id)));
    return members.filter((m) => ids.has(m.id));
  }, [filtered, members]);

  const overdue = filtered.filter((t) => t.due_date && !t.completed_at && new Date(t.due_date) < new Date()).length;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 px-3 pt-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          {list?.icon && <span className="text-lg">{list.icon === 'list-checks' ? '☑' : '▤'}</span>}
          {space && !list && <span className="h-6 w-6 rounded-md" style={{ background: `${space.color}30` }} />}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="truncate text-lg font-semibold tracking-tight">{title}</h1>
              {scope === 'space' && space?.privacy === 'private' && <Lock size={12} className="text-faint" />}
              <Menu
                align="left"
                width={190}
                trigger={<button className="icon-btn h-6 w-6"><ChevronRight size={13} className="rotate-90" /></button>}
              >
                <MenuItem icon={Plus}>New list</MenuItem>
                <MenuItem icon={Users}>Manage members</MenuItem>
                <MenuItem icon={Share2}>Share</MenuItem>
                <MenuItem icon={Sparkles}>Automations</MenuItem>
              </Menu>
            </div>
            <p className="truncate text-2xs text-faint">{subtitle}</p>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {overdue > 0 && <span className="rounded-full bg-danger/10 px-2 py-0.5 text-2xs font-medium text-danger">{overdue} overdue</span>}
          <AvatarStack users={scopeMembers} size={24} max={4} />
          <Button variant="outline" size="sm" className="hidden sm:inline-flex"><Share2 size={12} /> Share</Button>
          <Menu
            align="right"
            trigger={<button className="icon-btn"><MoreHorizontal size={15} /></button>}
          >
            <MenuItem icon={Users}>Members</MenuItem>
            <MenuItem icon={Sparkles}>Automations</MenuItem>
            <MenuItem icon={MoreHorizontal}>List settings</MenuItem>
          </Menu>
        </div>
      </div>

      <ViewBar
        view={view}
        setView={changeView}
        savedViews={savedViews}
        groupBy={groupBy}
        setGroupBy={setGroupBy}
        search={search}
        setSearch={setSearch}
        showClosed={showClosed}
        setShowClosed={setShowClosed}
        filters={filters}
        setFilters={setFilters}
        statuses={statuses}
        members={members}
        onCreate={handleCreate}
        selectedCount={selected.length}
        onClearSelection={clearSelected}
        onBulkStatus={(statusId) => {
          if (!statusId) return;
          selected.forEach((id) => updateTask.mutate({ id, patch: { status_id: statusId } }));
          clearSelected();
        }}
        onBulkDelete={() => {
          selected.forEach((id) => api.tasks.remove(id));
          clearSelected();
        }}
        taskCount={filtered.length}
        onSaveView={saveCurrentView}
      />

      <div className={cn('min-h-0 flex-1', view === 'board' || view === 'table' || view === 'calendar' || view === 'gantt' ? 'overflow-hidden' : 'overflow-auto scroll-thin')}>
        {isLoading || tasksLoading ? (
          <div className="flex h-40 items-center justify-center"><Spinner /></div>
        ) : (
          <ViewRenderer
            view={view}
            tasks={filtered}
            statuses={statuses}
            members={members}
            groupBy={groupBy}
            onOpen={openTask}
            onPatch={(id, patch) => updateTask.mutate({ id, patch })}
            onCreate={handleCreate}
          />
        )}
      </div>
    </div>
  );
}
