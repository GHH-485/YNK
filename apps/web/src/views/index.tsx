import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  DndContext, DragEndEvent, DragOverlay, PointerSensor, useDraggable, useDroppable, useSensor, useSensors,
} from '@dnd-kit/core';
import {
  AlertTriangle, ArrowRight, CalendarDays, Check, ChevronDown, ChevronRight, Circle,
  Clock, GripVertical, MapPin, MessageSquare, Plus, Search, Sparkles, Star, Timer, Users, X,
} from 'lucide-react';
import {
  addDays, cn, colorFor, DAY, fmtDate, fmtDuration, fmtMinutes, groupBy, initials,
  isOverdue, PRIORITY_META, relTime, startOfDay,
} from '../lib/utils';
import type { Status, Task, User, ViewType } from '../lib/types';
import { Avatar, AvatarStack, Badge, Checkbox, EmptyState, Progress, StatusDot, Tooltip } from '../components/ui';
import { useActivity } from '../lib/queries';
import { useApp } from '../store/app';
import { TaskCompletion, taskIsComplete } from '../components/TaskCompletion';

export interface ViewProps {
  tasks: Task[];
  statuses: Status[];
  members: User[];
  groupBy: string;
  onOpen: (id: number) => void;
  onPatch: (id: number, patch: Record<string, any>) => void;
  onCreate: (title: string, statusId?: string) => void;
}

const statusOf = (task: Task, statuses: Status[]) =>
  statuses.find((s) => s.id === task.status_id) ?? {
    id: 'none', name: task.status_name ?? 'No status', color: task.status_color ?? '#94a3b8',
    bucket: (task.status_bucket as any) ?? 'not_started', position: 99,
  };

function groupKey(task: Task, groupBy: string, statuses: Status[], members: User[]) {
  switch (groupBy) {
    case 'assignee':
      return task.assignees?.[0]?.name ?? 'Unassigned';
    case 'priority':
      return PRIORITY_META[task.priority]?.label ?? 'None';
    case 'tag':
      return task.tags?.[0]?.name ?? 'No tag';
    case 'list':
      return task.list_name ?? 'No list';
    case 'none':
      return 'All tasks';
    default:
      return statusOf(task, statuses).name;
  }
}

function groupColor(task: Task, groupBy: string, statuses: Status[]) {
  if (groupBy === 'priority') return PRIORITY_META[task.priority]?.color ?? '#94a3b8';
  if (groupBy === 'assignee') return colorFor(task.assignees?.[0]?.name ?? 'unassigned');
  if (groupBy === 'tag') return task.tags?.[0]?.color ?? '#64748b';
  return statusOf(task, statuses).color;
}

// ── List ────────────────────────────────────────────────────────────────────
export function ListView({ tasks, statuses, members, groupBy, onOpen, onPatch, onCreate }: ViewProps) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [adding, setAdding] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [expanded, setExpanded] = useState<number[]>([]);

  const ordered = useMemo(() => {
    if (groupBy === 'status') {
      const byName = groupBy_(tasks, (t) => statusOf(t, statuses).name);
      return statuses
        .map((s) => ({ key: s.name, color: s.color, tasks: byName[s.name] ?? [] }))
        .concat(
          Object.entries(byName)
            .filter(([name]) => !statuses.some((s) => s.name === name))
            .map(([key, items]) => ({ key, color: '#94a3b8', tasks: items })),
        );
    }
    const grouped = groupBy_(tasks, (t) => groupKey(t, groupBy, statuses, members));
    return Object.entries(grouped).map(([key, items]) => ({
      key,
      color: groupColor(items[0], groupBy, statuses),
      tasks: items,
    }));
  }, [tasks, groupBy, statuses, members]);

  const toggle = (key: string) =>
    setCollapsed((c) => (c.includes(key) ? c.filter((x) => x !== key) : [...c, key]));

  const totalEstimate = tasks.reduce((a, t) => a + Number(t.time_estimate ?? 0), 0);
  const totalTracked = tasks.reduce((a, t) => a + Number(t.time_tracked ?? t.timeTracked ?? 0), 0);
  const totalPoints = tasks.reduce((a, t) => a + Number(t.sprint_points ?? 0), 0);

  return (
    <div className="pb-24">
      <div className="sticky top-0 z-10 hidden grid-cols-[minmax(0,1fr)_130px_120px_110px_90px_80px_60px] gap-2 border-b border-line bg-bg/95 px-4 py-1.5 text-2xs font-medium uppercase tracking-wider text-faint backdrop-blur md:grid">
        <span>Task</span><span>Assignee</span><span>Due date</span><span>Priority</span>
        <span>Status</span><span>Estimate</span><span className="text-right">Points</span>
      </div>
      {ordered.map((group) => {
        const done = group.tasks.filter((t) => ['done', 'closed'].includes(statusOf(t, statuses).bucket)).length;
        const isCollapsed = collapsed.includes(group.key);
        return (
          <section key={group.key}>
            <button
              onClick={() => toggle(group.key)}
              className="group sticky top-[29px] z-[5] flex w-full items-center gap-2 border-b border-line/60 bg-bg/95 px-4 py-1.5 text-left backdrop-blur"
            >
              {isCollapsed ? <ChevronRight size={12} className="text-faint" /> : <ChevronDown size={12} className="text-faint" />}
              <span className="h-2 w-2 rounded-full" style={{ background: group.color }} />
              <span className="text-xs font-semibold" style={{ color: group.color }}>{group.key}</span>
              <span className="text-2xs tabular-nums text-faint">{group.tasks.length}</span>
              {group.tasks.length > 0 && (
                <span className="ml-auto hidden items-center gap-2 text-2xs text-faint sm:flex">
                  <Progress value={(done / group.tasks.length) * 100} height={4} className="w-16" color={group.color} />
                  {Math.round((done / group.tasks.length) * 100)}%
                </span>
              )}
            </button>
            {!isCollapsed && (
              <>
                {group.tasks.map((task) => (
                  <ListRow
                    key={task.id}
                    task={task}
                    status={statusOf(task, statuses)}
                    members={members}
                    onOpen={onOpen}
                    onPatch={onPatch}
                    expanded={expanded.includes(task.id)}
                    onToggleExpand={() =>
                      setExpanded((e) => (e.includes(task.id) ? e.filter((x) => x !== task.id) : [...e, task.id]))
                    }
                  />
                ))}
                {adding === group.key ? (
                  <div className="flex items-center gap-2 border-b border-line/50 px-4 py-2">
                    <Plus size={13} className="text-brand" />
                    <input
                      autoFocus
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && title.trim()) {
                          const status = statuses.find((s) => s.name === group.key);
                          onCreate(title.trim(), status?.id);
                          setTitle('');
                        }
                        if (e.key === 'Escape') setAdding(null);
                      }}
                      onBlur={() => { setAdding(null); setTitle(''); }}
                      placeholder={`New task in ${group.key}…`}
                      className="flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
                    />
                  </div>
                ) : (
                  <button
                    onClick={() => setAdding(group.key)}
                    className="flex w-full items-center gap-2 border-b border-line/40 px-4 py-1.5 text-xs text-faint hover:bg-elevated/40 hover:text-muted"
                  >
                    <Plus size={12} /> Add task
                  </button>
                )}
              </>
            )}
          </section>
        );
      })}
      {!tasks.length && (
        <EmptyState
          icon={ListIcon}
          title="No tasks match this view"
          description="Adjust your filters, or add the first task to get this list moving."
        />
      )}
      <div className="sticky bottom-0 flex items-center gap-4 border-t border-line bg-surface/95 px-4 py-2 text-2xs text-muted backdrop-blur">
        <span className="font-medium text-ink">{tasks.length} tasks</span>
        <span>{fmtMinutes(totalEstimate) || '0m'} estimated</span>
        <span>{fmtDuration(totalTracked)} tracked</span>
        <span className="ml-auto hidden sm:inline">{totalPoints} points</span>
      </div>
    </div>
  );
}

const ListIcon = Search;

function groupBy_<T>(items: T[], key: (t: T) => string): Record<string, T[]> {
  return groupBy(items, key);
}

function ListRow({
  task, status, members, onOpen, onPatch, expanded, onToggleExpand,
}: {
  task: Task;
  status: Status;
  members: User[];
  onOpen: (id: number) => void;
  onPatch: (id: number, patch: Record<string, any>) => void;
  expanded: boolean;
  onToggleExpand: () => void;
}) {
  const selected = useApp((s) => s.selectedTaskIds.includes(task.id));
  const toggleSelected = useApp((s) => s.toggleSelected);
  const subtasks = task.subtasks ?? [];
  const progress = task.checklist?.total ? Math.round((task.checklist.resolved / task.checklist.total) * 100) : null;

  return (
    <>
      <div
        onClick={() => onOpen(task.id)}
        className={cn(
          'group grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-line/40 px-3 py-2 transition-colors hover:bg-elevated/60 md:grid-cols-[minmax(0,1fr)_130px_120px_110px_90px_80px_60px] md:px-4',
          selected && 'bg-brand/[0.04]',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span onClick={(e) => e.stopPropagation()} className="opacity-0 transition-opacity group-hover:opacity-100">
            <Checkbox checked={selected} onChange={() => toggleSelected(task.id)} />
          </span>
          {subtasks.length > 0 && (
            <button onClick={(e) => { e.stopPropagation(); onToggleExpand(); }} className="text-faint hover:text-ink">
              {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            </button>
          )}
          <TaskCompletion task={task} />
          <StatusDot color={status.color} />
          <span className={cn('min-w-0 truncate text-[13px] font-medium', taskIsComplete(task) && 'line-through')}>{task.title}</span>
          {task.tags.slice(0, 2).map((tag) => (
            <span key={tag.id} className="hidden shrink-0 rounded-full px-1.5 text-2xs lg:inline" style={{ background: `${tag.color}20`, color: tag.color }}>{tag.name}</span>
          ))}
          {progress !== null && (
            <Tooltip label={`${task.checklist?.resolved}/${task.checklist?.total} checklist items`}>
              <span className="hidden items-center gap-1 text-2xs text-faint md:flex">
                <Circle size={6} className="fill-current" />{progress}%
              </span>
            </Tooltip>
          )}
          {(task.dependencies?.length ?? 0) > 0 && <span className="text-2xs text-faint">⛓</span>}
          {task.commentCount ? <span className="hidden items-center gap-0.5 text-2xs text-faint sm:flex"><MessageSquare size={9} />{task.commentCount}</span> : null}
        </div>
        <div className="hidden md:block">
          <AvatarStack users={task.assignees.map((a) => ({ ...a, avatar_url: a.avatar_url }))} size={20} />
        </div>
        <div className={cn('hidden text-xs md:block', isOverdue(task) ? 'font-medium text-danger' : 'text-muted')}>
          {task.due_date ? fmtDate(task.due_date) : '—'}
        </div>
        <div className="hidden md:block">
          <Badge color={PRIORITY_META[task.priority]?.color}>{PRIORITY_META[task.priority]?.label}</Badge>
        </div>
        <div className="hidden md:block">
          <span className="inline-flex items-center gap-1 text-xs" style={{ color: status.color }}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: status.color }} />{status.name}
          </span>
        </div>
        <div className="hidden text-xs text-muted md:block">{fmtMinutes(task.time_estimate) || '—'}</div>
        <div className="hidden text-right text-xs tabular-nums text-muted md:block">{task.sprint_points ?? '—'}</div>
        <div className="flex items-center gap-1 md:hidden">
          <AvatarStack users={task.assignees} size={18} />
          {task.due_date && <span className={cn('text-2xs', isOverdue(task) ? 'text-danger' : 'text-faint')}>{fmtDate(task.due_date)}</span>}
        </div>
      </div>
      {expanded && subtasks.map((sub) => (
        <div
          key={sub.id}
          onClick={() => onOpen(sub.id as number)}
          className="flex cursor-pointer items-center gap-2 border-b border-line/30 bg-bg/40 py-1.5 pl-10 pr-4 text-xs text-muted hover:bg-elevated/40"
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: sub.status_color ?? '#94a3b8' }} />
          <span className="flex-1 truncate">{sub.title}</span>
          <span className="text-2xs text-faint">{sub.due_date ? fmtDate(sub.due_date) : ''}</span>
        </div>
      ))}
    </>
  );
}

// ── Board ───────────────────────────────────────────────────────────────────
function BoardCard({ task, statuses, onOpen, restricted }: { task: Task; statuses: Status[]; onOpen: (id: number) => void; restricted?: boolean }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `task-${task.id}`,
    data: { task },
    disabled: restricted,
  });
  const status = statusOf(task, statuses);
  const progress = task.checklist?.total ? Math.round((task.checklist.resolved / task.checklist.total) * 100) : null;
  return (
    <div
      ref={setNodeRef}
      style={{ transform: transform ? `translate3d(${transform.x}px,${transform.y}px,0)` : undefined }}
      className={cn(
        'group cursor-grab rounded-lg border border-line bg-surface p-2.5 shadow-sm transition-shadow hover:shadow-panel active:cursor-grabbing',
        isDragging && 'z-50 opacity-80 shadow-pop',
      )}
      onClick={() => onOpen(task.id)}
      {...(!restricted && listeners)}
      {...(!restricted && attributes)}
    >
      {task.cover_image && <img src={task.cover_image} alt="" className="mb-2 h-24 w-full rounded-md object-cover" />}
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="font-mono text-2xs text-faint">{task.custom_id}</span>
        <div className="flex-1" />
        {task.tags.slice(0, 1).map((tag) => (
          <span key={tag.id} className="rounded-full px-1.5 text-2xs" style={{ background: `${tag.color}20`, color: tag.color }}>{tag.name}</span>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <TaskCompletion task={task} />
        <p className={cn('min-w-0 break-words text-[13px] font-medium leading-snug', taskIsComplete(task) && 'line-through')}>{task.title}</p>
      </div>
      {progress !== null && <Progress value={progress} height={3} className="mt-2" color={status.color} />}
      <div className="mt-2 flex items-center gap-1.5">
        <Badge color={PRIORITY_META[task.priority]?.color}>{PRIORITY_META[task.priority]?.label}</Badge>
        {task.due_date && (
          <span className={cn('flex items-center gap-0.5 text-2xs', isOverdue(task) ? 'text-danger' : 'text-faint')}>
            <CalendarDays size={9} />{fmtDate(task.due_date)}
          </span>
        )}
        <div className="flex-1" />
        {task.commentCount ? <span className="flex items-center gap-0.5 text-2xs text-faint"><MessageSquare size={9} />{task.commentCount}</span> : null}
        {task.subtasks?.length ? <span className="text-2xs text-faint">☑ {task.subtasks.length}</span> : null}
        <AvatarStack users={task.assignees} size={18} max={2} />
      </div>
    </div>
  );
}

function BoardColumn({
  id, label, color, tasks, wip, statuses, onOpen, onCreate, restricted,
}: {
  id: string; label: string; color: string; tasks: Task[]; wip?: number;
  statuses: Status[]; onOpen: (id: number) => void; onCreate: (title: string, statusId?: string) => void; restricted?: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `col-${id}` });
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const overLimit = Boolean(wip && tasks.length > wip);

  return (
    <div className="flex w-[280px] shrink-0 flex-col rounded-xl bg-board/70" style={{ background: 'rgb(var(--board))' }}>
      <div className="flex items-center gap-1.5 px-2.5 py-2">
        <span className="h-2 w-2 rounded-full" style={{ background: color }} />
        <span className="text-xs font-semibold" style={{ color }}>{label}</span>
        <span className="rounded-full bg-elevated px-1.5 text-2xs text-muted">{tasks.length}</span>
        {wip ? <span className={cn('text-2xs', overLimit ? 'text-danger' : 'text-faint')}>/ {wip}</span> : null}
        {overLimit && <AlertTriangle size={11} className="text-danger" />}
        <div className="flex-1" />
        {!restricted && <button onClick={() => setAdding(true)} className="icon-btn h-5 w-5"><Plus size={12} /></button>}
      </div>
      <div ref={setNodeRef} className={cn('flex min-h-[120px] flex-1 flex-col gap-1.5 overflow-y-auto px-1.5 pb-1.5 scroll-thin', isOver && 'bg-brand/[0.04]')}>
        {tasks.map((task) => <BoardCard key={task.id} task={task} statuses={statuses} onOpen={onOpen} restricted={restricted} />)}
        {adding && (
          <div className="rounded-lg border border-line bg-surface p-1.5">
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && title.trim()) {
                  onCreate(title.trim(), statuses.find((s) => s.name === label)?.id);
                  setTitle(''); setAdding(false);
                }
                if (e.key === 'Escape') { setAdding(false); setTitle(''); }
              }}
              onBlur={() => { setAdding(false); setTitle(''); }}
              placeholder="Task title…"
              className="w-full bg-transparent px-1 py-0.5 text-[13px] outline-none"
            />
          </div>
        )}
        {!tasks.length && !adding && <p className="px-2 py-4 text-center text-2xs text-faint">{restricted ? 'No tasks' : 'Drop tasks here'}</p>}
      </div>
    </div>
  );
}

export function BoardView({ tasks, statuses, members, groupBy, onOpen, onPatch, onCreate, restricted }: ViewProps & { restricted?: boolean }) {
  const [active, setActive] = useState<Task | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const columns = useMemo(() => {
    if (groupBy === 'status') {
      return statuses.map((s) => ({
        id: s.id, label: s.name, color: s.color,
        tasks: tasks.filter((t) => t.status_id === s.id),
      }));
    }
    const grouped = groupBy_(tasks, (t) => groupKey(t, groupBy, statuses, members));
    return Object.entries(grouped).map(([label, items]) => ({
      id: label, label, color: groupColor(items[0], groupBy, statuses), tasks: items,
    }));
  }, [tasks, groupBy, statuses, members]);

  const onDragEnd = (event: DragEndEvent) => {
    setActive(null);
    const task = event.active.data.current?.task as Task | undefined;
    const overId = event.over?.id as string | undefined;
    if (!task || !overId?.startsWith('col-')) return;
    const target = overId.slice(4);
    if (groupBy === 'status' && target !== task.status_id) onPatch(task.id, { status_id: target });
    else if (groupBy === 'priority') onPatch(task.id, { priority: target.toLowerCase() });
  };

  return (
    <DndContext
      sensors={sensors}
      onDragStart={(e) => setActive(e.active.data.current?.task as Task)}
      onDragEnd={onDragEnd}
      onDragCancel={() => setActive(null)}
    >
      <div className="flex h-full gap-2 overflow-x-auto overflow-y-hidden p-2.5 scroll-thin">
        {columns.map((col) => (
          <BoardColumn
            key={col.id}
            id={col.id}
            label={col.label}
            color={col.color}
            tasks={col.tasks}
            wip={col.label === 'In Progress' ? 3 : undefined}
            statuses={statuses}
            onOpen={onOpen}
            onCreate={onCreate}
            restricted={restricted}
          />
        ))}
        {!restricted && <button className="flex w-[240px] shrink-0 items-center justify-center gap-1 rounded-xl border border-dashed border-line text-xs text-faint hover:border-faint hover:text-muted">
          <Plus size={13} /> Add group
        </button>}
      </div>
      <DragOverlay>
        {active && (
          <div className="w-[270px] rotate-2 rounded-lg border border-brand/40 bg-surface p-2.5 shadow-pop">
            <p className="text-[13px] font-medium">{active.title}</p>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

// ── Table ───────────────────────────────────────────────────────────────────
export function TableView({ tasks, statuses, members, onOpen, onPatch }: ViewProps) {
  const [focus, setFocus] = useState<number>(-1);
  const selected = useApp((s) => s.selectedTaskIds);
  const toggleSelected = useApp((s) => s.toggleSelected);
  const setSelected = useApp((s) => s.setSelected);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && selected.length) {
        const rows = tasks
          .filter((t) => selected.includes(t.id))
          .map((t) => [t.custom_id, t.title, t.status_name, t.priority, t.due_date ?? '', (t.assignees ?? []).map((a) => a.name).join('; ')].join('\t'))
          .join('\n');
        navigator.clipboard?.writeText(rows);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selected, tasks]);

  const columns = [
    { key: 'title', label: 'Task', width: 'minmax(240px,1fr)' },
    { key: 'status', label: 'Status', width: '130px' },
    { key: 'priority', label: 'Priority', width: '110px' },
    { key: 'assignees', label: 'Assignee', width: '130px' },
    { key: 'due', label: 'Due date', width: '110px' },
    { key: 'estimate', label: 'Estimate', width: '90px' },
    { key: 'points', label: 'Points', width: '70px' },
    { key: 'tags', label: 'Tags', width: '120px' },
  ];

  return (
    <div className="h-full overflow-auto scroll-thin">
      <div className="min-w-[900px]">
        <div className="sticky top-0 z-10 flex border-b border-line bg-surface/95 text-2xs font-medium uppercase tracking-wider text-faint backdrop-blur">
          <div className="flex w-8 shrink-0 items-center justify-center border-r border-line py-1.5">
            <Checkbox checked={selected.length === tasks.length && tasks.length > 0} onChange={(v: boolean) => setSelected(v ? tasks.map((t) => t.id) : [])} />
          </div>
          <div className="w-10 shrink-0 border-r border-line py-1.5 text-center">#</div>
          {columns.map((col) => (
            <div key={col.key} className="shrink-0 border-r border-line px-2 py-1.5" style={{ width: col.width }}>{col.label}</div>
          ))}
        </div>
        {tasks.map((task, index) => {
          const status = statusOf(task, statuses);
          return (
            <div
              key={task.id}
              onClick={() => onOpen(task.id)}
              className={cn(
                'group flex border-b border-line/50 text-xs hover:bg-elevated/60',
                focus === index && 'bg-brand/[0.05]',
                selected.includes(task.id) && 'bg-brand/[0.04]',
              )}
              tabIndex={0}
              onFocus={() => setFocus(index)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onOpen(task.id);
                if (e.key === 'ArrowDown') { e.preventDefault(); (e.currentTarget.nextElementSibling as HTMLElement)?.focus(); }
                if (e.key === 'ArrowUp') { e.preventDefault(); (e.currentTarget.previousElementSibling as HTMLElement)?.focus(); }
              }}
            >
              <div className="flex w-8 shrink-0 items-center justify-center border-r border-line/50" onClick={(e) => e.stopPropagation()}>
                <Checkbox checked={selected.includes(task.id)} onChange={() => toggleSelected(task.id)} />
              </div>
              <div className="w-10 shrink-0 border-r border-line/50 py-1.5 text-center font-mono text-2xs text-faint">{index + 1}</div>
              <div className="flex items-center gap-1.5 border-r border-line/50 px-2 py-1.5" style={{ width: 'minmax(240px,1fr)' }}>
                <StatusDot color={status.color} />
                <TaskCompletion task={task} />
                <span className={cn('truncate text-[13px]', taskIsComplete(task) && 'line-through')}>{task.title}</span>
              </div>
              <div className="border-r border-line/50 px-2 py-1.5" style={{ width: 130 }}>
                <span className="text-xs" style={{ color: status.color }}>{status.name}</span>
              </div>
              <div className="border-r border-line/50 px-2 py-1.5" style={{ width: 110 }}>
                <span className="text-xs" style={{ color: PRIORITY_META[task.priority]?.color }}>{PRIORITY_META[task.priority]?.label}</span>
              </div>
              <div className="border-r border-line/50 px-2 py-1.5" style={{ width: 130 }}>
                <span className="truncate text-xs text-muted">{task.assignees.map((a) => a.name?.split(' ')[0]).join(', ') || '—'}</span>
              </div>
              <div className="border-r border-line/50 px-2 py-1.5 text-xs" style={{ width: 110, color: isOverdue(task) ? '#ef4444' : undefined }}>
                {task.due_date ? fmtDate(task.due_date) : '—'}
              </div>
              <div className="border-r border-line/50 px-2 py-1.5 text-xs text-muted" style={{ width: 90 }}>{fmtMinutes(task.time_estimate) || '—'}</div>
              <div className="border-r border-line/50 px-2 py-1.5 text-xs tabular-nums text-muted" style={{ width: 70 }}>{task.sprint_points ?? '—'}</div>
              <div className="flex items-center gap-1 px-2 py-1.5" style={{ width: 120 }}>
                {task.tags.slice(0, 2).map((t) => <span key={t.id} className="h-1.5 w-1.5 rounded-full" style={{ background: t.color }} title={t.name} />)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Calendar ────────────────────────────────────────────────────────────────
export function CalendarView({ tasks, onOpen, onPatch, onCreate }: ViewProps) {
  const [mode, setMode] = useState<'month' | 'week' | '4day' | 'day'>('month');
  const [cursor, setCursor] = useState(() => new Date());
  const [dragId, setDragId] = useState<number | null>(null);

  const days = useMemo(() => {
    if (mode === 'month') {
      const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      const start = addDays(first, -((first.getDay() + 6) % 7));
      return Array.from({ length: 42 }).map((_, i) => addDays(start, i));
    }
    const count = mode === 'day' ? 1 : mode === '4day' ? 4 : 7;
    const start = addDays(startOfDay(cursor), -((cursor.getDay() + 6) % 7));
    return Array.from({ length: count }).map((_, i) => addDays(start, i));
  }, [cursor, mode]);

  const byDay = useMemo(() => {
    const map: Record<string, Task[]> = {};
    for (const task of tasks) {
      if (!task.due_date) continue;
      const key = startOfDay(task.due_date).toDateString();
      (map[key] ??= []).push(task);
    }
    return map;
  }, [tasks]);

  const unscheduled = tasks.filter((t) => !t.due_date);
  const label = cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
          <div className="flex items-center gap-1">
            <button className="icon-btn" onClick={() => setCursor(addDays(cursor, mode === 'month' ? -30 : -7))}>‹</button>
            <button className="btn h-7 text-xs" onClick={() => setCursor(new Date())}>Today</button>
            <button className="icon-btn" onClick={() => setCursor(addDays(cursor, mode === 'month' ? 30 : 7))}>›</button>
          </div>
          <span className="text-[13px] font-semibold">{label}</span>
          <div className="flex-1" />
          <div className="flex rounded-md bg-bg p-0.5">
            {(['day', '4day', 'week', 'month'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={cn('rounded px-1.5 py-0.5 text-2xs', mode === m ? 'bg-elevated text-ink' : 'text-muted')}
              >
                {m === '4day' ? '4 days' : m}
              </button>
            ))}
          </div>
        </div>
        <div className={cn('flex-1 overflow-auto scroll-thin', mode === 'month' ? '' : 'p-2')}>
          <div className={cn('grid', mode === 'month' ? 'grid-cols-7' : mode === 'week' ? 'grid-cols-7' : mode === '4day' ? 'grid-cols-4' : 'grid-cols-1')}>
            {days.map((day) => {
              const items = byDay[startOfDay(day).toDateString()] ?? [];
              const isToday = day.toDateString() === new Date().toDateString();
              const inMonth = mode !== 'month' || day.getMonth() === cursor.getMonth();
              return (
                <div
                  key={day.toISOString()}
                  className={cn(
                    'min-h-[112px] border-b border-r border-line/60 p-1.5 transition-colors',
                    mode === 'month' && !inMonth && 'opacity-40',
                    dragId && 'hover:bg-brand/[0.04]',
                  )}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (dragId) {
                      onPatch(dragId, { due_date: day.toISOString() });
                      setDragId(null);
                    }
                  }}
                  onDoubleClick={() => onCreate('Untitled task')}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-2xs text-faint">{day.toLocaleDateString(undefined, { weekday: 'short' })}</span>
                    <span className={cn('flex h-5 w-5 items-center justify-center rounded-full text-2xs', isToday ? 'bg-brand font-semibold text-brand-ink' : 'text-muted')}>
                      {day.getDate()}
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    {items.slice(0, mode === 'month' ? 3 : 8).map((task) => (
                      <button
                        key={task.id}
                        draggable
                        onDragStart={() => setDragId(task.id)}
                        onClick={() => onOpen(task.id)}
                        className="flex w-full items-center gap-1 truncate rounded px-1 py-0.5 text-left text-2xs hover:bg-elevated"
                        style={{ borderLeft: `2px solid ${task.status_color ?? '#6366f1'}` }}
                      >
                        <span className="truncate">{task.title}</span>
                      </button>
                    ))}
                    {items.length > 3 && mode === 'month' && <p className="pl-1 text-2xs text-faint">+{items.length - 3} more</p>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <aside className="hidden w-[230px] shrink-0 border-l border-line p-3 lg:block">
        <p className="label mb-2">Unscheduled ({unscheduled.length})</p>
        <div className="space-y-1">
          {unscheduled.slice(0, 14).map((task) => (
            <button
              key={task.id}
              draggable
              onDragStart={() => setDragId(task.id)}
              onClick={() => onOpen(task.id)}
              className="block w-full truncate rounded-md border border-line px-2 py-1 text-left text-2xs text-muted hover:bg-elevated hover:text-ink"
            >
              {task.title}
            </button>
          ))}
        </div>
        <div className="mt-4 rounded-lg border border-dashed border-line p-2 text-2xs text-faint">
          Drag tasks onto a day to schedule them. Drag between days to reschedule.
        </div>
      </aside>
    </div>
  );
}

// ── Gantt ───────────────────────────────────────────────────────────────────
export function GanttView({ tasks, statuses, onOpen, onPatch }: ViewProps) {
  const dated = tasks.filter((t) => t.due_date || t.start_date);
  const allDates = dated.flatMap((t) => [
    new Date(t.start_date ?? t.due_date!).getTime(),
    new Date(t.due_date ?? t.start_date!).getTime(),
  ]);
  const min = allDates.length ? Math.min(...allDates) : Date.now();
  const max = allDates.length ? Math.max(...allDates) : Date.now() + 14 * DAY;
  const start = addDays(startOfDay(new Date(min)), -3);
  const end = addDays(startOfDay(new Date(max)), 6);
  const days = Math.max(7, Math.round((end.getTime() - start.getTime()) / DAY));
  const dayWidth = 30;
  const [dragging, setDragging] = useState<{ id: number; startX: number; start: number; due: number } | null>(null);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: MouseEvent) => {
      const deltaDays = Math.round((e.clientX - dragging.startX) / dayWidth);
      if (deltaDays === 0) return;
      const patch: Record<string, any> = {};
      if (dragging.due) patch.due_date = new Date(dragging.due + deltaDays * DAY).toISOString();
      if (dragging.start) patch.start_date = new Date(dragging.start + deltaDays * DAY).toISOString();
      onPatch(dragging.id, patch);
      setDragging({ ...dragging, startX: e.clientX, start: dragging.start + deltaDays * DAY, due: dragging.due + deltaDays * DAY });
    };
    const up = () => setDragging(null);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
  }, [dragging, onPatch]);

  const critical = new Set<number>();
  for (const task of dated) if (task.priority === 'urgent' || isOverdue(task)) critical.add(task.id);

  return (
    <div className="h-full overflow-auto scroll-thin">
      <div className="flex min-w-[900px]">
        <div className="sticky left-0 z-10 w-[250px] shrink-0 border-r border-line bg-surface">
          <div className="h-9 border-b border-line px-3 py-2 text-2xs font-semibold uppercase tracking-wider text-faint">Task</div>
          {dated.map((task) => (
            <div key={task.id} className="flex h-9 items-center gap-1.5 border-b border-line/50 px-3 text-xs hover:bg-elevated">
              <StatusDot color={task.status_color} />
              <button onClick={() => onOpen(task.id)} className="truncate text-left hover:underline">{task.title}</button>
              {critical.has(task.id) && <span className="ml-auto text-2xs text-danger">!</span>}
            </div>
          ))}
        </div>
        <div className="relative flex-1" style={{ width: days * dayWidth }}>
          <div className="sticky top-0 z-[5] flex h-9 border-b border-line bg-surface/95 backdrop-blur">
            {Array.from({ length: days }).map((_, i) => {
              const d = addDays(start, i);
              const weekend = [0, 6].includes(d.getDay());
              return (
                <div key={i} className={cn('border-r border-line/40 text-center text-2xs leading-9 text-faint', weekend && 'bg-elevated/40')} style={{ width: dayWidth }}>
                  {d.getDate()}
                </div>
              );
            })}
          </div>
          {dated.map((task) => {
            const taskStart = new Date(task.start_date ?? task.due_date!).getTime();
            const taskEnd = new Date(task.due_date ?? task.start_date!).getTime();
            const left = Math.max(0, Math.round((taskStart - start.getTime()) / DAY)) * dayWidth;
            const width = Math.max(dayWidth - 4, (Math.round((taskEnd - taskStart) / DAY) + 1) * dayWidth - 4);
            return (
              <div key={task.id} className="relative h-9 border-b border-line/40">
                {Array.from({ length: days }).map((_, i) => (
                  <div key={i} className="absolute top-0 h-full border-r border-line/20" style={{ left: i * dayWidth, width: dayWidth }} />
                ))}
                <button
                  onClick={() => onOpen(task.id)}
                  onMouseDown={(e) => setDragging({
                    id: task.id, startX: e.clientX,
                    start: taskStart, due: taskEnd,
                  })}
                  className={cn(
                    'absolute top-2 flex h-5 items-center gap-1 overflow-hidden rounded px-1.5 text-2xs font-medium text-white shadow-sm transition-shadow hover:shadow-panel',
                    critical.has(task.id) && 'ring-1 ring-danger',
                  )}
                  style={{ left, width, background: task.status_color ?? '#6366f1', cursor: 'grab' }}
                  title={`${task.title} · ${fmtDate(task.start_date)} → ${fmtDate(task.due_date)}`}
                >
                  {width > 70 && <span className="truncate">{task.title}</span>}
                </button>
                {(task.dependencies ?? []).map((dep) => (
                  <span key={dep.id} className="absolute top-3.5 text-2xs text-faint" style={{ left: left + width }}>→</span>
                ))}
              </div>
            );
          })}
          <div className="absolute inset-y-9 z-[1] w-px bg-brand/60" style={{ left: Math.round((Date.now() - start.getTime()) / DAY) * dayWidth }}>
            <span className="absolute -top-0.5 -left-1 h-2 w-2 rounded-full bg-brand" />
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Timeline ────────────────────────────────────────────────────────────────
export function TimelineView({ tasks, statuses, onOpen, groupBy }: ViewProps) {
  const rows = useMemo(() => {
    const grouped = groupBy_(tasks, (t) => groupKey(t, groupBy, statuses, []));
    return Object.entries(grouped);
  }, [tasks, groupBy, statuses]);
  const dates = tasks.flatMap((t) => [t.start_date, t.due_date].filter(Boolean).map((d) => new Date(d!).getTime()));
  const min = dates.length ? Math.min(...dates) : Date.now();
  const max = dates.length ? Math.max(...dates) : Date.now() + 21 * DAY;
  const span = Math.max(max - min, 7 * DAY);

  return (
    <div className="space-y-4 overflow-auto p-4 scroll-thin">
      {rows.map(([label, items]) => (
        <div key={label}>
          <div className="mb-1.5 flex items-center gap-2">
            <span className="text-xs font-semibold">{label}</span>
            <span className="text-2xs text-faint">{items.length}</span>
          </div>
          <div className="relative h-9 rounded-lg bg-board" style={{ background: 'rgb(var(--board))' }}>
            {items.map((task, i) => {
              const startTs = new Date(task.start_date ?? task.due_date ?? Date.now()).getTime();
              const endTs = new Date(task.due_date ?? task.start_date ?? Date.now()).getTime();
              const left = ((startTs - min) / span) * 100;
              const width = Math.max(6, ((Math.max(endTs, startTs + DAY) - startTs) / span) * 100);
              return (
                <button
                  key={task.id}
                  onClick={() => onOpen(task.id)}
                  className="absolute flex h-5 items-center truncate rounded px-1.5 text-2xs text-white"
                  style={{ left: `${left}%`, width: `${width}%`, top: 4 + (i % 3) * 9, background: task.status_color ?? '#6366f1', opacity: 0.92 }}
                  title={task.title}
                >
                  {task.title}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <div className="flex justify-between text-2xs text-faint">
        <span>{fmtDate(new Date(min).toISOString())}</span>
        <span>{fmtDate(new Date(max).toISOString())}</span>
      </div>
    </div>
  );
}

// ── Workload ────────────────────────────────────────────────────────────────
export function WorkloadView({ tasks, members, onOpen }: ViewProps) {
  const metric = useApp((s) => s.activeViewByScope) as any;
  const rows = members
    .filter((m) => m.role !== 'guest')
    .map((member) => {
      const mine = tasks.filter((t) => t.assignees.some((a) => a.user_id === member.id) && t.status_bucket !== 'closed');
      const estimateMinutes = mine.reduce((a, t) => a + Number(t.time_estimate ?? 0), 0);
      const points = mine.reduce((a, t) => a + Number(t.sprint_points ?? 0), 0);
      const capacityMinutes = (member.capacity_hours_day ?? 8) * 60 * 5;
      return {
        member, tasks: mine, estimateMinutes, points, capacityMinutes,
        utilization: capacityMinutes ? Math.round((estimateMinutes / capacityMinutes) * 100) : 0,
      };
    });

  return (
    <div className="overflow-auto p-3 scroll-thin">
      <div className="mb-2 flex items-center gap-2 text-2xs text-faint">
        <Users size={12} /> Weekly capacity · utilization over 100% is over-allocated
      </div>
      <div className="space-y-2">
        {rows.map(({ member, tasks: mine, estimateMinutes, points, capacityMinutes, utilization }) => (
          <div key={member.id} className="rounded-xl border border-line bg-surface p-3">
            <div className="flex items-center gap-2">
              <Avatar name={member.name} src={member.avatar_url} size={26} />
              <div className="min-w-0">
                <p className="text-[13px] font-medium">{member.name}</p>
                <p className="text-2xs text-faint">{member.title ?? member.role} · {mine.length} open tasks · {points} pts</p>
              </div>
              <div className="ml-auto text-right">
                <p className={cn('text-sm font-semibold tabular-nums', utilization > 100 ? 'text-danger' : utilization > 85 ? 'text-warning' : 'text-ink')}>
                  {utilization}%
                </p>
                <p className="text-2xs text-faint">{fmtMinutes(estimateMinutes)} / {fmtMinutes(capacityMinutes)}</p>
              </div>
            </div>
            <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-line">
              <div className="h-full rounded-full transition-all" style={{ width: `${Math.min(100, utilization)}%`, background: utilization > 100 ? '#ef4444' : utilization > 85 ? '#f59e0b' : '#22c55e' }} />
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {mine.slice(0, 6).map((task) => (
                <button key={task.id} onClick={() => onOpen(task.id)} className="max-w-[180px] truncate rounded-md border border-line px-1.5 py-0.5 text-2xs text-muted hover:border-faint hover:text-ink">
                  {task.title}
                </button>
              ))}
              {mine.length > 6 && <span className="text-2xs text-faint">+{mine.length - 6} more</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Map ─────────────────────────────────────────────────────────────────────
export function MapView({ tasks, onOpen }: ViewProps) {
  const ref = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const [radius, setRadius] = useState(0);
  const located = tasks.filter((t) => t.location?.lat && t.location?.lng);
  const center = located[0]?.location ?? { lat: 52.52, lng: 13.405 };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const L = (await import('leaflet')).default;
      if (!ref.current || cancelled) return;
      if (mapRef.current) mapRef.current.remove();
      const map = L.map(ref.current).setView([center.lat, center.lng], 4);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© OpenStreetMap',
      }).addTo(map);
      located.forEach((task) => {
        const color = task.status_color ?? '#6366f1';
        L.circleMarker([task.location!.lat, task.location!.lng], {
          radius: 8, color, fillColor: color, fillOpacity: 0.25, weight: 2,
        })
          .addTo(map)
          .bindPopup(`<b>${task.custom_id ?? ''}</b><br/>${task.title}<br/><small>${task.location?.address ?? ''}</small>`)
          .on('click', () => onOpen(task.id));
      });
      mapRef.current = map;
    })();
    return () => { cancelled = true; mapRef.current?.remove(); mapRef.current = null; };
  }, [tasks.length]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <MapPin size={13} className="text-muted" />
        <span className="text-xs">{located.length} tasks with a location</span>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-2xs text-faint">Radius</span>
          <input type="range" min={0} max={2000} step={50} value={radius} onChange={(e) => setRadius(Number(e.target.value))} className="w-28" />
          <span className="w-12 text-2xs tabular-nums text-muted">{radius} km</span>
        </div>
      </div>
      <div ref={ref} className="flex-1" style={{ minHeight: 360 }} />
      <div className="border-t border-line p-2 text-2xs text-faint">Tiles by OpenStreetMap · no API key required</div>
    </div>
  );
}

// ── Mind map ────────────────────────────────────────────────────────────────
export function MindMapView({ tasks, statuses, onOpen }: ViewProps) {
  const total = tasks.length;
  const nodes = tasks.slice(0, 18).map((task, i) => {
    const angle = (i / Math.min(total, 18)) * Math.PI * 2;
    const radius = 180 + (i % 3) * 40;
    return {
      task,
      x: 400 + Math.cos(angle) * radius,
      y: 260 + Math.sin(angle) * radius,
    };
  });
  const status = statusOf(tasks[0] ?? ({} as Task), statuses);

  return (
    <div className="h-full overflow-auto scroll-thin bg-board" style={{ background: 'rgb(var(--board))' }}>
      <svg viewBox="0 0 800 560" className="mx-auto h-full max-h-[640px] w-full">
        <g>
          {nodes.map((node) => (
            <path key={`l-${node.task.id}`} d={`M400 260 Q ${(400 + node.x) / 2} ${(260 + node.y) / 2} ${node.x} ${node.y}`} stroke="rgb(var(--line))" strokeWidth={1.2} fill="none" />
          ))}
        </g>
        <g>
          <rect x={330} y={238} width={140} height={44} rx={10} fill="rgb(var(--surface))" stroke="rgb(var(--line))" />
          <text x={400} y={256} textAnchor="middle" className="fill-ink" style={{ fontSize: 12, fontWeight: 600 }}>Launch plan</text>
          <text x={400} y={271} textAnchor="middle" className="fill-faint" style={{ fontSize: 9 }}>{tasks.length} tasks</text>
        </g>
        {nodes.map(({ task, x, y }) => (
          <g key={task.id} onClick={() => onOpen(task.id)} style={{ cursor: 'pointer' }}>
            <rect x={x - 62} y={y - 16} width={124} height={32} rx={8} fill="rgb(var(--surface))" stroke={task.status_color ?? 'rgb(var(--line))'} strokeWidth={1} />
            <circle cx={x - 52} cy={y} r={3} fill={task.status_color ?? '#94a3b8'} />
            <text x={x - 44} y={y + 4} className="fill-ink" style={{ fontSize: 8.5 }}>
              {task.title.length > 22 ? `${task.title.slice(0, 22)}…` : task.title}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

// ── Activity ────────────────────────────────────────────────────────────────
export function ActivityView({ tasks, onOpen }: ViewProps) {
  const { data: events = [] } = useActivity();
  return (
    <div className="mx-auto max-w-3xl p-4">
      <p className="label mb-3">Workspace activity</p>
      <div className="relative space-y-0 border-l border-line pl-4">
        {events.map((event) => {
          const task = tasks.find((t) => String(t.id) === event.entity_id);
          return (
            <div key={event.id} className="relative pb-4">
              <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full border-2 border-bg bg-brand" />
              <div className="flex items-start gap-2">
                <Avatar name={event.actor_name ?? 'YNK'} size={20} />
                <div className="min-w-0 flex-1">
                  <p className="text-xs">
                    <span className="font-medium">{event.actor_name ?? 'System'}</span>{' '}
                    <span className="text-muted">{String(event.verb).replace(/task\.|doc\.|workspace\./, '').replace(/_/g, ' ')}</span>{' '}
                    {task && (
                      <button onClick={() => onOpen(task.id)} className="text-brand hover:underline">{task.title}</button>
                    )}
                  </p>
                  {event.new_value && typeof event.new_value === 'object' && event.new_value.excerpt && (
                    <p className="mt-0.5 text-2xs text-faint">“{event.new_value.excerpt}”</p>
                  )}
                  <p className="mt-0.5 text-2xs text-faint">{relTime(event.created_at)}</p>
                </div>
              </div>
            </div>
          );
        })}
        {!events.length && <p className="py-8 text-xs text-muted">No activity yet.</p>}
      </div>
    </div>
  );
}

// ── Box (compact status grid) ───────────────────────────────────────────────
export function BoxView({ tasks, statuses, onOpen }: ViewProps) {
  const grouped = groupBy_(tasks, (t) => statusOf(t, statuses).name);
  return (
    <div className="grid grid-cols-1 gap-2 overflow-auto p-3 scroll-thin sm:grid-cols-2 xl:grid-cols-3">
      {(Object.entries(grouped) as Array<[string, Task[]]>).map(([name, items]) => {
        const color = items[0]?.status_color ?? '#94a3b8';
        return (
          <div key={name} className="rounded-xl border border-line bg-surface">
            <div className="flex items-center gap-1.5 border-b border-line px-2.5 py-1.5">
              <span className="h-2 w-2 rounded-full" style={{ background: color }} />
              <span className="text-xs font-semibold" style={{ color }}>{name}</span>
              <span className="text-2xs text-faint">{items.length}</span>
            </div>
            <div className="space-y-0.5 p-1">
              {items.map((task) => (
                <button key={task.id} onClick={() => onOpen(task.id)} className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-elevated">
                  <span className="font-mono text-2xs text-faint">{task.custom_id}</span>
                  <span className="flex-1 truncate">{task.title}</span>
                  <AvatarStack users={task.assignees} size={16} max={2} />
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ViewRenderer({ view, ...props }: ViewProps & { view: ViewType }) {
  switch (view) {
    case 'board': return <BoardView {...props} />;
    case 'table': return <TableView {...props} />;
    case 'calendar': return <CalendarView {...props} />;
    case 'gantt': return <GanttView {...props} />;
    case 'timeline': return <TimelineView {...props} />;
    case 'workload': return <WorkloadView {...props} />;
    case 'map': return <MapView {...props} />;
    case 'mindmap': return <MindMapView {...props} />;
    case 'activity': return <ActivityView {...props} />;
    case 'box': return <BoxView {...props} />;
    default: return <ListView {...props} />;
  }
}
