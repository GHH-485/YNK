import { useMemo, useState } from 'react';
import {
  ArrowUpRight, CalendarClock, CheckCircle2, Flag, Plus, Target, TrendingUp, User as UserIcon,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useMembers, useTasks } from '../lib/queries';
import { Avatar, Badge, Button, EmptyState, Modal, Progress, Spinner, Tabs } from '../components/ui';
import { cn, fmtDate, relTime } from '../lib/utils';
import { useApp } from '../store/app';

export function GoalsPage() {
  const { data: goals = [], isLoading, refetch } = useQuery({ queryKey: ['goals'], queryFn: () => api.goals() });
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const [newGoal, setNewGoal] = useState(false);
  const [savingGoal, setSavingGoal] = useState(false);
  const [goalError, setGoalError] = useState('');
  const { data: members = [] } = useMembers();
  const { data: tasks = [] } = useTasks({ everything: true, showClosed: true, limit: 2000 });
  const openTask = useApp((s) => s.openTask);
  const [tab, setTab] = useState('all');
  const [expanded, setExpanded] = useState<string | null>(goals[0]?.id ?? null);

  const targetProgress = (target: { start_value: number; target_value: number; current_value: number }) => {
    const span = target.target_value - target.start_value;
    if (!span) return 0;
    return Math.max(0, Math.min(100, Math.round(((target.current_value - target.start_value) / span) * 100)));
  };

  const withProgress = useMemo(() => goals.map((goal) => {
    const progress = goal.targets.length
      ? Math.round(goal.targets.reduce((a, t) => a + targetProgress(t), 0) / goal.targets.length)
      : goal.progress ?? 0;
    const daysLeft = goal.due_date ? Math.ceil((new Date(goal.due_date).getTime() - Date.now()) / 864e5) : null;
    const atRisk = progress < 50 && daysLeft !== null && daysLeft < 21;
    return { ...goal, computed: progress, daysLeft, atRisk };
  }), [goals]);

  const filtered = withProgress.filter((goal) => {
    if (tab === 'at-risk') return goal.atRisk;
    if (tab === 'on-track') return !goal.atRisk;
    return true;
  });
  const average = withProgress.length ? Math.round(withProgress.reduce((a, g) => a + g.computed, 0) / withProgress.length) : 0;
  const atRisk = withProgress.filter((g) => g.atRisk).length;

  if (isLoading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;

  return (
    <div className="h-full overflow-y-auto scroll-thin">
      <div className="mx-auto max-w-5xl px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Goals & OKRs</h1>
            <p className="text-2xs text-faint">Company, team and individual outcomes for this quarter</p>
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            <Badge color="#6366f1">{average}% average progress</Badge>
            {atRisk > 0 && <Badge color="#f59e0b">{atRisk} at risk</Badge>}
            <Button variant="primary" size="sm" onClick={() => { setGoalError(''); setNewGoal(true); }}><Plus size={12} /> New goal</Button>
          </div>
        </div>

        {!newGoal && goalError && <p role="alert" className="mt-2 text-xs text-danger">{goalError}</p>}
        <Modal open={newGoal} onClose={() => { if (!savingGoal) setNewGoal(false); }} width="max-w-sm">
          <form className="space-y-3 p-4" onSubmit={async (event) => {
            event.preventDefault();
            if (savingGoal) return;
            const data = new FormData(event.currentTarget);
            const name = String(data.get('name') ?? '').trim();
            if (!name) { setGoalError('Enter a goal name.'); return; }
            setSavingGoal(true);
            setGoalError('');
            try {
              const created = await api.createGoal({
                name, description: String(data.get('description') ?? '').trim() || undefined,
                dueDate: String(data.get('dueDate') ?? '') || undefined,
              });
              await refetch();
              setTab('all');
              setExpanded(created.id);
              setNewGoal(false);
            } catch (error) {
              setGoalError(error instanceof Error ? error.message : 'Could not create goal.');
            } finally {
              setSavingGoal(false);
            }
          }}>
            <label className="block text-sm font-semibold">Goal name<input className="input mt-1" name="name" autoFocus required /></label>
            <label className="block text-xs">Description<textarea className="textarea mt-1" name="description" rows={3} /></label>
            <label className="block text-xs">Due date<input className="input mt-1" type="date" name="dueDate" /></label>
            {goalError && <p role="alert" className="text-xs text-danger">{goalError}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" disabled={savingGoal} onClick={() => setNewGoal(false)}>Cancel</Button>
              <Button type="submit" variant="primary" loading={savingGoal}>Create goal</Button>
            </div>
          </form>
        </Modal>

        <div className="mt-4 grid gap-2.5 sm:grid-cols-3">
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-2xs uppercase tracking-wider text-faint">Quarter progress</p>
            <p className="mt-1 text-2xl font-semibold">{average}%</p>
            <Progress value={average} className="mt-2" />
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-2xs uppercase tracking-wider text-faint">Active goals</p>
            <p className="mt-1 text-2xl font-semibold">{withProgress.length}</p>
            <p className="mt-1 text-2xs text-faint">{withProgress.reduce((a, g) => a + g.targets.length, 0)} key results</p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-2xs uppercase tracking-wider text-faint">Needs attention</p>
            <p className="mt-1 text-2xl font-semibold text-warning">{atRisk}</p>
            <p className="mt-1 text-2xs text-faint">Behind pace for the quarter</p>
          </div>
        </div>

        <Tabs
          className="mt-4"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'all', label: 'All goals', count: withProgress.length },
            { id: 'on-track', label: 'On track', count: withProgress.length - atRisk },
            { id: 'at-risk', label: 'At risk', count: atRisk },
          ]}
        />

        <div className="mt-2 space-y-2">
          {filtered.map((goal) => (
            <div key={goal.id} className={cn('rounded-xl border bg-surface', goal.atRisk ? 'border-warning/40' : 'border-line')}>
              <button
                onClick={() => setExpanded(expanded === goal.id ? null : goal.id)}
                className="flex w-full items-start gap-3 p-3.5 text-left"
              >
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ background: `${goal.color}1f`, color: goal.color }}>
                  <Target size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="text-sm font-semibold">{goal.name}</p>
                    {goal.atRisk && <Badge color="#f59e0b">At risk</Badge>}
                    {goal.computed >= 70 && <Badge color="#22c55e">On track</Badge>}
                  </div>
                  <p className="mt-0.5 line-clamp-1 text-2xs text-faint">{goal.description}</p>
                  <div className="mt-2 flex items-center gap-2">
                    <Progress value={goal.computed} color={goal.color} className="max-w-sm" />
                    <span className="text-2xs tabular-nums text-muted">{goal.computed}%</span>
                    <span className="ml-auto flex items-center gap-1 text-2xs text-faint">
                      <CalendarClock size={10} />
                      {goal.due_date ? `${fmtDate(goal.due_date)}${goal.daysLeft !== null ? ` · ${goal.daysLeft}d left` : ''}` : 'No date'}
                    </span>
                  </div>
                </div>
              </button>

              {expanded === goal.id && (
                <div className="border-t border-line p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <p className="text-2xs font-semibold uppercase tracking-wider text-faint">Key results</p>
                    <span className="flex items-center gap-1 text-2xs text-faint"><UserIcon size={10} /> {goal.owner_name ?? 'Unassigned'}</span>
                  </div>
                  <div className="space-y-2">
                    {goal.targets.map((target) => {
                      const pct = targetProgress(target);
                      return (
                        <div key={target.id} className="rounded-lg border border-line/70 bg-bg/40 p-2">
                          <div className="flex items-center gap-2">
                            {pct >= 100 ? <CheckCircle2 size={13} className="text-success" /> : <Flag size={13} className="text-faint" />}
                            <span className="flex-1 text-xs">{target.name}</span>
                            <span className="text-2xs tabular-nums text-muted">
                              {target.current_value}{target.unit ? ` ${target.unit}` : ''} / {target.target_value}{target.unit ? ` ${target.unit}` : ''}
                            </span>
                            <span className="w-8 text-right text-2xs font-medium tabular-nums" style={{ color: goal.color }}>{pct}%</span>
                            <button
                              disabled={savingTarget === target.id}
                              onClick={async () => {
                                const input = window.prompt(`Update “${target.name}” (current value)`, String(target.current_value));
                                if (input === null) return;
                                const value = Number(input);
                                if (Number.isNaN(value)) return;
                                setSavingTarget(target.id);
                                try {
                                  await api.goalsCheckin(goal.id, target.id, value);
                                  await refetch();
                                } finally {
                                  setSavingTarget(null);
                                }
                              }}
                              className="rounded border border-line px-1.5 py-0.5 text-2xs text-muted hover:border-brand hover:text-brand"
                            >
                              {savingTarget === target.id ? 'Saving…' : 'Check in'}
                            </button>
                          </div>
                          <Progress value={pct} color={goal.color} height={4} className="mt-1.5" />
                        </div>
                      );
                    })}
                  </div>
                  <Button variant="danger" size="sm" className="mt-2" onClick={async () => {
                    if (!window.confirm(`Delete “${goal.name}”?`)) return;
                    try {
                      await api.removeGoal(goal.id);
                      await refetch();
                      setExpanded(null);
                      setGoalError('');
                    } catch (error) {
                      setGoalError(error instanceof Error ? error.message : 'Could not delete goal.');
                    }
                  }}>Delete goal</Button>

                  <div className="mt-3">
                    <p className="mb-1 text-2xs font-semibold uppercase tracking-wider text-faint">Supporting work</p>
                    <div className="space-y-0.5">
                      {tasks
                        .filter((t) => t.due_date && goal.due_date && new Date(t.due_date) <= new Date(goal.due_date) && (t.status_bucket === 'active' || t.status_bucket === 'not_started'))
                        .slice(0, 3)
                        .map((task) => (
                          <button
                            key={task.id}
                            onClick={() => openTask(task.id)}
                            className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-2xs text-muted hover:bg-elevated"
                          >
                            <span className="h-1.5 w-1.5 rounded-full" style={{ background: task.status_color ?? '#94a3b8' }} />
                            <span className="flex-1 truncate">{task.title}</span>
                            <span className="text-faint">{task.list_name}</span>
                            <ArrowUpRight size={10} />
                          </button>
                        ))}
                    </div>
                  </div>

                  <div className="mt-3 flex items-center gap-1.5 border-t border-line pt-2">
                    <AvatarStackSmall members={members} />
                    <span className="text-2xs text-faint">Updated {relTime(goal.due_date ?? undefined) || 'this week'}</span>
                    <Button size="sm" variant="outline" className="ml-auto" onClick={async () => {
                      const first = goal.targets[0];
                      if (!first) return;
                      const input = window.prompt(`Update “${first.name}”`, String(first.current_value));
                      if (input === null || input === '') return;
                      await api.goalsCheckin(goal.id, first.id, Number(input));
                      await refetch();
                    }}><TrendingUp size={11} /> Check in</Button>
                  </div>
                </div>
              )}
            </div>
          ))}
          {!filtered.length && (
            <EmptyState icon={Target} title="No goals here" description="Set quarterly objectives and key results, then link the work that moves them."
              action={<Button variant="primary" className="min-h-11" onClick={() => { setGoalError(''); setNewGoal(true); }}>New goal</Button>} />
          )}
        </div>
      </div>
    </div>
  );
}

function AvatarStackSmall({ members }: { members: Array<{ id: string; name: string }> }) {
  return (
    <span className="flex -space-x-1.5">
      {members.slice(0, 4).map((m) => <Avatar key={m.id} name={m.name} size={16} ring />)}
    </span>
  );
}
