import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3, GripVertical, LayoutGrid, MoreHorizontal, Plus, RefreshCw, Sparkles, TrendingUp,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api, currentWorkspaceId } from '../lib/api';
import { useTasks, useWorkspace } from '../lib/queries';
import { BarChart, DonutChart, LineChart } from '../components/Charts';
import { Button, Menu, MenuItem, Progress, Spinner, StatusDot } from '../components/ui';
import { cn, fmtDuration, PRIORITY_META } from '../lib/utils';
import { useApp } from '../store/app';

const DEFAULT_WIDGETS = [
  { id: 'kpi-open', type: 'kpi', title: 'Open tasks', span: 1, metric: 'open' },
  { id: 'kpi-completion', type: 'kpi', title: 'Completion rate', span: 1, metric: 'completion' },
  { id: 'kpi-overdue', type: 'kpi', title: 'Overdue', span: 1, metric: 'overdue' },
  { id: 'kpi-time', type: 'kpi', title: 'Tracked time', span: 1, metric: 'time' },
  { id: 'status-bar', type: 'bar', title: 'Tasks by status', span: 2, groupBy: 'status' },
  { id: 'priority-donut', type: 'donut', title: 'Work by priority', span: 2, groupBy: 'priority' },
  { id: 'activity-area', type: 'area', title: 'Activity, last 14 days', span: 2 },
  { id: 'velocity', type: 'line', title: 'Sprint velocity', span: 2 },
  { id: 'ai', type: 'ai', title: 'AI executive summary', span: 2 },
  { id: 'portfolio', type: 'table', title: 'List health', span: 2 },
] as const;

export function DashboardPage() {
  const navigate = useNavigate();
  const openTask = useApp((s) => s.openTask);
  const { data, isLoading, refetch: refreshDashboard, isFetching } = useQuery({ queryKey: ['dashboard'], queryFn: () => api.dashboard() });
  const { data: tasks = [], refetch: refreshTasks } = useTasks({ everything: true, showClosed: true, limit: 2000 });
  const { data: sprints = [], refetch: refreshSprints } = useQuery({ queryKey: ['sprints'], queryFn: () => api.sprints() });
  const widgets = DEFAULT_WIDGETS;
  const { data: workspace } = useWorkspace();
  const layoutKey = `ynk.dashboard.hidden.${currentWorkspaceId()}`;
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [hidden, setHidden] = useState<string[]>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(layoutKey) ?? '[]');
      return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : [];
    } catch { return []; }
  });
  useEffect(() => {
    localStorage.setItem(layoutKey, JSON.stringify(hidden));
  }, [layoutKey, hidden]);

  const visible = widgets.filter((w) => !hidden.includes(w.id) && (w.id !== 'ai' || workspace?.features?.ai !== false));
  const reviewQueue = tasks.filter((task) => task.status_name?.trim().toLowerCase() === 'in review' && !task.review_state);

  const statusData = useMemo(() => {
    const grouped: Record<string, { value: number; color: string }> = {};
    for (const task of tasks) {
      const name = task.status_name ?? 'None';
      grouped[name] = grouped[name] ?? { value: 0, color: task.status_color ?? '#94a3b8' };
      grouped[name].value += 1;
    }
    return Object.entries(grouped).map(([label, v]) => ({ label, value: v.value, color: v.color }));
  }, [tasks]);

  const priorityData = useMemo(
    () => ['urgent', 'high', 'normal', 'low', 'none']
      .map((p) => ({ label: PRIORITY_META[p].label, value: tasks.filter((t) => t.priority === p).length, color: PRIORITY_META[p].color }))
      .filter((d) => d.value > 0),
    [tasks],
  );

  const portfolio = useMemo(() => {
    const grouped: Record<string, { total: number; done: number; space: string; color: string }> = {};
    for (const task of tasks) {
      const key = task.list_name ?? 'List';
      grouped[key] = grouped[key] ?? { total: 0, done: 0, space: task.space_name ?? '', color: task.status_color ?? '#6366f1' };
      grouped[key].total += 1;
      if (task.status_bucket === 'done' || task.status_bucket === 'closed') grouped[key].done += 1;
    }
    return Object.entries(grouped).map(([name, v]) => ({ name, ...v, pct: Math.round((v.done / v.total) * 100) }));
  }, [tasks]);

  const totals = data?.totals ?? {
    total: tasks.length, done: 0, overdue: 0, completionRate: 0, trackedSeconds: 0,
  };

  const runAi = async () => {
    setAiLoading(true);
    try {
      const status = await api.ai.status();
      if (status?.config?.provider === 'ollama' && !status.ollama?.ok) {
        setAiSummary('The local AI service is unavailable.');
        return;
      }
      const res = await api.ai.chat('Summarise workspace health, risks and blockers');
      setAiSummary(res.answer);
    } catch {
      setAiSummary('Could not reach the local model. Start Ollama and try again.');
    } finally {
      setAiLoading(false);
    }
  };

  const kpiValue = (metric: string) => {
    switch (metric) {
      case 'completion': return `${totals.completionRate}%`;
      case 'overdue': return totals.overdue ?? tasks.filter((t) => t.due_date && !t.completed_at && new Date(t.due_date) < new Date()).length;
      case 'time': return fmtDuration(totals.trackedSeconds ?? 0);
      default: return tasks.filter((t) => t.status_bucket !== 'done' && t.status_bucket !== 'closed').length;
    }
  };

  if (isLoading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;

  return (
    <div className="h-full overflow-y-auto scroll-thin">
      <div className="mx-auto max-w-6xl px-4 py-4 sm:px-6">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Dashboards</h1>
            <p className="text-2xs text-faint">Live workspace reporting · widgets read from tasks, sprints and time entries · layout is stored on this device only</p>
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            <Button variant="outline" size="sm" loading={isFetching} onClick={() => void Promise.all([refreshDashboard(), refreshTasks(), refreshSprints()])}><RefreshCw size={12} /> Refresh</Button>
            <Menu
              align="right"
              width={230}
              trigger={<Button size="sm" variant="outline"><LayoutGrid size={12} /> Widgets</Button>}
            >
              {widgets.map((w) => (
                <MenuItem key={w.id} active={!hidden.includes(w.id)} onClick={() => setHidden((h) => h.includes(w.id) ? h.filter((x) => x !== w.id) : [...h, w.id])}>
                  {w.title}
                </MenuItem>
              ))}
            </Menu>
            <span className="text-2xs text-faint" title="Widget layout is stored on this device only; the numbers come from the live API.">
              Layout is local-only · no dashboard persistence API
            </span>
          </div>
        </div>

        <section className="card mb-4 p-4">
          <h2 className="font-semibold">Review queue</h2>
          {reviewQueue.length ? <ul className="mt-2 space-y-1">{reviewQueue.map((task) =>
            <li key={task.id}><button type="button" className="min-h-11 text-left text-sm text-brand" onClick={() => openTask(task.id)}>{task.title}</button></li>
          )}</ul> : <p className="mt-1 text-sm text-muted">No tasks waiting for review.</p>}
        </section>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {visible.map((widget) => {
            const span = widget.span === 2 ? 'sm:col-span-2' : '';
            if (widget.type === 'kpi') {
              return (
                <div key={widget.id} className="group relative rounded-xl border border-line bg-surface p-3.5">
                  <p className="text-2xs font-medium uppercase tracking-wider text-faint">{widget.title}</p>
                  <p className="mt-1 text-2xl font-semibold tracking-tight">{kpiValue((widget as any).metric)}</p>
                  {widget.metric === 'completion' && <Progress value={totals.completionRate} color="#22c55e" className="mt-2" />}
                  {widget.metric === 'overdue' && (
                    <p className="mt-1.5 text-2xs text-faint">{tasks.filter((t) => t.due_date && !t.completed_at && new Date(t.due_date) < new Date()).slice(0, 2).map((t) => t.title.slice(0, 22)).join(' · ')}</p>
                  )}
                  <span className="absolute right-2 top-2 opacity-0 transition-opacity group-hover:opacity-100">
                    <Menu trigger={<button className="icon-btn h-5 w-5"><MoreHorizontal size={12} /></button>}>
                      <MenuItem onClick={() => setHidden((h) => [...h, widget.id])}>Remove widget</MenuItem>
                    </Menu>
                  </span>
                </div>
              );
            }
            return (
              <div key={widget.id} className={cn('group relative rounded-xl border border-line bg-surface p-3.5', span)}>
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-xs font-semibold">{widget.title}</p>
                  <span className="opacity-0 transition-opacity group-hover:opacity-100">
                    <Menu align="right" trigger={<button className="icon-btn h-5 w-5"><MoreHorizontal size={12} /></button>}>
                      <MenuItem onClick={() => setHidden((h) => [...h, widget.id])}>Remove</MenuItem>
                    </Menu>
                  </span>
                </div>
                {widget.id === 'status-bar' && <BarChart data={statusData} />}
                {widget.id === 'priority-donut' && <DonutChart data={priorityData} />}
                {widget.id === 'activity-area' && (
                  <LineChart area data={(data?.activity ?? []).map((a: any) => ({ label: new Date(a.day).getDate().toString(), value: Number(a.count) }))} />
                )}
                {widget.id === 'velocity' && (
                  <LineChart data={(data?.velocity ?? []).map((v: any) => ({ label: v.label ?? v.name ?? '', value: Number(v.completed) }))} />
                )}
                {widget.id === 'ai' && (
                  <div>
                    {aiSummary ? (
                      <p className="max-h-[180px] overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-muted scroll-thin">{aiSummary}</p>
                    ) : (
                      <div className="flex flex-col items-start gap-2 py-2">
                        <p className="text-xs text-muted">Local LLM reads open tasks, blockers and sprint data, then writes a health brief with no data leaving this machine.</p>
                        <Button size="sm" variant="primary" loading={aiLoading} onClick={runAi}><Sparkles size={12} /> Generate summary</Button>
                      </div>
                    )}
                  </div>
                )}
                {widget.id === 'portfolio' && (
                  <div className="space-y-1">
                    {portfolio.slice(0, 7).map((row) => (
                      <button key={row.name} onClick={() => navigate('/everything')} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-elevated">
                        <span className="h-1.5 w-1.5 rounded-full" style={{ background: row.color }} />
                        <span className="min-w-0 flex-1 truncate text-2xs">{row.name}</span>
                        <span className="text-2xs text-faint">{row.space}</span>
                        <Progress value={row.pct} height={3} className="w-12" color="#22c55e" />
                        <span className="w-7 text-right text-2xs tabular-nums text-muted">{row.pct}%</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-4 grid gap-2.5 lg:grid-cols-2">
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="mb-2 text-xs font-semibold">Velocity across sprints</p>
            <div className="flex items-end gap-3">
              {sprints.slice(0, 5).map((sprint) => (
                <div key={sprint.id} className="flex flex-1 flex-col items-center gap-1">
                  <div className="flex h-24 items-end gap-0.5">
                    <div className="w-3 rounded-t bg-line" style={{ height: `${Math.min(96, (sprint.points_committed / 40) * 96)}px` }} title={`Committed ${sprint.points_committed}`} />
                    <div className="w-3 rounded-t bg-brand" style={{ height: `${Math.min(96, (sprint.points_completed / 40) * 96)}px` }} title={`Completed ${sprint.points_completed}`} />
                  </div>
                  <span className="text-2xs text-faint">{sprint.name.split(' · ')[0]}</span>
                </div>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-3 text-2xs text-faint">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded bg-line" /> committed</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded bg-brand" /> completed</span>
            </div>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="mb-2 text-xs font-semibold">Tasks by assignee</p>
            {Array.from(new Set(tasks.flatMap((t) => t.assignees.map((a) => a.name ?? '')))).filter(Boolean).slice(0, 6).map((name) => {
              const count = tasks.filter((t) => t.assignees.some((a) => a.name === name)).length;
              const max = Math.max(...tasks.map((t) => t.assignees.length), 1);
              return (
                <div key={name} className="mb-1.5 flex items-center gap-2">
                  <span className="w-24 truncate text-2xs text-muted">{name}</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
                    <div className="h-full rounded-full bg-brand" style={{ width: `${(count / (max * 3 || 1)) * 100}%` }} />
                  </div>
                  <span className="w-5 text-right text-2xs tabular-nums text-faint">{count}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
