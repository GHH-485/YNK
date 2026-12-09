import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Users } from 'lucide-react';
import { api, exportTasksCsv, taskRecurrence } from '../lib/api';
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
  const [person, setPerson] = useState('');
  const [templateSearch, setTemplateSearch] = useState('');
  const [templateQuery, setTemplateQuery] = useState('');
  const tasksEnabled = workspace?.features?.tasks !== false;
  const templates = useQuery({
    queryKey: ['recurring-templates', workspace?.id, templateQuery],
    queryFn: () => taskRecurrence.search(templateQuery),
    enabled: !!workspace && tasksEnabled,
  });
  const matchingMembers = members?.filter((member) => member.name.toLowerCase().includes(person.trim().toLowerCase()));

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
      {members && <label className="block max-w-sm text-xs">Search team members
        <input className="input mt-1 min-h-11 w-full" value={person} onChange={(event) => setPerson(event.target.value)} type="search" />
      </label>}
      {matchingMembers?.length === 0 && <p className="text-sm text-muted">{person ? 'No members match your search.' : 'Workload appears here when members join this workspace.'}</p>}
      {matchingMembers && <ul className="grid gap-3 md:grid-cols-2">
        {matchingMembers.map((member) => <li key={member.userId} className="card min-w-0 space-y-3 p-4">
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
      {tasksEnabled && <section className="card space-y-3 p-4">
        <h2 className="text-sm font-semibold">Recurring task templates</h2>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); setTemplateQuery(templateSearch.trim()); }}>
          <label className="min-w-0 flex-1 text-xs">Search templates
            <input type="search" maxLength={120} className="input mt-1 min-h-11 w-full" value={templateSearch} onChange={(event) => setTemplateSearch(event.target.value)} />
          </label>
          <Button type="submit" className="min-h-11" variant="outline">Search</Button>
        </form>
        {templates.isError && <p role="alert" className="text-sm text-danger">Could not load templates.</p>}
        {templates.isPending && <Spinner />}
        {templates.data?.length === 0 && <div className="space-y-2 text-sm text-muted">
          <p>{templateQuery ? 'No templates match your search.' : 'No recurring templates yet. Open a task and save a schedule to make it recur.'}</p>
          {!templateQuery && <Link to="/everything" className="inline-flex min-h-11 items-center text-brand">Go to tasks</Link>}
        </div>}
        {templates.data && <ul className="divide-y divide-line">
          {templates.data.slice(0, 50).map((template) => <li key={template.id}><button className="min-h-11 w-full break-words text-left text-sm hover:underline" onClick={() => openTask(Number(template.id))}>{template.title}</button></li>)}
        </ul>}
        {(templates.data?.length ?? 0) > 50 && <p className="text-xs text-muted">Showing the first 50 matches. Refine your search to find a specific template.</p>}
      </section>}
    </section>
  </div>;
}
