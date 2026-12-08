import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity, AlertTriangle, Database, HardDrive, RefreshCw, Server, Shield, Trash2, Users,
} from 'lucide-react';
import { api } from '../lib/api';
import { Avatar, Badge, Button, Progress, Spinner } from '../components/ui';
import { cn, fmtDuration, relTime } from '../lib/utils';

const QUEUE_LABEL: Record<string, string> = {
  automations: 'Automation runs',
  notifications: 'Notifications',
  embeddings: 'AI embeddings',
  transcriptions: 'Transcriptions',
};

export function AdminPage() {
  const { data: stats, isLoading, isError } = useQuery({ queryKey: ['admin-stats'], queryFn: () => api.admin.stats(), retry: false });
  const { data: backups = [], refetch: refetchBackups } = useQuery({ queryKey: ['admin-backups'], queryFn: () => api.admin.backups() });
  const { data: users = [] } = useQuery({ queryKey: ['admin-users'], queryFn: () => api.admin.users() });
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  if (isLoading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  // The server is the real gatekeeper (it answers 403 to non-admins); this just avoids showing an empty shell.
  if (isError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
        <Shield className="h-8 w-8 text-ink-3" />
        <div className="text-sm font-medium">Server administrators only</div>
        <div className="text-xs text-ink-3">You do not have permission to view this page.</div>
      </div>
    );
  }

  const system = stats?.system ?? {};
  const workspaceStats = stats?.workspace ?? {};
  const jobs = stats?.jobs ?? [];
  const memoryPct = system.memoryTotalMb ? Math.round((system.memoryUsedMb / system.memoryTotalMb) * 100) : 0;

  const run = async (action: 'backup' | 'cleanup') => {
    setBusy(action);
    setNote(null);
    try {
      if (action === 'backup') {
        await api.admin.runBackup();
        await refetchBackups();
        setNote('Backup job queued. It writes a compressed pg_dump into MinIO and prunes old copies.');
      } else {
        const res = await api.admin.cleanup();
        setNote(`Cleanup finished. ${res?.removed ?? 0} stale rows removed.`);
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto scroll-thin">
      <div className="mx-auto max-w-5xl px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <div>
            <h1 className="flex items-center gap-1.5 text-lg font-semibold tracking-tight"><Shield size={16} /> Server admin</h1>
            <p className="text-2xs text-faint">Self-hosted telemetry from this YNK instance — no external service required</p>
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            <Link className="btn btn-outline" to="/platform">Company administrators</Link>
            <Badge color="#22c55e" dot>uptime {fmtDuration(system.uptimeSeconds ?? 0)}</Badge>
            <Button variant="outline" size="sm" loading={busy === 'cleanup'} onClick={() => run('cleanup')}><Trash2 size={12} /> Cleanup</Button>
            <Button variant="primary" size="sm" loading={busy === 'backup'} onClick={() => run('backup')}><Database size={12} /> Run backup</Button>
          </div>
        </div>
        {note && <p className="mt-2 rounded-lg border border-line bg-surface px-3 py-2 text-2xs text-muted">{note}</p>}

        <div className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { label: 'Members', value: workspaceStats.users ?? users.length, icon: Users, hint: 'active accounts' },
            { label: 'Tasks', value: workspaceStats.tasks ?? 0, icon: Activity, hint: `${workspaceStats.docs ?? 0} docs · ${workspaceStats.messages ?? 0} messages` },
            { label: 'Database', value: system.database?.sizePretty ?? '—', icon: Database, hint: `${system.database?.connections ?? 0} connections` },
            { label: 'Storage', value: system.storage?.usedPretty ?? '—', icon: HardDrive, hint: `${system.storage?.objects ?? 0} objects in MinIO` },
          ].map((card) => (
            <div key={card.label} className="rounded-xl border border-line bg-surface p-3.5">
              <div className="flex items-center gap-1.5 text-2xs uppercase tracking-wider text-faint"><card.icon size={11} /> {card.label}</div>
              <p className="mt-1 text-xl font-semibold tracking-tight">{card.value}</p>
              <p className="text-2xs text-faint">{card.hint}</p>
            </div>
          ))}
        </div>

        <div className="mt-4 grid gap-2.5 lg:grid-cols-2">
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold"><Server size={12} /> Services</p>
            <div className="space-y-1.5">
              {[
                { name: 'PostgreSQL 16 + pgvector', ok: system.database?.ok, detail: system.database?.sizePretty },
                { name: 'Redis 7', ok: system.redis?.ok, detail: `${system.redis?.keys ?? 0} keys` },
                { name: 'MinIO object storage', ok: system.storage?.ok, detail: system.storage?.usedPretty },
                { name: `Ollama · ${system.ai?.chatModel ?? 'no model'}`, ok: system.ai?.ok, detail: system.ai?.embedModel },
                { name: `Whisper · ${system.whisper?.model ?? 'small'}`, ok: system.whisper?.ok, detail: 'speech-to-text' },
              ].map((service) => (
                <div key={service.name} className="flex items-center gap-2 rounded-lg border border-line/60 px-2 py-1.5">
                  <span className={cn('h-2 w-2 rounded-full', service.ok ? 'bg-success' : 'bg-danger')} />
                  <span className="flex-1 text-xs">{service.name}</span>
                  <span className="text-2xs text-faint">{service.detail}</span>
                  <Badge color={service.ok ? '#22c55e' : '#ef4444'}>{service.ok ? 'healthy' : 'down'}</Badge>
                </div>
              ))}
            </div>
            <div className="mt-2 rounded-lg border border-line/60 p-2 text-2xs text-faint">
              <p>Node {system.node} · {system.platform}</p>
              <div className="mt-1 flex items-center gap-2">
                <span>Memory {system.memoryUsedMb} / {system.memoryTotalMb} MB</span>
                <Progress value={memoryPct} className="flex-1" height={4} />
                <span className="tabular-nums">{memoryPct}%</span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold"><RefreshCw size={12} /> Background queues</p>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-2xs uppercase tracking-wider text-faint">
                  <th className="py-1 font-medium">Queue</th>
                  <th className="py-1 text-right font-medium">Waiting</th>
                  <th className="py-1 text-right font-medium">Active</th>
                  <th className="py-1 text-right font-medium">Done</th>
                  <th className="py-1 text-right font-medium">Failed</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((job: any) => (
                  <tr key={job.queue} className="border-t border-line/50">
                    <td className="py-1.5">{QUEUE_LABEL[job.queue] ?? job.queue}</td>
                    <td className="py-1.5 text-right tabular-nums">{job.waiting}</td>
                    <td className="py-1.5 text-right tabular-nums">{job.active}</td>
                    <td className="py-1.5 text-right tabular-nums text-muted">{job.completed}</td>
                    <td className={cn('py-1.5 text-right tabular-nums', job.failed ? 'text-danger' : 'text-faint')}>{job.failed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-2xs text-faint">Workers run inside the API container through BullMQ. Failed jobs retry with exponential backoff.</p>
          </div>
        </div>

        <div className="mt-4 grid gap-2.5 lg:grid-cols-2">
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold"><Database size={12} /> Backups</p>
            <div className="space-y-1">
              {backups.map((backup: any) => (
                <div key={backup.id} className="flex items-center gap-2 rounded-lg border border-line/60 px-2 py-1.5">
                  <Database size={12} className="text-faint" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs">{backup.storage_key}</p>
                    <p className="text-2xs text-faint">
                      {backup.kind} · {(Number(backup.size_bytes) / 1_048_576).toFixed(1)} MB · {backup.started_at ? relTime(backup.started_at) : ''}
                    </p>
                  </div>
                  <Badge color={backup.status === 'completed' ? '#22c55e' : backup.status === 'failed' ? '#ef4444' : '#f59e0b'}>{backup.status}</Badge>
                </div>
              ))}
              {!backups.length && <p className="py-4 text-center text-2xs text-faint">No backups yet. Run one before inviting the team.</p>}
            </div>
            <p className="mt-2 flex items-start gap-1 text-2xs text-faint"><AlertTriangle size={10} className="mt-0.5 shrink-0" /> Backups live in the MinIO volume. Copy them off this machine for real disaster recovery.</p>
          </div>

          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold"><Users size={12} /> Accounts</p>
            <div className="max-h-[240px] space-y-1 overflow-y-auto scroll-thin">
              {users.map((user: any) => (
                <div key={user.id} className="flex items-center gap-2 rounded-lg border border-line/60 px-2 py-1.5">
                  <Avatar name={user.name} size={22} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs">{user.name}</p>
                    <p className="truncate text-2xs text-faint">{user.email}</p>
                  </div>
                  <Badge color={user.is_admin || user.role === 'admin' ? '#a78bfa' : '#94a3b8'}>{user.role ?? 'member'}</Badge>
                  <span className={cn('h-1.5 w-1.5 rounded-full', user.status === 'suspended' ? 'bg-danger' : 'bg-success')} />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
