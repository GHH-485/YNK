import { useState } from 'react';
import { Link2 } from 'lucide-react';
import { api, addTaskRelationship, removeTaskRelationship } from '../lib/api';
import type { Task } from '../lib/types';
import { Button } from './ui';

export function TaskRelationships({ task, canManage, open, refresh }: {
  task: Task; canManage: boolean; open: (id: number) => void; refresh: () => void;
}) {
  const [term, setTerm] = useState('');
  const [matches, setMatches] = useState<Awaited<ReturnType<typeof api.search>>['tasks']>([]);
  const [searched, setSearched] = useState(false);
  const [type, setType] = useState('linked');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const existing = task.dependencies ?? [];
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not update task links.'); }
    finally { setBusy(false); }
  };
  return <section className="space-y-2 text-xs">
    <h3 className="label flex items-center gap-1"><Link2 size={12} /> Task relationships</h3>
    {existing.length === 0 && <p className="text-muted">No linked tasks.</p>}
    <ul className="space-y-1">{existing.map((entry) => <li key={entry.id} className="flex items-center gap-2">
      <button type="button" className="min-h-9 min-w-0 flex-1 truncate text-left text-brand" onClick={() => open(Number(entry.related_task_id))}>
        {entry.dep_type === 'blocking' ? 'Blocks' : entry.dep_type === 'waiting_on' ? 'Waiting on' : 'Linked'} · {entry.related_title ?? entry.related_task_id}
      </button>
      {canManage && <Button size="sm" disabled={busy} onClick={() => run(async () => { await removeTaskRelationship(entry.id); refresh(); })}>Remove</Button>}
    </li>)}</ul>
    {canManage && <>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
        e.preventDefault();
        if (!term.trim()) return;
        void run(async () => {
          setMatches((await api.search(term.trim())).tasks.filter((candidate) => Number(candidate.id) !== Number(task.id)));
          setSearched(true);
        });
      }}>
        <label className="min-w-0 flex-1">Find a task<input className="input mt-1" value={term} onChange={(e) => setTerm(e.target.value)} /></label>
        <Button type="submit" size="sm" disabled={busy || !term.trim()}>Search tasks</Button>
      </form>
      {searched && <label className="block">Relationship
        <select className="input mt-1" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="linked">Linked</option><option value="blocking">Blocks</option><option value="waiting_on">Waiting on</option>
        </select>
      </label>}
      {searched && matches.length === 0 && <p className="text-muted">No matching tasks.</p>}
      <ul>{matches.filter((entry) => !existing.some((dep) => Number(dep.related_task_id) === Number(entry.id) && dep.dep_type === type)).map((entry) => <li key={entry.id}>
        <button type="button" className="min-h-9 w-full break-words text-left text-brand" disabled={busy} onClick={() => run(async () => {
          await addTaskRelationship(Number(task.id), Number(entry.id), type);
          setMatches([]); setSearched(false); refresh();
        })}>Link {entry.title}</button>
      </li>)}</ul>
    </>}
    {error && <p role="alert" className="text-danger">{error}</p>}
  </section>;
}
