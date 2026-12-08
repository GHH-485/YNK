import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Users } from 'lucide-react';
import { api, exportTasksCsv } from '../lib/api';
import { useApp } from '../store/app';
import { useWorkspace } from '../lib/queries';
import { Avatar, Button, Progress, Spinner } from '../components/ui';
import { fmtMinutes } from '../lib/utils';

export function TeamsPage() {
  const { data: workspace } = useWorkspace();
  const openTask = useApp((state) => state.openTask);
  const { data: members, isPending, isError } = useQuery({
    queryKey: ['team-workload', workspace?.id], queryFn: api.workload,
  });
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  return <div className="h-full overflow-y-auto">
    <section className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold"><Users size={18} /> Teams Hub</h1>
          <p className="text-sm text-muted">Estimated open work against weekday capacity for the next seven days. Includes overdue and undated work.</p>
        </div>
        {workspace?.features?.tasks !== false && <Button variant="outline" disabled={exporting} onClick={async () => {
          setExporting(true);
          setError('');
          try { await exportTasksCsv(); }
          catch (error) { setError(error instanceof Error ? error.message : 'Export failed'); }
          finally { setExporting(false); }
        }}>Export tasks CSV</Button>}
      </header>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {isPending && <Spinner />}
      {isError && <p role="alert">Could not load team workload.</p>}
      {members && <ul className="grid gap-3 md:grid-cols-2">
        {members.map((member) => <li key={member.userId} className="card min-w-0 space-y-3 p-4">
          <div className="flex min-w-0 items-center gap-2">
            <Avatar name={member.name} src={member.avatarUrl} size={28} />
            <h2 className="truncate text-sm font-semibold">{member.name}</h2>
          </div>
          <p className="text-xs text-muted">{member.taskCount} open · {fmtMinutes(member.estimateMinutes)} estimated · {fmtMinutes(member.capacityMinutes)} available</p>
          <Progress value={Math.min(member.utilization, 100)} color={member.utilization > 100 ? '#ef4444' : undefined} />
          <p className="text-xs">{member.capacityMinutes ? member.utilization + '% of capacity' : 'No capacity set'}</p>
          {workspace?.features?.tasks !== false && member.tasks.length > 0 && <ul className="divide-y divide-line">
            {member.tasks.map((task) => <li key={task.id}><button className="min-h-11 w-full break-words text-left text-xs hover:underline" onClick={() => openTask(Number(task.id))}>{task.title}</button></li>)}
          </ul>}
        </li>)}
      </ul>}
    </section>
  </div>;
}
