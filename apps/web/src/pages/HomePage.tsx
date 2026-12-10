import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  DndContext, DragEndEvent, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowRight, CalendarClock, FileText, GripVertical, MessageSquare, Plus, Sparkles,
  Sun, Timer, TrendingUp, Zap,
} from 'lucide-react';
import { useMe, useTask, useTasks, useTree, useWorkspace } from '../lib/queries';
import { useApp } from '../store/app';
import { api, getAssignedComments } from '../lib/api';
import { useQuery } from '@tanstack/react-query';
import { isStaff, managesTasks } from '../lib/access';
import { Avatar, Badge, Button, EmptyState, Stat, StatusDot, Tabs } from '../components/ui';
import { cn, fmtDate, fmtDuration, fmtMinutes, isOverdue, PRIORITY_META, relTime } from '../lib/utils';
import type { Task } from '../lib/types';
import { TaskCompletion, taskIsComplete } from '../components/TaskCompletion';

function SortableLineUpItem({ task }: { task: Task }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  const openTask = useApp((s) => s.openTask);
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn('flex items-center gap-2 rounded-lg border border-line bg-surface px-2 py-1.5', isDragging && 'z-50 shadow-pop')}
    >
      <button className="cursor-grab text-faint hover:text-ink" {...attributes} {...listeners} aria-label="Reorder">
        <GripVertical size={13} />
      </button>
      <StatusDot color={task.status_color} />
      <TaskCompletion task={task} />
      <button onClick={() => openTask(task.id)} className={cn('min-w-0 flex-1 truncate text-left text-xs hover:underline', taskIsComplete(task) && 'line-through')}>
        {task.title}
      </button>
      <span className={cn('text-2xs', isOverdue(task) ? 'text-danger' : 'text-faint')}>{task.due_date ? fmtDate(task.due_date) : ''}</span>
    </div>
  );
}

export function HomePage() {
  const navigate = useNavigate();
  const { data: tree } = useTree();
  const { data: workspace } = useWorkspace();
  const firstList = tree?.spaces.flatMap((space) => space.lists)[0];
  const firstSpace = tree?.spaces[0];
  const { data: me } = useMe();
  const profileName = me?.name?.trim();
  const greetingName = profileName && profileName.toLowerCase() !== 'workspace owner'
    ? profileName : me?.email?.split('@')[0] || 'there';
  const { data: tasks = [] } = useTasks({ everything: true, includeSubtasks: false, showClosed: true });
  const openTask = useApp((s) => s.openTask);
  const [tab, setTab] = useState('today');
  const [lineup, setLineup] = useState<number[] | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const mine = useMemo(
    () => tasks.filter((t) => !taskIsComplete(t) && t.assignees.some((a) => a.user_id === me?.id)),
    [tasks, me?.id],
  );
  const today = mine.filter((t) => t.due_date && new Date(t.due_date).toDateString() === new Date().toDateString());
  const upcoming = mine.filter((t) => t.due_date && new Date(t.due_date) > new Date() && new Date(t.due_date) < new Date(Date.now() + 7 * 864e5));
  const overdue = mine.filter(isOverdue);
  const completed = tasks.filter(t => taskIsComplete(t) && t.assignees.some(a => a.user_id === me?.id));
  const shown = tab === 'completed' ? completed : tab === 'today' ? today : tab === 'upcoming' ? upcoming : mine;
  const { data: assignedComments = [], isError: commentsFailed } = useQuery({
    queryKey: ['assigned-comments', workspace?.id], queryFn: getAssignedComments, enabled: !!workspace,
  });
  const staff = isStaff(workspace?.role);
  const manager = managesTasks(workspace?.role);

  const lineupIds = lineup ?? mine.slice(0, 6).map((t) => t.id);
  const lineupTasks = lineupIds.map((id) => mine.find((t) => t.id === id)).filter(Boolean) as Task[];

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = lineupIds.findIndex((id) => String(id) === String(active.id));
    const newIndex = lineupIds.findIndex((id) => String(id) === String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    setLineup(arrayMove(lineupIds, oldIndex, newIndex));
  };

  const estimateToday = today.reduce((a, t) => a + Number(t.time_estimate ?? 0), 0);
  const doneToday = tasks.filter((t) => t.completed_at && new Date(t.completed_at).toDateString() === new Date().toDateString()).length;

  return (
    <div className="h-full overflow-y-auto scroll-thin">
      <div className="mx-auto max-w-6xl px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="flex items-center gap-1.5 text-2xs uppercase tracking-wider text-faint">
              <Sun size={12} /> {new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
            </p>
            <h1 className="mt-0.5 text-2xl font-semibold tracking-tight">
              Welcome, {greetingName}
            </h1>
            <p className="mt-0.5 text-xs text-muted">
              {overdue.length ? `${overdue.length} overdue · ` : ''}{today.length} due today · {fmtMinutes(estimateToday) || '0m'} of focus planned
            </p>
          </div>
          <div className="flex items-center gap-2">
            {manager && workspace?.features?.dashboard !== false && <Button variant="outline" onClick={() => navigate('/dashboard')}><TrendingUp size={13} /> Team dashboard</Button>}
            {manager && workspace?.features?.tasks !== false && <Button variant="primary" disabled={!tree} onClick={() => navigate(firstList
              ? `/list/${firstList.id}?new=1`
              : firstSpace ? `/space/${firstSpace.id}?new=list` : '/settings?tab=spaces')}>
              <Plus size={13} /> New task
            </Button>}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <Stat label="Assigned to me" value={mine.length} hint={`${today.length} due today`} />
          <Stat label="Completed today" value={doneToday} accent="#22c55e" />
          <Stat label="Overdue" value={overdue.length} accent={overdue.length ? '#ef4444' : undefined} hint="Needs attention" />
          <div className="rounded-xl border border-line bg-surface p-4">
            <p className="text-2xs font-medium uppercase tracking-wider text-faint">Tracked time</p>
            <p className="mt-1 text-2xl font-semibold tracking-tight">{fmtDuration(tasks.reduce((a, t) => a + Number(t.time_tracked ?? 0), 0))}</p>
          </div>
        </div>

        <div className="mt-5 grid gap-4 lg:grid-cols-[1.55fr_1fr]">
          <div className="card overflow-hidden">
            <div className="flex items-center justify-between border-b border-line px-3 py-2">
              <h2 className="text-sm font-semibold">My Work</h2>
              <button onClick={() => navigate('/everything')} className="flex items-center gap-1 text-2xs text-muted hover:text-ink">
                Everything <ArrowRight size={10} />
              </button>
            </div>
            <Tabs
              className="border-b border-line px-2 pt-1"
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'today', label: 'Today', count: today.length },
                { id: 'upcoming', label: 'Next 7 days', count: upcoming.length },
                { id: 'all', label: 'All mine', count: mine.length },
                { id: 'completed', label: 'Completed', count: completed.length },
              ]}
            />
            <div>
              {shown.slice(0, 8).map((task) => (
                <div className="flex min-w-0 items-center border-b border-line/50 px-2 last:border-0" key={task.id}>
                  <TaskCompletion task={task} />
                  <button
                  key={task.id}
                  onClick={() => openTask(task.id)}
                  className="group flex min-w-0 flex-1 items-center gap-2 px-2 py-2.5 text-left hover:bg-elevated/60"
                >
                  <StatusDot color={task.status_color} />
                  <div className="min-w-0 flex-1">
                    <p className={cn('truncate text-[13px] font-medium', taskIsComplete(task) && 'line-through')}>{task.title}</p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-2xs text-faint">
                      <span>{task.list_name}</span>
                      {task.sprint_points ? <span>· {task.sprint_points} pts</span> : null}
                      {task.checklist?.total ? <span>· ☑ {task.checklist.resolved}/{task.checklist.total}</span> : null}
                    </p>
                  </div>
                  <Badge color={PRIORITY_META[task.priority]?.color}>{PRIORITY_META[task.priority]?.label}</Badge>
                  <span className={cn('w-[52px] text-right text-2xs', isOverdue(task) ? 'font-medium text-danger' : 'text-faint')}>
                    {task.due_date ? fmtDate(task.due_date) : '—'}
                  </span>
                  </button>
                </div>
              ))}
              {!shown.length && (
                <EmptyState icon={Zap} title="Nothing due here" description="You are clear. Pick something from the LineUp or add a task." className="py-10" />
              )}
            </div>
          </div>

          <div className="space-y-4">
            <div className="card overflow-hidden">
              <div className="flex items-center justify-between border-b border-line px-3 py-2">
                <h2 className="text-sm font-semibold">LineUp</h2>
                <span className="text-2xs text-faint">drag to prioritize</span>
              </div>
              <div className="space-y-1 p-2">
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                  <SortableContext items={lineupIds} strategy={verticalListSortingStrategy}>
                    {lineupTasks.map((task) => <SortableLineUpItem key={task.id} task={task} />)}
                  </SortableContext>
                </DndContext>
                {!lineupTasks.length && <p className="p-3 text-center text-2xs text-faint">Assigned tasks appear here.</p>}
              </div>
            </div>

            <div className="card overflow-hidden">
              <div className="flex items-center justify-between border-b border-line px-3 py-2">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold"><MessageSquare size={13} /> Assigned comments</h2>
                <Badge color="#f59e0b">{assignedComments.length}</Badge>
              </div>
              <div className="p-2">
                {commentsFailed ? <p className="p-2 text-xs text-danger">Could not load assigned comments.</p> :
                  assignedComments.length === 0 && <p className="p-2 text-xs text-muted">No assigned comments.</p>}
                {assignedComments.map((comment) => (
                  <button
                    key={comment.id}
                    onClick={() => openTask(Number(comment.entity_id))}
                    className="w-full rounded-lg border border-line p-2 text-left hover:bg-elevated"
                  >
                    <p className="text-xs leading-relaxed text-muted">{comment.body_text}</p>
                    <p className="mt-1.5 flex items-center gap-1.5 text-2xs text-faint">
                      <Avatar name={comment.author ?? 'Unknown author'} size={14} /> {comment.author ?? 'Unknown author'} · {relTime(comment.created_at)}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            {staff && workspace?.features?.docs !== false && <div className="card overflow-hidden">
              <div className="flex items-center justify-between border-b border-line px-3 py-2">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold"><FileText size={13} /> Recent docs</h2>
                <button onClick={() => navigate('/docs')} className="text-2xs text-muted hover:text-ink">All</button>
              </div>
              <div className="p-1">
                {!tree?.docs.length && <p className="p-2 text-xs text-muted">No recent docs.</p>}
                {(tree?.docs ?? []).slice(0, 4).map((doc) => (
                  <button
                    key={doc.id}
                    onClick={() => navigate(`/docs/${doc.id}`)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-elevated"
                  >
                    <FileText size={12} className="text-faint" />
                    <span className="flex-1 truncate">{doc.title}</span>
                    {doc.verified && <span className="text-2xs text-success">verified</span>}
                  </button>
                ))}
              </div>
            </div>}

            {staff && workspace?.features?.ai !== false && <button
              onClick={() => navigate('/ai')}
              className="flex w-full items-center gap-2 rounded-xl border border-brand/30 bg-gradient-to-br from-brand/10 to-transparent p-3 text-left transition-colors hover:border-brand/50"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand/15 text-brand"><Sparkles size={15} /></span>
              <span className="flex-1">
                <span className="block text-xs font-semibold">Ask YNK Brain</span>
                <span className="block text-2xs text-faint">Offline answers from your workspace</span>
              </span>
              <ArrowRight size={13} className="text-brand" />
            </button>}
          </div>
        </div>

        <div className="mt-4 grid gap-2.5 sm:grid-cols-3">
          <div className="card p-3">
            <p className="text-2xs uppercase tracking-wider text-faint">Assigned effort</p>
            <p className="mt-1 text-sm font-semibold">{fmtMinutes(mine.reduce((a, t) => a + Number(t.time_estimate ?? 0), 0)) || '0m'} planned</p>
          </div>
          <div className="card p-3">
            <p className="text-2xs uppercase tracking-wider text-faint">Recent activity</p>
            <p className="mt-1 text-sm font-semibold">{tasks.filter((t) => t.updated_at && Date.now() - new Date(t.updated_at).getTime() < 864e5).length} tasks updated</p>
            <p className="mt-1.5 text-2xs text-faint">Across {tree?.spaces.length ?? 0} spaces</p>
          </div>
          <div className="card p-3">
            <p className="text-2xs uppercase tracking-wider text-faint">Tracked time</p>
            <p className="mt-1 text-sm font-semibold">{fmtDuration(tasks.reduce((a, t) => a + Number(t.time_tracked ?? 0), 0))}</p>
            <p className="mt-1.5 flex items-center gap-1 text-2xs text-faint"><Timer size={10} /> {doneToday} tasks closed</p>
          </div>
        </div>
      </div>
    </div>
  );
}
