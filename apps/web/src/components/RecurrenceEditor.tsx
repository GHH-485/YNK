import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { taskRecurrence, type RecurrenceFrequency } from '../lib/api';
import { Button } from './ui';

export function RecurrenceEditor({ taskId, openTask, onChange }: {
  taskId: number; openTask: (id: number) => void; onChange: () => void;
}) {
  const [frequency, setFrequency] = useState<RecurrenceFrequency>('weekly');
  const [interval, setInterval] = useState(1);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const rule = useQuery({ queryKey: ['recurrence', taskId], queryFn: () => taskRecurrence.get(taskId) });
  const active = rule.data?.rule;
  const save = async (action: () => Promise<string>) => {
    setSaving(true);
    setMessage('');
    try { setMessage(await action()); await rule.refetch(); onChange(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not update recurrence'); }
    finally { setSaving(false); }
  };

  return <section className="space-y-2 rounded-lg border border-line bg-surface p-2 text-xs">
    <h3 className="font-semibold">Recurring task template</h3>
    <p className="text-muted">New occurrences copy assignees and checklist items. Checkboxes start unchecked.</p>
    {rule.isError && <p role="alert">Could not load the recurrence.</p>}
    {active?.active && <p>{active.rrule.match(/FREQ=([A-Z]+)/)?.[1]?.toLowerCase()}
      {active.next_run_at && ' · next ' + new Date(active.next_run_at).toLocaleString()}</p>}
    <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      void save(async () => { await taskRecurrence.save(taskId, frequency, interval); return 'Schedule saved.'; });
    }}>
      <label className="block">Frequency
        <select className="input mt-1" value={frequency} onChange={(event) => setFrequency(event.target.value as RecurrenceFrequency)}>
          <option value="daily">Daily</option><option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option><option value="yearly">Yearly</option>
        </select>
      </label>
      <label className="block">Repeat every
        <input className="input mt-1" type="number" min={1} max={52} required value={Number.isNaN(interval) ? '' : interval} onChange={(event) => setInterval(event.target.valueAsNumber)} />
      </label>
      <Button type="submit" size="sm" variant="primary" disabled={saving}>Save schedule</Button>
    </form>
    {active?.active && <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={saving} onClick={() => void save(async () => {
        const created = await taskRecurrence.createNow(taskId);
        openTask(Number(created.id));
        return 'Occurrence created.';
      })}>Create occurrence now</Button>
      <Button size="sm" variant="outline" disabled={saving} onClick={() => void save(async () => {
        await taskRecurrence.remove(taskId);
        return 'Schedule removed.';
      })}>Stop recurrence</Button>
    </div>}
    {message && <p role="status">{message}</p>}
  </section>;
}
