import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3, Clock, Download, Play, Plus, Square, Timer, TrendingUp,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useMembers, useTasks } from '../lib/queries';
import { Avatar, Button, EmptyState, Modal, Progress, Select, Spinner, Tabs } from '../components/ui';
import { cn, download, fmtDate, fmtDuration, startOfDay } from '../lib/utils';
import { useApp } from '../store/app';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function weekStart(offset = 0) {
  const d = startOfDay(new Date());
  const day = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - day + offset * 7);
  return d;
}

export function TimePage() {
  const { data: entries = [], isLoading, refetch } = useQuery({ queryKey: ['time-entries'], queryFn: () => api.time.entries() });
  const { data: tasks = [] } = useTasks({ everything: true, showClosed: false, limit: 1000 });
  const { data: members = [] } = useMembers();
  const openTask = useApp((s) => s.openTask);
  const [weekOffset, setWeekOffset] = useState(0);
  const [tab, setTab] = useState('timesheet');
  const [timer, setTimer] = useState<{ taskId: number; startedAt: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [logOpen, setLogOpen] = useState(false);
  const [logTask, setLogTask] = useState('');
  const [logMinutes, setLogMinutes] = useState('30');
  const [logNotes, setLogNotes] = useState('');

  useEffect(() => {
    api.time.active().then(setTimer).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!timer) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [timer]);

  const start = weekStart(weekOffset);
  const end = new Date(start.getTime() + 7 * 864e5);
  const weekEntries = entries.filter((entry) => {
    const at = new Date(entry.started_at);
    return at >= start && at < end;
  });

  const byDay = DAYS.map((label, i) => {
    const day = new Date(start.getTime() + i * 864e5);
    const seconds = weekEntries
      .filter((entry) => new Date(entry.started_at).toDateString() === day.toDateString())
      .reduce((a, e) => a + Number(e.duration_seconds), 0);
    return { label, day, seconds };
  });
  const total = byDay.reduce((a, d) => a + d.seconds, 0);
  const billable = weekEntries.filter((e) => e.billable).reduce((a, e) => a + Number(e.duration_seconds), 0);

  const grouped = useMemo(() => {
    const map: Record<string, { task: string; taskId: number; seconds: number; days: number[]; rows: typeof weekEntries }> = {};
    for (const entry of weekEntries) {
      const key = String(entry.task_id);
      const dayIndex = Math.floor((new Date(entry.started_at).getTime() - start.getTime()) / 864e5);
      map[key] ??= { task: entry.task_title ?? `Task ${entry.task_id}`, taskId: entry.task_id, seconds: 0, days: Array(7).fill(0), rows: [] };
      map[key].seconds += Number(entry.duration_seconds);
      if (dayIndex >= 0 && dayIndex < 7) map[key].days[dayIndex] += Number(entry.duration_seconds);
      map[key].rows.push(entry);
    }
    return Object.values(map).sort((a, b) => b.seconds - a.seconds);
  }, [weekEntries, start]);

  const leaderboard = useMemo(() => {
    const map: Record<string, { name: string; seconds: number }> = {};
    for (const entry of weekEntries) {
      const name = entry.user_name ?? members.find((m) => m.id === entry.user_id)?.name ?? 'Someone';
      map[name] ??= { name, seconds: 0 };
      map[name].seconds += Number(entry.duration_seconds);
    }
    return Object.values(map).sort((a, b) => b.seconds - a.seconds).slice(0, 5);
  }, [weekEntries, members]);

  const focusTask = tasks.find((t) => t.id === timer?.taskId);

  const toggleTimer = async () => {
    if (timer) {
      await api.time.stop();
      setTimer(null);
      refetch();
    } else if (focusTask) {
      await api.time.start(focusTask.id);
      setTimer({ taskId: focusTask.id, startedAt: Date.now() });
    }
  };

  if (isLoading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;

  return (
    <div className="h-full overflow-y-auto scroll-thin">
      <div className="mx-auto max-w-5xl px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Time tracking</h1>
            <p className="text-2xs text-faint">Timers, manual entries and weekly timesheets, stored on this server</p>
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            <Button variant="outline" size="sm" onClick={() => download(`ynk-timesheet-${start.toISOString().slice(0, 10)}.csv`,
              ['Member,Task,Date,Minutes,Billable,Notes', ...weekEntries.map((e) =>
                `"${e.user_name ?? ''}","${(e.task_title ?? '').replace(/"/g, "'")}","${new Date(e.started_at).toISOString().slice(0, 10)}",${Math.round(e.duration_seconds / 60)},${e.billable},"${(e.notes ?? '').replace(/"/g, "'")}"`,
              )].join('\n'), 'text/csv')}>
              <Download size={12} /> Export CSV
            </Button>
            <Button size="sm" variant="primary" onClick={() => setLogOpen(true)}><Plus size={12} /> Log time</Button>
          </div>
        </div>

        <div className="mt-4 grid gap-2.5 lg:grid-cols-[1fr_1.6fr]">
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-2xs font-semibold uppercase tracking-wider text-faint">Timer</p>
            <div className="mt-2 flex items-center gap-3">
              <button
                onClick={toggleTimer}
                className={cn(
                  'flex h-12 w-12 items-center justify-center rounded-full text-white shadow-sm transition-transform hover:scale-105',
                  timer ? 'bg-danger' : 'bg-brand',
                )}
                title={timer ? 'Stop timer' : 'Start timer'}
                disabled={!timer && !tasks[0]}
              >
                {timer ? <Square size={16} /> : <Play size={18} className="ml-0.5" />}
              </button>
              <div className="min-w-0">
                <p className="text-2xl font-semibold tabular-nums tracking-tight">
                  {timer ? fmtDuration(Math.max(0, (now - timer.startedAt) / 1000)) : '00:00'}
                </p>
                <button
                  onClick={() => timer && openTask(timer.taskId)}
                  className="max-w-[220px] truncate text-2xs text-muted hover:underline"
                >
                  {focusTask?.title ?? (timer ? `Task #${timer.taskId}` : 'No task running — start from a task or the button')}
                </button>
              </div>
            </div>
            {!timer && (
              <Select
                className="mt-2"
                value={String(tasks[0]?.id ?? '')}
                onChange={(value) => {
                  const task = tasks.find((t) => String(t.id) === value);
                  if (task) { api.time.start(task.id); setTimer({ taskId: task.id, startedAt: Date.now() }); }
                }}
                placeholder="Pick a task to start"
                options={tasks.slice(0, 30).map((task) => ({ value: String(task.id), label: task.title }))}
              />
            )}
            <div className="mt-3 grid grid-cols-2 gap-2 border-t border-line pt-2.5 text-2xs">
              <div><p className="text-faint">This week</p><p className="text-sm font-semibold">{fmtDuration(total)}</p></div>
              <div><p className="text-faint">Billable</p><p className="text-sm font-semibold">{total ? Math.round((billable / total) * 100) : 0}%</p></div>
            </div>
          </div>

          <div className="rounded-xl border border-line bg-surface p-3.5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold">Weekly timesheet</p>
              <div className="flex items-center gap-1 text-2xs text-muted">
                <button onClick={() => setWeekOffset((w) => w - 1)} className="icon-btn h-5 w-5">‹</button>
                <span>{fmtDate(start.toISOString(), { month: 'short', day: 'numeric' })} – {fmtDate(new Date(end.getTime() - 1).toISOString(), { month: 'short', day: 'numeric' })}</span>
                <button onClick={() => setWeekOffset((w) => Math.min(0, w + 1))} className="icon-btn h-5 w-5">›</button>
              </div>
            </div>
            <div className="mt-2 flex items-end gap-1.5" style={{ height: 110 }}>
              {byDay.map((day) => (
                <div key={day.label} className="flex flex-1 flex-col items-center gap-1">
                  <span className="text-2xs tabular-nums text-faint">{day.seconds ? fmtDuration(day.seconds) : ''}</span>
                  <div className="flex w-full flex-1 items-end">
                    <div
                      className={cn('w-full rounded-t transition-all', day.day.toDateString() === new Date().toDateString() ? 'bg-brand' : 'bg-brand/45')}
                      style={{ height: `${Math.max(3, (day.seconds / (8 * 3600)) * 62)}px` }}
                      title={`${day.label}: ${fmtDuration(day.seconds)}`}
                    />
                  </div>
                  <span className={cn('text-2xs', day.day.toDateString() === new Date().toDateString() ? 'font-semibold text-ink' : 'text-faint')}>{day.label}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <Tabs
          className="mt-4"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'timesheet', label: 'By task', count: grouped.length },
            { id: 'entries', label: 'Entries', count: weekEntries.length },
            { id: 'team', label: 'Team' },
          ]}
        />

        <div className="card mt-2 overflow-hidden">
          {tab === 'timesheet' && (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-line text-left text-2xs uppercase tracking-wider text-faint">
                  <th className="px-3 py-2 font-medium">Task</th>
                  {DAYS.map((day) => <th key={day} className="w-12 px-1 py-2 text-right font-medium">{day}</th>)}
                  <th className="w-16 px-3 py-2 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {grouped.map((row) => (
                  <tr key={row.taskId} className="border-b border-line/50 last:border-0 hover:bg-elevated/40">
                    <td className="px-3 py-1.5">
                      <button onClick={() => openTask(row.taskId)} className="max-w-[260px] truncate text-left hover:underline">{row.task}</button>
                    </td>
                    {row.days.map((seconds, i) => (
                      <td key={i} className="px-1 py-1.5 text-right tabular-nums text-muted">
                        {seconds ? fmtDuration(seconds) : <span className="text-faint">·</span>}
                      </td>
                    ))}
                    <td className="px-3 py-1.5 text-right font-medium tabular-nums">{fmtDuration(row.seconds)}</td>
                  </tr>
                ))}
                {!grouped.length && (
                  <tr><td colSpan={9} className="px-3 py-10 text-center text-2xs text-faint">No time tracked this week.</td></tr>
                )}
              </tbody>
              <tfoot>
                <tr className="bg-surface text-2xs font-semibold">
                  <td className="px-3 py-2">Total</td>
                  {byDay.map((day) => <td key={day.label} className="px-1 py-2 text-right tabular-nums">{day.seconds ? fmtDuration(day.seconds) : '·'}</td>)}
                  <td className="px-3 py-2 text-right tabular-nums">{fmtDuration(total)}</td>
                </tr>
              </tfoot>
            </table>
          )}

          {tab === 'entries' && (
            <div>
              {weekEntries.map((entry) => (
                <div key={entry.id} className="flex items-center gap-2 border-b border-line/50 px-3 py-2 last:border-0">
                  <Clock size={12} className="text-faint" />
                  <span className="w-24 text-2xs text-faint">{new Date(entry.started_at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                  <button onClick={() => openTask(entry.task_id)} className="min-w-0 flex-1 truncate text-left text-xs hover:underline">{entry.task_title ?? `Task ${entry.task_id}`}</button>
                  <span className="text-2xs text-faint">{entry.user_name ?? 'Me'}</span>
                  {entry.billable && <span className="rounded bg-success/10 px-1 text-2xs text-success">billable</span>}
                  <span className="w-14 text-right text-xs tabular-nums">{fmtDuration(Number(entry.duration_seconds))}</span>
                </div>
              ))}
              {!weekEntries.length && <EmptyState icon={Timer} title="No entries this week" description="Start a timer or log time manually." className="py-10" />}
            </div>
          )}

          {tab === 'team' && (
            <div className="p-3">
              {leaderboard.map((row, i) => (
                <div key={row.name} className="mb-2 flex items-center gap-2">
                  <span className="w-3 text-2xs text-faint">{i + 1}</span>
                  <Avatar name={row.name} size={20} />
                  <span className="flex-1 text-xs">{row.name}</span>
                  <Progress value={(row.seconds / Math.max(1, leaderboard[0]?.seconds ?? 1)) * 100} className="w-40" />
                  <span className="w-16 text-right text-2xs tabular-nums text-muted">{fmtDuration(row.seconds)}</span>
                </div>
              ))}
              {!leaderboard.length && <EmptyState icon={BarChart3} title="No team time yet" description="When people track time, weekly utilization appears here." className="py-10" />}
            </div>
          )}
        </div>

        <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
          <div className="card p-3">
            <p className="flex items-center gap-1 text-2xs uppercase tracking-wider text-faint"><TrendingUp size={11} /> Capacity</p>
            <p className="mt-1 text-sm">{(total / 3600).toFixed(1)}h logged of {members.length * 40}h capacity</p>
            <Progress value={(total / 3600 / Math.max(1, members.length * 40)) * 100} className="mt-2" />
          </div>
          <div className="card p-3">
            <p className="flex items-center gap-1 text-2xs uppercase tracking-wider text-faint"><Timer size={11} /> Avg / day</p>
            <p className="mt-1 text-sm">{fmtDuration(total / 5)}</p>
            <p className="mt-1 text-2xs text-faint">Based on a 5-day week</p>
          </div>
        </div>
      </div>

      <Modal open={logOpen} onClose={() => setLogOpen(false)} width="max-w-md">
        <div className="border-b border-line px-4 py-3">
          <p className="text-sm font-semibold">Log time</p>
          <p className="text-2xs text-faint">Manual entries appear in timesheets and reports.</p>
        </div>
        <div className="space-y-2.5 p-4">
          <label className="block text-2xs font-medium text-muted">Task</label>
          <Select
            value={logTask}
            onChange={setLogTask}
            placeholder="Select a task"
            options={tasks.map((task) => ({ value: String(task.id), label: `${task.custom_id ?? ''} ${task.title}` }))}
          />
          <label className="block text-2xs font-medium text-muted">Minutes</label>
          <input value={logMinutes} onChange={(e) => setLogMinutes(e.target.value)} type="number" min={1} className="input" />
          <label className="block text-2xs font-medium text-muted">Notes</label>
          <input value={logNotes} onChange={(e) => setLogNotes(e.target.value)} placeholder="What did you work on?" className="input" />
        </div>
        <div className="flex justify-end gap-1.5 border-t border-line px-4 py-2.5">
          <Button variant="ghost" onClick={() => setLogOpen(false)}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!logTask || !Number(logMinutes)}
            onClick={async () => {
              await api.time.log({ taskId: Number(logTask), minutes: Number(logMinutes), notes: logNotes });
              setLogOpen(false);
              setLogNotes('');
              refetch();
            }}
          >
            Save entry
          </Button>
        </div>
      </Modal>
    </div>
  );
}
