import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { dailyTasks, type DailyTaskRule } from '../lib/api';
import { useMembers, useTree } from '../lib/queries';
import { Button } from '../components/ui';

const defaultFields = () => ({
  listId:'', title:'', description:'', target:'', runTime:'09:00', dueTime:'17:00', timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,
});

export function DailyTaskSettings() {
  const { data: tree } = useTree();
  const { data: members = [] } = useMembers();
  const rules = useQuery({ queryKey:['daily-task-rules'],queryFn:dailyTasks.list });
  const roles = useQuery({ queryKey:['daily-task-rule-roles'],queryFn:dailyTasks.roles });
  const [fields,setFields] = useState(defaultFields);
  const [editing,setEditing] = useState<string>();
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const lists = tree?.spaces.flatMap(space => space.lists.map(list => ({id:list.id,name:`${space.name} / ${list.name}`}))) ?? [];
  const change = (key: keyof typeof fields, value: string) => setFields(old => ({...old,[key]:value}));
  const edit = (rule: DailyTaskRule) => {
    setFields({listId:rule.list_id,title:rule.title,description:rule.description,target:rule.assignee_id ? 'user:'+rule.assignee_id : 'role:'+rule.target_role,
      runTime:rule.run_time.slice(0,5),dueTime:rule.due_time.slice(0,5),timezone:rule.timezone});
    setEditing(rule.id);
  };
  async function run(action: () => Promise<unknown>) {
    setBusy(true); setMessage('');
    try { await action(); await rules.refetch(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not update the rule.'); }
    finally { setBusy(false); }
  }
  return <section className="min-w-0 space-y-4">
    <div><h2 className="text-lg font-semibold">Daily task rules</h2><p className="text-sm text-muted">Create one assigned task per local day. Pausing or deleting a rule keeps previously generated tasks.</p></div>
    <form className="card space-y-3 p-4" onSubmit={event => {
      event.preventDefault();
      const {target,...config} = fields;
      void run(async () => {
        await dailyTasks.save({...config,...(target.startsWith('user:') ? {assigneeId:target.slice(5)} : {targetRole:target.slice(5)})},editing);
        setEditing(undefined);setFields(defaultFields());
      });
    }}>
      <h3 className="font-semibold">{editing ? 'Edit daily rule' : 'Create a daily rule'}</h3>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="min-w-0 text-sm">Task title<input className="input mt-1" required maxLength={500} value={fields.title} onChange={e=>change('title',e.target.value)} /></label>
        <label className="min-w-0 text-sm">List<select aria-label="List" className="input mt-1" required value={fields.listId} onChange={e=>change('listId',e.target.value)}><option value="">Choose a list</option>{lists.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label className="min-w-0 text-sm">Assign to<select aria-label="Assign to" className="input mt-1" required value={fields.target} onChange={e=>change('target',e.target.value)}>
          <option value="">Choose a member or role</option>
          <optgroup label="Members">{members.filter(m=>m.role!=='guest'&&(!m.status||m.status==='active')).map(m=><option key={m.id} value={'user:'+m.id}>{m.name}</option>)}</optgroup>
          <optgroup label="Roles"><option value="role:owner">Owner</option>{roles.data?.map(r=><option key={r.id} value={'role:'+r.id}>{r.name}</option>)}</optgroup>
        </select></label>
        <label className="min-w-0 text-sm">Time zone<input className="input mt-1" required value={fields.timezone} onChange={e=>change('timezone',e.target.value)} /></label>
        <label className="min-w-0 text-sm">Generate at<input className="input mt-1" type="time" required value={fields.runTime} onChange={e=>change('runTime',e.target.value)} /></label>
        <label className="min-w-0 text-sm">Due at<input className="input mt-1" type="time" required value={fields.dueTime} onChange={e=>change('dueTime',e.target.value)} /></label>
      </div>
      <label className="block text-sm">Task description<textarea className="input mt-1" maxLength={5000} value={fields.description} onChange={e=>change('description',e.target.value)} /></label>
      <div className="flex flex-wrap gap-2"><Button type="submit" variant="primary" disabled={busy}>{editing ? 'Save rule' : 'Create daily rule'}</Button>
        {editing && <Button type="button" onClick={()=>{setEditing(undefined);setFields(defaultFields());}}>Cancel edit</Button>}</div>
    </form>
    {message && <p role="alert" className="text-sm text-danger">{message}</p>}
    {rules.error && <p role="alert" className="text-sm text-danger">{rules.error.message}</p>}
    {[true,false].map(active=><div className="card p-4" key={String(active)}>
      <h3 className="mb-2 font-semibold">{active ? 'Active rules' : 'Paused rules'}</h3>
      {rules.data?.filter(rule=>rule.active===active).map(rule=><div key={rule.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line py-2">
        <div className="min-w-0 break-words"><p className="text-sm font-medium">{rule.title}</p><p className="text-xs text-muted">{rule.run_time.slice(0,5)} · {rule.timezone}</p></div>
        <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={()=>edit(rule)}>Edit</Button>
          <Button disabled={busy} onClick={()=>void run(()=>dailyTasks.setActive(rule.id,!active))}>{active ? 'Pause' : 'Resume'}</Button>
          <Button disabled={busy} onClick={()=>void run(()=>dailyTasks.remove(rule.id))}>Delete rule</Button></div>
      </div>)}
      {rules.data && !rules.data.some(rule=>rule.active===active) && <p className="text-xs text-muted">No {active ? 'active' : 'paused'} rules.</p>}
    </div>)}
  </section>;
}
