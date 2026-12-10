import { useState } from 'react';
import { Check } from 'lucide-react';
import { useMe, useUpdateTask, useWorkspace } from '../lib/queries';
import { managesTasks } from '../lib/access';
import type { Task } from '../lib/types';

export const taskIsComplete = (task: Task) => Boolean(task.completed_at || task.status_bucket === 'done' || task.status_bucket === 'closed');

export function TaskCompletion({ task }: { task: Task }) {
  const { data: me } = useMe();
  const { data: workspace } = useWorkspace();
  const update = useUpdateTask();
  const [error, setError] = useState('');
  const checked = taskIsComplete(task);
  if (workspace?.role === 'guest' || (!managesTasks(workspace?.role) && !task.assignees?.some(member => member.user_id === me?.id))) return null;
  return <span className="relative shrink-0" onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
    <button type="button" role="checkbox" aria-checked={checked} aria-label={`${checked ? 'Reopen' : 'Complete'} ${task.title}`}
      className="icon-btn h-11 w-11 shrink-0 sm:h-8 sm:w-8" disabled={update.isPending}
      onKeyDown={event => event.stopPropagation()}
      onClick={() => {
        setError('');
        update.mutate({ id:task.id, patch:{completed:!checked} }, { onError: reason => setError(reason.message) });
      }}>
      <span className="grid h-4 w-4 place-items-center rounded border border-current">{checked && <Check size={12} />}</span>
    </button>
    {error && <span role="alert" className="absolute left-0 top-full z-30 w-48 rounded border border-line bg-elevated p-2 text-xs text-danger">{error}</span>}
  </span>;
}
