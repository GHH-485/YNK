import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Check, KeyRound, Loader2, Lock, Mail, ShieldCheck, Sparkles } from 'lucide-react';
import { api, isDemo, registerAccount } from '../lib/api';
import { Button, Field } from '../components/ui';
import { cn } from '../lib/utils';

export function LoginPage({ superadmin = false }: { superadmin?: boolean }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needTotp, setNeedTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [name, setName] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (registering) {
        await registerAccount(name.trim(), email.trim(), password);
        window.location.assign('/companies');
        return;
      }
      await api.login(email.trim(), password, totp || undefined);
      // Re-run the bootstrap against the authenticated API instead of routing
      // into the session guard with stale auth state.
      window.location.replace(superadmin ? '/superadmin' : '/');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sign in failed';
      if (/totp|2fa/i.test(message)) setNeedTotp(true);
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full min-h-screen bg-bg">
      <div className="relative hidden flex-1 flex-col justify-between overflow-hidden border-r border-line bg-gradient-to-br from-[#101528] via-[#0d1117] to-[#141225] p-10 lg:flex">
        <div className="pointer-events-none absolute -left-24 top-1/3 h-[380px] w-[380px] rounded-full bg-brand/20 blur-3xl" />
        <div className="pointer-events-none absolute -right-32 bottom-0 h-[420px] w-[420px] rounded-full bg-indigo-500/10 blur-3xl" />
        <div className="relative flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-brand to-indigo-600 text-sm font-black text-white">Y</span>
          <span className="text-sm font-semibold tracking-tight">YNK</span>
          <span className="ml-2 rounded-full border border-white/10 px-2 py-0.5 text-2xs text-slate-400">self-hosted work OS</span>
        </div>
        <div className="relative max-w-md">
          <h2 className="text-3xl font-semibold leading-tight tracking-tight text-slate-100">
            Every project, doc, and conversation — on a machine you own.
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-slate-400">
            YNK is a local-first alternative to ClickUp. Tasks, wikis, chat, goals, dashboards and AI, with no mandatory cloud bill.
          </p>
          <ul className="mt-6 space-y-2.5 text-xs text-slate-400">
            {[
              'PostgreSQL + Redis + MinIO run in Docker on your PC',
              'Yjs realtime editing over WebSockets on your LAN',
              'Ollama answers questions without sending data away',
              'Back up with one script; restore with another',
            ].map((line) => (
              <li key={line} className="flex items-center gap-2">
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400"><Check size={10} /></span>
                {line}
              </li>
            ))}
          </ul>
        </div>
        <div className="relative flex items-center gap-4 text-2xs text-slate-500">
          <span className="flex items-center gap-1"><ShieldCheck size={12} /> RBAC + TOTP</span>
          <span className="flex items-center gap-1"><Lock size={12} /> Runs offline</span>
          <span className="flex items-center gap-1"><Sparkles size={12} /> Local AI</span>
        </div>
      </div>

      <div className="flex flex-1 items-center justify-center px-5 py-10">
        <div className="w-full max-w-sm">
          <div className="mb-6 flex items-center gap-2 lg:hidden">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-sm font-black text-brand-ink">Y</span>
            <span className="text-sm font-semibold">YNK</span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight">{superadmin ? 'Sign in to YNK Super Admin' : registering ? 'Create your account' : 'Sign in to YNK'}</h1>
          {params.get('expired') === '1' && <p role="status" className="mt-3 rounded-lg border border-line bg-surface p-3 text-sm text-muted">Your session expired. Sign in again to continue.</p>}

          {isDemo() && (
            <div className="mt-4 rounded-lg border border-brand/25 bg-brand/10 p-2.5 text-2xs text-muted">
              <p className="font-medium text-ink">Preview mode</p>
              <p className="mt-0.5">No database is connected, so any credentials open the seeded demo workspace. The production stack enforces real sessions.</p>
            </div>
          )}

          <form onSubmit={submit} className="mt-5 space-y-3">
            {registering && (
              <label className="block text-xs">Full name
                <input className="input mt-1" value={name} onChange={(event) => setName(event.target.value)} required maxLength={120} autoComplete="name" />
              </label>
            )}
            <Field label="Work email">
              <div className="relative">
                <Mail size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="input pl-8"
                  placeholder="you@company.com"
                />
              </div>
            </Field>
            <Field label="Password">
              <div className="relative">
                <Lock size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete={registering ? 'new-password' : 'current-password'}
                  minLength={registering ? 8 : undefined}
                  className="input pl-8"
                  placeholder="••••••••"
                />
              </div>
            </Field>
            {needTotp && !registering && (
              <Field label="Two-factor code" hint="Six digits from your authenticator app">
                <div className="relative">
                  <KeyRound size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
                  <input
                    value={totp}
                    onChange={(e) => setTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    inputMode="numeric"
                    className="input pl-8 tracking-[0.3em]"
                    placeholder="000000"
                  />
                </div>
              </Field>
            )}

            {error && <p className="rounded-md border border-danger/30 bg-danger/10 px-2 py-1.5 text-2xs text-danger">{error}</p>}

            <Button type="submit" variant="primary" className="w-full" disabled={loading}>
              {loading ? <Loader2 size={13} className="animate-spin" /> : null}
              {registering ? 'Create account' : isDemo() ? 'Enter demo workspace' : 'Sign in'}
              <ArrowRight size={13} />
            </Button>
          </form>
          {!superadmin && !isDemo() && <button className="mt-3 text-xs text-brand" type="button" onClick={() => {
            setRegistering(!registering);
            setError(null);
            setPassword('');
            setNeedTotp(false);
          }}>{registering ? 'Back to sign in' : 'Create an account'}</button>}

          {!superadmin && <><div className="mt-5 flex items-center gap-2 text-2xs text-faint">
            <div className="h-px flex-1 bg-line" />
            <span>or</span>
            <div className="h-px flex-1 bg-line" />
          </div>

          <button
            onClick={() => navigate('/docs')}
            className="mt-4 flex w-full items-center justify-center gap-1.5 rounded-lg border border-line py-2 text-xs text-muted hover:bg-elevated hover:text-ink"
          >
            Explore the demo without signing in
          </button></>}

          <p className="mt-6 text-center text-2xs text-faint">
            Forgot your password? Ask an admin to run <code className="rounded bg-elevated px-1">node scripts/reset-password.mjs</code>.
          </p>
        </div>
      </div>
    </div>
  );
}
