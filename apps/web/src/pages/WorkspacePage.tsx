import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Lock, MoreHorizontal, Plus, Share2, Sparkles, Users } from 'lucide-react';
import { keys, useCreateTask, useMembers, useTasks, useTree, useWorkspace } from '../lib/queries';
import { useUpdateTask } from '../lib/queries';
import { useApp } from '../store/app';
import { ViewBar, type Filters, type TaskSort } from '../components/ViewBar';
import { BoardView, ViewRenderer } from '../views';
import { TaskCompletion, taskIsComplete } from '../components/TaskCompletion';
import { AvatarStack, Button, EmptyState, Menu, MenuItem, Modal, Spinner } from '../components/ui';
import { cn, fmtDate, PRIORITY_META } from '../lib/utils';
import type { Status, ViewType } from '../lib/types';
import { api, currentWorkspaceId, exportTasksCsv } from '../lib/api';
import { canExport, isCompanyAdmin, managesTasks } from '../lib/access';

const FALLBACK_STATUSES: Status[] = [
  { id: 'st1', name: 'Backlog', color: '#94a3b8', bucket: 'not_started', position: 0 },
  { id: 'st2', name: 'To Do', color: '#60a5fa', bucket: 'not_started', position: 1 },
  { id: 'st3', name: 'In Progress', color: '#f59e0b', bucket: 'active', position: 2 },
  { id: 'st4', name: 'In Review', color: '#a78bfa', bucket: 'active', position: 3 },
  { id: 'st5', name: 'Complete', color: '#22c55e', bucket: 'done', position: 4 },
  { id: 'st6', name: 'Closed', color: '#475569', bucket: 'closed', position: 5 },
];
const priorityOrder = Object.keys(PRIORITY_META);

export function WorkspacePage({ scope }: { scope: 'list' | 'space' | 'folder' | 'everything' }) {
  const params = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const scopeId = scope === 'everything' ? 'everything' : params.id ?? '';
  const { data: tree, isLoading } = useTree();
  const { data: workspace } = useWorkspace();
  const { data: members = [] } = useMembers();
  const setViewPref = useApp((s) => s.setActiveView);
  const activeViewPref = useApp((s) => s.activeViewByScope[scopeId]);
  const openTask = useApp((s) => s.openTask);
  const selected = useApp((s) => s.selectedTaskIds);
  const clearSelected = useApp((s) => s.clearSelected);
  const [view, setView] = useState<ViewType>('list');
  const [groupBy, setGroupBy] = useState('status');
  const [sort, setSort] = useState<TaskSort>('manual');
  const [search, setSearch] = useState('');
  const [showClosed, setShowClosed] = useState(true);
  const [filters, setFilters] = useState<Filters>({ status: '', assignee: '', priority: '', tag: '' });
  const [savedViews, setSavedViews] = useState<Array<{ id: string; name: string; view_type: ViewType }>>([]);
  const [listName, setListName] = useState('');
  const [creatingList, setCreatingList] = useState(false);
  const [createError, setCreateError] = useState('');
  const [exportError, setExportError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [actionMessage, setActionMessage] = useState('');
  const copyViewLink = async () => {
    try {
      await navigator.clipboard.writeText(new URL(location.pathname, location.origin).href);
      setActionMessage('Workspace link copied.');
    } catch {
      setActionMessage('Could not copy the link. Copy it from the address bar.');
    }
  };

  const list = tree?.spaces.flatMap((s) => s.lists).find((l) => l.id === scopeId);
  const space = tree?.spaces.find((s) => s.id === scopeId) ?? (list ? tree?.spaces.find((s) => s.id === list.space_id) : undefined);
  const folder = tree?.spaces.flatMap((s) => s.folders).find((f) => f.id === scopeId);
  const newListOpen = scope === 'space' && !!space && searchParams.get('new') === 'list';
  const listSpace = space ?? tree?.spaces[0];
  const canEdit = managesTasks(workspace?.role);
  const statuses = useMemo(() => {
    if (list?.statuses?.length) return list.statuses;
    const scopedLists = space?.lists ?? tree?.spaces.flatMap((item) => item.lists) ?? [];
    const byName = new Map(scopedLists.flatMap((item) => item.statuses ?? []).map((status) => [status.name, status]));
    return byName.size ? [...byName.values()] : FALLBACK_STATUSES;
  }, [list, space, tree]);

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

  const { data: tasks = [], isLoading: tasksLoading, error: taskError, refetch: retryTasks } = useTasks(query);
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
    const result = tasks.filter((task) => {
      if (filters.status && task.status_id !== filters.status &&
          (scope === 'list' || task.status_name !== statuses.find((status) => status.id === filters.status)?.name)) return false;
      if (filters.priority && task.priority !== filters.priority) return false;
      if (filters.assignee && !task.assignees?.some((a) => a.user_id === filters.assignee)) return false;
      if (filters.tag && !task.tags?.some((t) => t.id === filters.tag)) return false;
      return true;
    });
    if (sort === 'due') result.sort((a, b) => (a.due_date ?? '\uffff').localeCompare(b.due_date ?? '\uffff'));
    if (sort === 'priority') result.sort((a, b) => priorityOrder.indexOf(a.priority) - priorityOrder.indexOf(b.priority));
    if (sort === 'updated') result.sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
    return result;
  }, [tasks, filters, sort, scope, statuses]);

  const changeView = (next: ViewType) => {
    setView(next);
    setViewPref(scopeId, next);
  };

  const handleCreate = async (title: string, statusId?: string, assigneeId?: string) => {
    if (!canEdit) {
      setCreateError('Company editing permission is unavailable.');
      return false;
    }
    const targetList = scope === 'list' ? list
      : scope === 'folder' ? tree?.spaces.flatMap((item) => item.lists).find((item) => item.folder_id === scopeId)
      : scope === 'space' ? space?.lists[0] : tree?.spaces.flatMap((item) => item.lists)[0];
    if (!targetList) {
      navigate(listSpace ? `/space/${listSpace.id}?new=list` : '/settings?tab=spaces');
      return false;
    }
    setCreateError('');
    try {
      const created = await createTask.mutateAsync({
        listId: targetList.id,
        title,
        statusId: targetList.statuses.some((status) => status.id === statusId) ? statusId : undefined,
        fields: { priority: 'normal', ...(assigneeId ? { assignees: [assigneeId] } : {}) },
      });
      openTask(created.id);
      return true;
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'Could not create task.');
      return false;
    }
  };

  const closeNewList = () => {
    if (creatingList) return;
    setListName('');
    setCreateError('');
    setSearchParams((current) => { current.delete('new'); return current; }, { replace: true });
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
  const filterActive = !!search || Object.values(filters).some(Boolean);
  const firstList = list ?? space?.lists[0] ?? tree?.spaces.flatMap((entry) => entry.lists)[0];
  const emptyTasks = <EmptyState title={taskError ? 'Could not load tasks' : filterActive ? 'No matching tasks' : 'No tasks yet'}
    description={taskError?.message ?? (filterActive ? 'Try another search or clear your filters.' : canEdit ? 'Create a task to start tracking work.' : 'Tasks will appear here when they are available in this view.')}
    action={taskError ? <Button variant="outline" onClick={() => void retryTasks()}>Retry</Button> :
      filterActive ? <Button variant="outline" onClick={() => { setSearch(''); setFilters({ status: '', assignee: '', priority: '', tag: '' }); }}>Clear filters</Button> :
      canEdit && (firstList || listSpace) ? <Button variant="primary" onClick={() => navigate(firstList ? `/list/${firstList.id}?new=1` : `/space/${listSpace!.id}?new=list`)}>{firstList ? 'Create task' : 'Create list'}</Button> : undefined} />;
  const exportButton = (scope === 'everything' || scope === 'list') && canExport(workspace?.role, workspace?.roleKey) &&
    <Button variant="outline" size="sm" disabled={exporting} onClick={async () => {
      setExporting(true);
      setExportError('');
      try { await exportTasksCsv(scope === 'list' ? scopeId : undefined); }
      catch (error) { setExportError(error instanceof Error ? error.message : 'Export failed'); }
      finally { setExporting(false); }
    }}>Export CSV</Button>;

  if (workspace && !canEdit) return (
    <section className="h-full overflow-y-auto p-4">
      <h1 className="text-lg font-semibold">{title}</h1>
      {exportButton}
      {exportError && <p role="alert" className="text-danger">{exportError}</p>}
      <p className="mb-3 text-xs text-muted">{workspace.role === 'guest' ? 'Read-only access' : 'Open an assigned task to update your work.'}</p>
      <div className="my-3 flex flex-wrap gap-2">
        <input type="search" aria-label="Search tasks" placeholder="Search tasks" className="input min-h-11 min-w-0 flex-1" value={search} onChange={(event) => setSearch(event.target.value)} />
        <select aria-label="Task status" className="input min-h-11 w-auto max-w-full" value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
          <option value="">All statuses</option>{statuses.map((status) => <option key={status.id} value={status.id}>{status.name}</option>)}
        </select>
      </div>
      <div className="mb-3 flex gap-2">
        <Button variant={view !== 'board' ? 'primary' : 'ghost'} onClick={() => setView('list')}>List</Button>
        <Button variant={view === 'board' ? 'primary' : 'ghost'} onClick={() => setView('board')}>Board</Button>
      </div>
      {tasksLoading ? <Spinner /> : !filtered.length ? emptyTasks : view === 'board' ? (
        <div className="h-[55vh] min-w-0 overflow-hidden">
          <BoardView restricted tasks={filtered} statuses={statuses} members={members} groupBy="status"
            onOpen={openTask} onPatch={() => {}} onCreate={() => {}} />
        </div>
      ) : [false, true].map(completed => {
        const group = filtered.filter(task => taskIsComplete(task) === completed);
        return group.length > 0 && <section className="mb-3" key={String(completed)}>
          <h2 className="text-xs font-semibold text-muted">{completed ? 'Completed' : 'Active'}</h2>
          {group.map(task => <div className="flex min-w-0 items-center gap-2 border-b border-line" key={task.id}>
            <TaskCompletion task={task} />
            <button className={cn('min-w-0 flex-1 break-words rounded p-2 text-left text-sm hover:bg-surface', completed && 'line-through')}
              onClick={() => openTask(task.id)}>{task.title}</button>
          </div>)}
        </section>;
      })}
    </section>
  );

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
                {listSpace && <MenuItem icon={Plus} onClick={() => navigate(`/space/${listSpace.id}?new=list`)}>New list</MenuItem>}
                {isCompanyAdmin(workspace?.role) && <MenuItem icon={Users} onClick={() => navigate('/settings?tab=members')}>Manage members</MenuItem>}
                <MenuItem icon={Share2} onClick={copyViewLink}>Copy view link</MenuItem>
                {isCompanyAdmin(workspace?.role) && <MenuItem icon={Sparkles} onClick={() => navigate('/settings?tab=automations')}>Automations</MenuItem>}
              </Menu>
            </div>
            <p className="truncate text-2xs text-faint">{subtitle}</p>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {exportButton}
          {overdue > 0 && <span className="rounded-full bg-danger/10 px-2 py-0.5 text-2xs font-medium text-danger">{overdue} overdue</span>}
          <AvatarStack users={scopeMembers} size={24} max={4} />
          <Button variant="outline" size="sm" className="hidden sm:inline-flex" onClick={copyViewLink}><Share2 size={12} /> Copy link</Button>
          <Menu
            align="right"
            trigger={<button className="icon-btn" aria-label="View options"><MoreHorizontal size={15} /></button>}
          >
            {isCompanyAdmin(workspace?.role) && <MenuItem icon={Users} onClick={() => navigate('/settings?tab=members')}>Members</MenuItem>}
            {isCompanyAdmin(workspace?.role) && <MenuItem icon={Sparkles} onClick={() => navigate('/settings?tab=automations')}>Automations</MenuItem>}
            <MenuItem icon={Share2} onClick={copyViewLink}>Copy view link</MenuItem>
          </Menu>
        </div>
      </div>
      {exportError && <p role="alert" className="px-4 text-danger">{exportError}</p>}
      {actionMessage && <p role="status" className="px-4 text-xs text-muted">{actionMessage}</p>}

      <ViewBar
        key={`${scopeId}:${searchParams.get('new') ?? ''}`}
        quickAddOpen={searchParams.get('new') === '1'}
        sort={sort}
        setSort={setSort}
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
        onCreate={(title, assigneeId) => handleCreate(title, undefined, assigneeId)}
        selectedCount={selected.length}
        onClearSelection={clearSelected}
        onBulkStatus={(statusId) => {
          if (!statusId) return;
          selected.forEach((id) => updateTask.mutate({ id, patch: { status_id: statusId } }));
          clearSelected();
        }}
        onBulkDelete={async () => {
          if (!window.confirm(`Delete ${selected.length} selected tasks?`)) return;
          try {
            await api.tasks.bulk([...selected], 'delete');
            clearSelected();
            await Promise.all([queryClient.invalidateQueries({ queryKey: ['tasks'] }), queryClient.invalidateQueries({ queryKey: keys.tree })]);
          } catch (error) {
            setActionMessage(error instanceof Error ? error.message : 'Could not delete selected tasks.');
          }
        }}
        taskCount={filtered.length}
        onSaveView={saveCurrentView}
      />

      {!newListOpen && createError && <p role="alert" className="px-4 py-2 text-xs text-danger">{createError}</p>}
      <Modal open={newListOpen} onClose={closeNewList} width="max-w-sm">
        <form className="space-y-3 p-4" onSubmit={async (event) => {
          event.preventDefault();
          if (!space || !listName.trim() || creatingList) return;
          setCreatingList(true);
          setCreateError('');
          try {
            const created = await api.createList({ spaceId: space.id, name: listName.trim() });
            await queryClient.invalidateQueries({ queryKey: keys.tree });
            setListName('');
            navigate(`/list/${created.id}?new=1`, { replace: true });
          } catch (error) {
            setCreateError(error instanceof Error ? error.message : 'Could not create list.');
          } finally {
            setCreatingList(false);
          }
        }}>
          <label className="block text-sm font-semibold" htmlFor="new-list-name">New list</label>
          <input id="new-list-name" className="input" value={listName} onChange={(event) => setListName(event.target.value)} autoFocus required />
          {createError && <p role="alert" className="text-xs text-danger">{createError}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={closeNewList} disabled={creatingList}>Cancel</Button>
            <Button type="submit" variant="primary" loading={creatingList} disabled={!listName.trim() || creatingList}>Create list</Button>
          </div>
        </form>
      </Modal>

      <div className={cn('min-h-0 flex-1', view === 'board' || view === 'table' || view === 'calendar' || view === 'gantt' ? 'overflow-hidden' : 'overflow-auto scroll-thin')}>
        {isLoading || tasksLoading ? (
          <div className="flex h-40 items-center justify-center"><Spinner /></div>
        ) : taskError || !filtered.length ? emptyTasks : (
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
