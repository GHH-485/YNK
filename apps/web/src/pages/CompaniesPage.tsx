import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, companies, currentWorkspaceId, selectCompany } from '../lib/api';
import { useMe } from '../lib/queries';
import { usePwaInstall } from '../lib/pwa';
import { Button } from '../components/ui';

export function CompaniesPage() {
  const pwa = usePwaInstall();
  const { data: active = [], isError: listError } = useQuery({ queryKey: ['companies'], queryFn: companies.list });
  const { data: invitations = [], isError: inviteError } = useQuery({ queryKey: ['company-invitations'], queryFn: companies.invitations });
  const { data: me } = useMe();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const open = (id: string) => {
    selectCompany(id);
    window.location.assign('/');
  };

  const finish = async (action: () => Promise<{ id: string }>) => {
    setBusy(true);
    setError('');
    try { open((await action()).id); }
    catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the company.');
      setBusy(false);
    }
  };

  return (
    <main className="h-full overflow-y-auto px-4 py-8">
      <div className="mx-auto max-w-lg space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">{me?.name ? `Welcome, ${me.name.trim().split(/\s+/)[0]}` : 'Companies'}</h1>
          <div className="flex items-center gap-3 text-xs">
            {me?.isServerAdmin && <Link to="/superadmin">Platform admin</Link>}
            {pwa.canInstall && <Button onClick={pwa.install}>Install App</Button>}
            <Button onClick={async () => { await api.logout(); window.location.assign('/login'); }}>Sign out</Button>
          </div>
        </header>
        <Link className="inline-block text-sm text-brand" to="/settings?tab=notifications">Notification settings</Link>
        {pwa.showAppleTip && <p className="text-xs text-muted">To install YNK, tap Share, then Add to Home Screen.</p>}
        {(error || listError || inviteError) && <p role="alert" className="text-sm text-danger">{error || 'Could not load all companies.'}</p>}
        {active.length > 0 && <section className="card space-y-2 p-4">
          <h2 className="font-semibold">Your companies</h2>
          {active.map((company) => <div key={company.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 break-words">{company.name} <span className="text-xs text-muted">{company.role}</span></span>
            <Button disabled={busy} onClick={() => open(company.id)}>{company.id === currentWorkspaceId() ? 'Return to company' : 'Open company'}</Button>
          </div>)}
        </section>}
        {invitations.length > 0 && <section className="card space-y-2 p-4">
          <h2 className="font-semibold">Invitations</h2>
          {invitations.map((invitation) => <div key={invitation.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 break-words">{invitation.name} <span className="text-xs text-muted">{invitation.role}</span></span>
            <Button variant="primary" disabled={busy} onClick={() => finish(() => companies.accept(invitation.id))}>Accept invitation</Button>
          </div>)}
        </section>}
        <form className="card space-y-3 p-4" onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && !busy) void finish(() => companies.create(name.trim()));
        }}>
          <label className="block text-sm font-semibold">Company name
            <input className="input mt-2" value={name} onChange={(event) => setName(event.target.value)} required maxLength={120} />
          </label>
          <Button type="submit" variant="primary" disabled={!name.trim() || busy}>Create company</Button>
        </form>
        <p className="text-xs text-muted">To join an existing company, ask its administrator to invite the email address on your YNK account. Then reopen this page to accept.</p>
      </div>
    </main>
  );
}
