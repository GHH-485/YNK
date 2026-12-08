import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { companies } from '../lib/api';
import { useMe } from '../lib/queries';
import { Button } from '../components/ui';

export function PlatformCompaniesPage() {
  const { data: me, isPending } = useMe();
  const { data: list = [], isError } = useQuery({
    queryKey: ['platform-companies'], queryFn: companies.platformList, enabled: me?.isServerAdmin === true, retry: false,
  });
  const [id, setId] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  return <main className="h-full overflow-y-auto px-4 py-8">
    <div className="mx-auto max-w-lg space-y-4">
      <Link className="text-sm text-brand" to="/companies">Companies</Link>
      <h1 className="text-xl font-semibold">Platform company administration</h1>
      {isPending ? <p>Loading account…</p> : !me?.isServerAdmin ? <p>Platform administrators only.</p> : (
        <form className="card space-y-3 p-4" onSubmit={async (event) => {
          event.preventDefault();
          if (!id || busy) return;
          if (!window.confirm('Grant company administrator access to this registered account?')) return;
          setBusy(true);
          try {
            const result = await companies.promoteAdmin(id, email.trim());
            setMessage(result.role === 'owner' ? 'The account is already the company owner.' : 'Company administrator access granted.');
          } catch (error) {
            setMessage(error instanceof Error ? error.message : 'Could not update company access.');
          } finally { setBusy(false); }
        }}>
          {isError && <p role="alert">Could not load companies.</p>}
          <label className="block text-sm">Company
            <select className="input mt-1" value={id} onChange={(event) => setId(event.target.value)} required>
              <option value="">Select a company</option>
              {list.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}
            </select>
          </label>
          <label className="block text-sm">Registered account email
            <input className="input mt-1" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
          </label>
          <Button type="submit" variant="primary" disabled={busy || !id}>Grant company Admin</Button>
          {message && <p role="status">{message}</p>}
        </form>
      )}
    </div>
  </main>;
}
