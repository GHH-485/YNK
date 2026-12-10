import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, companies } from '../lib/api';
import { featureLabels, roleLabel } from '../lib/access';
import { useMe } from '../lib/queries';
import { Button } from '../components/ui';

export function PlatformCompaniesPage({ superadmin = false }: { superadmin?: boolean }) {
  const { data: me, isPending } = useMe();
  const enabled = me?.isServerAdmin === true;
  const [id, setId] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'owner'>('admin');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useQuery({ queryKey: ['platform-companies'], queryFn: companies.platformList, enabled });
  const overview = useQuery({ queryKey: ['platform-overview'], queryFn: companies.platformOverview, enabled, refetchInterval: 60_000 });
  const company = useQuery({ queryKey: ['platform-company', id], queryFn: () => companies.platformCompany(id), enabled: enabled && Boolean(id) });
  const services = overview.data?.services;
  const health = services && { API: services.api, PostgreSQL: services.postgres, Storage: services.minio.ok, Ollama: services.ollama.ok };

  return <main className="h-full overflow-y-auto px-4 py-8">
    <div className="mx-auto max-w-5xl space-y-4">
      <nav className="flex flex-wrap items-center justify-between gap-2">
        <Link className="text-sm text-brand" to="/companies">Companies</Link>
        {superadmin && <Button onClick={async () => { await api.logout(); window.location.replace('/superadmin'); }}>Sign out</Button>}
      </nav>
      <h1 className="text-xl font-semibold">{superadmin ? 'Platform Super Admin' : 'Developer console'}</h1>
      {isPending ? <p>Loading account…</p> : !enabled ? <p role="alert">You are not authorized to access the developer console.</p> : <>
        {overview.isError && <p role="alert">Could not load platform health.</p>}
        {overview.data && <section className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Platform totals">
          {Object.entries({ Companies: overview.data.database.workspaces, Users: overview.data.database.users, Tasks: overview.data.database.tasks }).map(([label, count]) =>
            <div className="card p-4" key={label}><div className="text-sm text-muted">{label}</div><div className="text-2xl font-semibold">{count.toLocaleString()}</div></div>)}
        </section>}
        {health && <section className="card p-4"><h2 className="font-semibold">Service health</h2>
          <ul className="mt-2 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">{Object.entries(health).map(([name, ok]) =>
            <li key={name}>{name} <span className={ok ? 'text-brand' : 'text-amber-500'}>{ok ? 'Healthy' : 'Unavailable'}</span></li>)}</ul>
        </section>}
        {overview.data && <section className="card space-y-2 p-4">
          <h2 className="font-semibold">Platform capabilities</h2>
          <p className="text-sm text-muted">API build {overview.data.platform.build ?? 'Unknown'} · Uptime {Math.floor(overview.data.platform.uptimeSeconds / 60)} min</p>
          <p className="text-sm">Active workspace role definitions {overview.data.platform.workspaceRoles}</p>
          <p className="text-sm">Workspace features {overview.data.platform.features.map((key) => featureLabels[key]).join(', ')}</p>
          <Button onClick={() => void overview.refetch()} disabled={overview.isFetching}>Refresh status</Button>
        </section>}
        <form className="card space-y-3 p-4" onSubmit={async (event) => {
          event.preventDefault();
          if (!id || busy) return;
          if (role === 'owner' && !window.confirm('Transfer ownership to this account? The current owner will become a company Admin.')) return;
          setBusy(true);
          setMessage('');
          try {
            const result = await companies.promoteAdmin(id, email.trim(), role);
            setMessage(result.role === 'owner' ? 'Company ownership confirmed.' : 'Company administrator access granted.');
            setEmail('');
            await Promise.all([company.refetch(), list.refetch(), overview.refetch()]);
          } catch (error) {
            setMessage(error instanceof Error ? error.message : 'Could not update company access.');
          } finally { setBusy(false); }
        }}>
          <h2 className="font-semibold">Inspect and manage a company</h2>
          {list.data?.length === 0 && <p className="text-sm text-muted">No companies yet. <Link className="text-brand" to="/companies">Create a company</Link></p>}
          {list.isError && <p role="alert">Could not load companies.</p>}
          <label className="block text-sm">Company
            <select className="input mt-1" value={id} onChange={(event) => { setId(event.target.value); setMessage(''); }} required>
              <option value="">Select a company</option>
              {list.data?.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </label>
          {company.isError && <p role="alert">Could not load the company roster.</p>}
          {company.data && <ul className="divide-y divide-border text-sm" aria-label="Company roster">
            {company.data.members.map((member) => <li className="flex flex-wrap justify-between gap-x-4 py-2" key={member.id}>
              <span className="break-all">{member.name || member.email}</span><span>{roleLabel(member.role)} · {member.status}</span>
            </li>)}
          </ul>}
          <label className="block text-sm">Registered account email
            <input className="input mt-1" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
          </label>
          <label className="block text-sm">Company role
            <select className="input mt-1" value={role} onChange={(event) => setRole(event.target.value === 'owner' ? 'owner' : 'admin')}>
              <option value="admin">Company Admin</option><option value="owner">Company Owner</option>
            </select>
          </label>
          <Button type="submit" variant="primary" disabled={busy || !id}>{role === 'owner' ? 'Transfer ownership' : 'Grant company Admin'}</Button>
          {message && <p role="status">{message}</p>}
        </form>
        {overview.data && <section className="card p-4">
          <h2 className="font-semibold">Recent platform activity</h2>
          {overview.data.recentActivity.length ? <ul className="mt-2 divide-y divide-border text-sm">
            {overview.data.recentActivity.map((entry) => <li className="flex flex-wrap justify-between gap-x-4 py-2" key={entry.id}>
              <span>{entry.company || 'Platform'} · {entry.actor || 'System'} · {entry.action.replace(/[_.]/g, ' ')}</span>
              <time className="text-muted" dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time>
            </li>)}
          </ul> : <p className="text-sm text-muted">No activity yet.</p>}
        </section>}
      </>}
    </div>
  </main>;
}
