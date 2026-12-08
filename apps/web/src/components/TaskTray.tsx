import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Play, Square, Timer, X } from 'lucide-react';
import { cn, fmtDuration } from '../lib/utils';
import { useApp } from '../store/app';
import { api } from '../lib/api';
import { useTask } from '../lib/queries';
import { Button } from './ui';

function TrayItem({ id, timeAllowed }: { id: number; timeAllowed: boolean }) {
  const { data: task } = useTask(id);
  const removeFromTray = useApp((s) => s.removeFromTray);
  const openTask = useApp((s) => s.openTask);
  const [timer, setTimer] = useState<{ taskId: number; startedAt: number } | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (timeAllowed) api.time.active().then(setTimer).catch(() => undefined);
  }, [timeAllowed]);
  useEffect(() => {
    if (!timer) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [timer]);

  const running = timer?.taskId === id;
  if (!task) return null;

  return (
    <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2 py-1.5">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: task.status_color ?? '#94a3b8' }} />
      <button onClick={() => openTask(id)} className="min-w-0 flex-1 truncate text-left text-xs hover:underline">
        {task.title}
      </button>
      {running && <span className="text-2xs tabular-nums text-success">{fmtDuration((now - timer!.startedAt) / 1000)}</span>}
      {timeAllowed && <button
        onClick={async () => {
          if (running) { await api.time.stop(); setTimer(null); }
          else { await api.time.start(id); setTimer({ taskId: id, startedAt: Date.now() }); }
        }}
        className={cn('icon-btn h-6 w-6', running && 'bg-success/10 text-success')}
        aria-label={running ? 'Stop timer' : 'Start timer'}
      >
        {running ? <Square size={11} /> : <Play size={11} />}
      </button>}
      <button onClick={() => removeFromTray(id)} className="icon-btn h-6 w-6" aria-label="Remove from tray">
        <X size={11} />
      </button>
    </div>
  );
}

export function TaskTray({ timeAllowed }: { timeAllowed: boolean }) {
  const tray = useApp((s) => s.taskTray);
  const open = useApp((s) => s.trayOpen);
  const toggle = useApp((s) => s.toggleTray);
  const [timer, setTimer] = useState<{ taskId: number; startedAt: number } | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (timeAllowed) api.time.active().then(setTimer).catch(() => undefined);
  }, [tray.length, timeAllowed]);
  useEffect(() => {
    if (!timer) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [timer]);

  if (!tray.length && !timer) return null;

  return (
    <div className="fixed bottom-3 right-3 z-30 w-[300px] max-w-[calc(100vw-1.5rem)]">
      {open && (
        <div className="mb-1 space-y-1 rounded-xl border border-line bg-bg/95 p-1.5 shadow-pop backdrop-blur-md">
          {tray.map((id) => <TrayItem key={id} id={id} timeAllowed={timeAllowed} />)}
          {!tray.length && <p className="p-2 text-2xs text-faint">Minimized tasks appear here.</p>}
        </div>
      )}
      <div className="flex items-center gap-1 rounded-xl border border-line bg-surface/95 p-1 shadow-panel backdrop-blur-md">
        <button onClick={toggle} className="flex flex-1 items-center gap-1.5 rounded-lg px-2 py-1 text-left text-xs text-muted hover:bg-elevated">
          <Timer size={13} className={timer ? 'text-success' : ''} />
          <span className="font-medium text-ink">Task tray</span>
          <span className="rounded-full bg-elevated px-1.5 text-2xs">{tray.length}</span>
          {timer && <span className="ml-auto text-2xs tabular-nums text-success">{fmtDuration((now - timer.startedAt) / 1000)}</span>}
        </button>
        <button onClick={toggle} className="icon-btn h-6 w-6" aria-label="Toggle tray">
          {open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        </button>
      </div>
    </div>
  );
}
