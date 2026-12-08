import { useState } from 'react';
import { companyRoles, type CompanyRole } from '../lib/api';
import { featureLabels, type FeatureFlags } from '../lib/access';
import { Button } from '../components/ui';

export function RoleSettings({ roles, failed, owner, onSave }: {
  roles: CompanyRole[]; failed: boolean; owner: boolean; onSave: () => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [selected, setSelected] = useState('');
  const [replacement, setReplacement] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const active = roles.find((role) => role.id === selected);
  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    try { const result = await action(); await onSave(); setMessage(result); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save role'); }
    finally { setBusy(false); }
  };

  return <section className="rounded-xl border border-line bg-surface p-3 space-y-3">
    <h2 className="text-sm font-semibold">Workspace roles</h2>
    {failed && <p role="alert">Could not load workspace roles.</p>}
    <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => { const role = await companyRoles.create(name.trim()); setName(''); setSelected(role.id); return 'Role created.'; });
    }}>
      <label className="text-xs">New role name<input className="input mt-1" value={name} maxLength={80} required onChange={(event) => setName(event.target.value)} /></label>
      <Button variant="primary" type="submit" disabled={busy || !name.trim()}>Create role</Button>
    </form>
    <label className="block text-xs">Edit role
      <select className="input mt-1" value={selected} onChange={(event) => { setSelected(event.target.value); setReplacement(''); }}>
        <option value="">Select a role</option>
        {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
      </select>
    </label>
    {active && <>
      <fieldset disabled={busy} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <legend className="mb-1 text-xs font-semibold">Feature permissions</legend>
        <p className="text-xs text-muted sm:col-span-3">Disabling a feature blocks it for this role. Workspace and item access rules still apply.</p>
        {(Object.keys(featureLabels) as Array<keyof FeatureFlags>).map((feature) =>
          <label key={feature} className="flex min-h-11 items-center gap-2 text-xs">
            <input type="checkbox" checked={active.permissions.features?.[feature] !== false} onChange={(event) => {
              const enabled = event.target.checked;
              void run(async () => { await companyRoles.update(active.id, { ...active.permissions.features, [feature]: enabled }); return 'Permissions saved.'; });
            }} />{featureLabels[feature]}
          </label>,
        )}
      </fieldset>
      {(active.builtin_key !== 'admin' || owner) && <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">Reassign members to
          <select className="input mt-1" value={replacement} onChange={(event) => setReplacement(event.target.value)}>
            <option value="">Select a replacement</option>
            {roles.filter((role) => role.id !== active.id).map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
          </select>
        </label>
        <Button variant="danger" disabled={busy || !replacement} onClick={() => {
          if (!window.confirm(`Delete ${active.name} and reassign its members?`)) return;
          void run(async () => { const result = await companyRoles.remove(active.id, replacement); setSelected(''); setReplacement(''); return `Role deleted. Members reassigned: ${result.reassigned}.`; });
        }}>Delete role</Button>
      </div>}
    </>}
    {message && <p role="status" className="text-xs">{message}</p>}
  </section>;
}
