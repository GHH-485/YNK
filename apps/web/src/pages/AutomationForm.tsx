import { useState } from 'react';
import { api } from '../lib/api';
import { Button } from '../components/ui';

const events = {
  task_created: 'Task is created', status_changed: 'Status changes', priority_changed: 'Priority changes',
  assignee_added: 'Assignee is added', assignee_removed: 'Assignee is removed',
};
export function AutomationForm({ onSave, onCancel }: { onSave: () => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [event, setEvent] = useState<keyof typeof events>('task_created');
  const [priority, setPriority] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  return <form className="card grid gap-3 p-3 sm:grid-cols-2" onSubmit={async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.automations.create({
        name: name.trim(), scopeType: 'workspace', trigger: { event },
        conditions: priority ? [{ field: 'priority', op: 'is', value: priority }] : [],
        actions: [{ type: 'notify', ...(message.trim() ? { value: message.trim() } : {}) }],
      });
      await onSave();
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not create rule'); }
    finally { setSaving(false); }
  }}>
    <label className="text-xs">Rule name<input className="input mt-1" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
    <label className="text-xs">When<select className="input mt-1" value={event} onChange={(e) => setEvent(e.target.value as keyof typeof events)}>
      {Object.entries(events).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label className="text-xs">If priority is<select className="input mt-1" value={priority} onChange={(e) => setPriority(e.target.value)}>
      <option value="">Any priority</option><option value="urgent">Urgent</option><option value="high">High</option>
      <option value="normal">Normal</option><option value="low">Low</option><option value="none">None</option>
    </select></label>
    <label className="text-xs">Notification message<input className="input mt-1" maxLength={160} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Optional" /></label>
    <p className="text-xs text-muted sm:col-span-2">Then notify the task’s current assignees.</p>
    {error && <p role="alert" className="text-danger sm:col-span-2">{error}</p>}
    <div className="flex gap-2 sm:col-span-2"><Button variant="primary" type="submit" disabled={saving || !name.trim()}>Save rule</Button>
      <Button variant="outline" type="button" disabled={saving} onClick={onCancel}>Cancel</Button></div>
  </form>;
}
