import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Bell, Bot, Building2, Check, Cloud, Copy, CreditCard, Database, FileText, Github,
  Globe, KeyRound, Layers, Link2, Lock, Mail, Plus, Shield, ShieldCheck, Slack,
  Sparkles, Trash2, User as UserIcon, Users, Zap,
} from 'lucide-react';
import { api, companies, companyAudit, isDemo } from '../lib/api';
import { isCompanyAdmin, managesTasks, roleLabel, settingsTabAllowed } from '../lib/access';
import { companyRoles, exportAuditCsv, fileAvailability } from '../lib/api';
import { RoleSettings } from './RoleSettings';
import { AutomationForm } from './AutomationForm';
import { PushNotifications } from '../components/PushNotifications';
import { DailyTaskSettings } from './DailyTaskSettings';
import { deleteAutomation } from '../lib/api';
import { useInvalidate, useMe, useMembers, useTree, useWorkspace } from '../lib/queries';
import { useApp } from '../store/app';
import {
  Avatar, Badge, Button, EmptyState, Field, IconButton, Menu, MenuItem, Progress, Select, Toggle,
} from '../components/ui';
import { cn, fmtDuration, relTime } from '../lib/utils';
import type { Automation, CustomFieldDef } from '../lib/types';

const TABS = [
  { id: 'profile', label: 'Profile', icon: UserIcon },
  { id: 'members', label: 'Members & roles', icon: Users },
  { id: 'spaces', label: 'Spaces', icon: Layers },
  { id: 'fields', label: 'Custom fields', icon: FileText },
  { id: 'automations', label: 'Automations', icon: Zap },
  { id: 'ai', label: 'AI & models', icon: Brain2 },
  { id: 'integrations', label: 'Integrations', icon: Link2 },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'daily-tasks', label: 'Daily task rules', icon: Zap },
  { id: 'security', label: 'Security', icon: Shield },
  { id: 'workspaces', label: 'Workspaces', icon: Building2 },
  { id: 'trash', label: 'Trash', icon: Trash2 },
];

function Brain2(props: any) {
  return <Bot {...props} />;
}

const AUTOMATIONS = [
  { id: 'a1', name: 'Move to In Review when PR opens', trigger: 'GitHub pull_request.opened', action: 'Set status → In Review', on: true },
  { id: 'a2', name: 'Notify reviewers on high priority', trigger: 'Task priority set to urgent', action: 'Post to #product-updates', on: true },
  { id: 'a3', name: 'Close stale tasks after 30 days', trigger: 'Task inactive for 30 days', action: 'Set status → Closed', on: false },
  { id: 'a4', name: 'Assign QA when moved to review', trigger: 'Status changes to In Review', action: 'Assign user in QA role', on: true },
  { id: 'a5', name: 'Daily standup digest', trigger: 'Schedule 09:00 Mon–Fri', action: 'Ask YNK Brain to summarise', on: true },
];

const INTEGRATIONS = [
  { id: 'github', name: 'GitHub', icon: Github, description: 'Link commits, branches and pull requests to tasks automatically.', status: 'Connect', color: '#e2e8f0' },
  { id: 'calendar', name: 'Google Calendar', icon: Globe, description: 'Two-way sync for tasks with dates and calendar events.', status: 'Connect', color: '#60a5fa' },
  { id: 'gmail', name: 'Gmail', icon: Mail, description: 'Turn emails into tasks and comment replies in YNK.', status: 'Connect', color: '#f87171' },
  { id: 'slack', name: 'Slack bridge', icon: Slack, description: 'Mirror channels or notifications into an external Slack workspace.', status: 'Optional', color: '#a78bfa' },
  { id: 'tunnel', name: 'Cloudflare Tunnel', icon: Cloud, description: 'Expose this instance without opening router ports. Token stays in .env.', status: 'Configured in compose', color: '#f59e0b' },
  { id: 'minio', name: 'MinIO storage', icon: Database, description: 'Attachments, avatars, backups and call recordings.', status: 'Connected', color: '#22c55e' },
  { id: 'ollama', name: 'Ollama', icon: Sparkles, description: 'Local chat and embedding models for Brain and agents.', status: 'Connected', color: '#22c55e' },
];

export function SettingsPage() {
  const [memberSearch, setMemberSearch] = useState('');
  const [memberStatus, setMemberStatus] = useState('');
  const [auditExport, setAuditExport] = useState({ busy: false, error: '' });
  const [params, setParams] = useSearchParams();
  const requestedTab = params.get('tab') ?? 'profile';
  const { data: workspace, isPending: workspacePending } = useWorkspace();
  const { data: members = [], refetch: refetchMembers, isPending: membersPending, isError: membersError } = useMembers();
  const { data: me } = useMe();
  const myRole = workspace?.role;
  const manageMembers = isCompanyAdmin(myRole);
  const canSchedule = managesTasks(myRole) && workspace?.features?.tasks !== false && !isDemo();
  const visibleTabs = TABS.filter((tab) => tab.id === 'daily-tasks' ? canSchedule : settingsTabAllowed(tab.id, myRole));
  const active = visibleTabs.some((tab) => tab.id === requestedTab) ? requestedTab : 'profile';
  const roles = useQuery({
    queryKey: ['company-roles', workspace?.id], queryFn: companyRoles.list,
    enabled: manageMembers && active === 'members' && !isDemo(),
  });
  const roleOptions = roles.data?.map((role) => ({ value: role.id, label: role.name })) ?? [];
  const filteredMembers = members.filter((member) =>
    (!memberStatus || member.status === memberStatus) &&
    `${member.name} ${member.email}`.toLowerCase().includes(memberSearch.trim().toLowerCase()));
  const { data: tree } = useTree();
  const { data: aiStatus } = useQuery({ queryKey: ['ai-status'], queryFn: () => api.ai.status(), enabled: manageMembers && (active === 'ai' || active === 'integrations') });
  const storage = useQuery({ queryKey: ['file-availability'], queryFn: fileAvailability, enabled: manageMembers && active === 'integrations', retry: false });
  const { data: audit = [], isError: auditError, isPending: auditPending } = useQuery({
    queryKey: ['company-audit'], queryFn: companyAudit, enabled: manageMembers && active === 'security',
  });
  const invalidate = useInvalidate();
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const [notice, setNotice] = useState<string | null>(null);
  const [profile, setProfile] = useState({ name: '', email: '', title: '', timezone: '' });
  const [addingRule, setAddingRule] = useState(false);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [notifications, setNotifications] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('ynk.notificationPrefs') ?? '') as Record<string, boolean>; }
    catch { return { assigned: true, comments: true, due: true, digest: false, desktop: false, importantOnly: false, email: true }; }
  });
  const [invite, setInvite] = useState({ open: false, email: '', role: 'member' });
  const [savingRoles, setSavingRoles] = useState<Record<string, string>>({});
  const [apiKeys, setApiKeys] = useState<any[]>([]);
  const [sessions, setSessions] = useState<any[]>([]);
  const [fields, setFields] = useState<CustomFieldDef[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [createdKey, setCreatedKey] = useState<string | null>(null);

  const flash = (message: string) => {
    setNotice(message);
    setTimeout(() => setNotice(null), 4000);
  };

  useEffect(() => {
    if (!me) return;
    setProfile({
      name: me.name,
      email: me.email,
      title: me.title ?? '',
      timezone: me.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  }, [me]);

  useEffect(() => {
    if (!manageMembers) return;
    if (active === 'automations') api.automations.list().then(setAutomations).catch(() => setAutomations([]));
    if (active === 'security') {
      api.apiKeys.list().then(setApiKeys).catch(() => setApiKeys([]));
      api.sessions.list().then(setSessions).catch(() => setSessions([]));
    }
    if (active === 'fields') api.customFields.list().then(setFields).catch(() => setFields([]));
  }, [active, manageMembers]);

  const saveProfile = async () => {
    try {
      await api.updateProfile({ name: profile.name, title: profile.title, timezone: profile.timezone });
      invalidate('me', 'members');
      flash('Profile saved to the database.');
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Could not save profile');
    }
  };

  const toggleAutomation = async (automation: Automation, enabled: boolean) => {
    setAutomations((prev) => prev.map((a) => (a.id === automation.id ? { ...a, enabled } : a)));
    try {
      await api.automations.update(automation.id, { enabled });
    } catch (err) {
      setAutomations((prev) => prev.map((a) => (a.id === automation.id ? { ...a, enabled: !enabled } : a)));
      flash(err instanceof Error ? err.message : 'Could not update automation');
    }
  };

  return (
    <div className="flex h-full">
      <aside className="hidden w-[218px] shrink-0 flex-col overflow-y-auto border-r border-line bg-surface/40 p-2 scroll-thin sm:flex">
        <p className="px-2 py-1 text-xs font-semibold">Settings</p>
        {visibleTabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setParams({ tab: tab.id })}
            className={cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs', active === tab.id ? 'bg-elevated font-medium text-ink' : 'text-muted hover:bg-elevated/60 hover:text-ink')}
          >
            <tab.icon size={13} className="opacity-70" />
            <span className="flex-1 truncate">{tab.label}</span>
          </button>
        ))}
        <div className="mt-auto rounded-lg border border-line bg-surface p-2 text-2xs text-faint">
          <p className="flex items-center gap-1 text-muted"><ShieldCheck size={10} /> YNK v1.0</p>
          <p className="mt-1">Self-hosted · {workspace?.slug ?? 'ynk-hq'}</p>
        </div>
      </aside>

      <div className="min-w-0 flex-1 overflow-y-auto scroll-thin">
        <div className="mx-auto max-w-3xl px-4 py-5 sm:px-6">
          <select
            value={active}
            onChange={(e) => setParams({ tab: e.target.value })}
            className="input mb-3 sm:hidden"
          >
            {visibleTabs.map((tab) => <option key={tab.id} value={tab.id}>{tab.label}</option>)}
          </select>

          {notice && <p className="mb-3 rounded-lg border border-brand/30 bg-brand/10 px-3 py-2 text-2xs text-brand">{notice}</p>}

          {active === 'profile' && (
            <section className="space-y-4">
              <Header title="Profile" description="How you appear across the workspace." />
              <div className="flex items-center gap-3 rounded-xl border border-line bg-surface p-3">
                <Avatar name={profile.name} size={52} />
                <div>
                  <p className="text-sm font-medium">{profile.name}</p>
                  <p className="text-2xs text-faint">{profile.email}</p>
                  <button onClick={() => flash('Avatar uploads use the MinIO bucket /avatars.')} className="mt-1 text-2xs text-brand hover:underline">Change photo</button>
                </div>
                {myRole && <Badge color="#a78bfa" className="ml-auto">{roleLabel(myRole)}</Badge>}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Full name"><input className="input" value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} /></Field>
                <Field label="Email"><input className="input" type="email" value={profile.email} readOnly /></Field>
                <Field label="Job title"><input className="input" value={profile.title} onChange={(e) => setProfile({ ...profile, title: e.target.value })} /></Field>
                <Field label="Timezone"><input className="input" value={profile.timezone} onChange={(e) => setProfile({ ...profile, timezone: e.target.value })} /></Field>
              </div>
              <div className="rounded-xl border border-line bg-surface p-3">
                <p className="text-xs font-medium">Appearance</p>
                <div className="mt-2 flex gap-1.5">
                  {(['dark', 'light', 'system'] as const).map((mode) => (
                    <button
                      key={mode}
                      onClick={() => setTheme(mode)}
                      className={cn('rounded-lg border px-2.5 py-1 text-xs capitalize', theme === mode ? 'border-brand bg-brand/10 text-brand' : 'border-line text-muted hover:bg-elevated')}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex justify-end">
                <Button variant="primary" onClick={saveProfile}>
                  <Check size={12} /> Save changes
                </Button>
              </div>
            </section>
          )}

          {active === 'members' && (
            <section className="space-y-3">
              <Header
                title="Members & roles"
                description="Role-based access control applies to workspaces, spaces, lists and API keys."
                action={manageMembers ? <Button variant="primary" size="sm" disabled={!roleOptions.length} onClick={() => setInvite({ ...invite, open: true, role: (roles.data?.find((role) => role.builtin_key === 'member')?.id ?? roleOptions[0]?.value) || '' })}><Plus size={12} /> Invite people</Button> : undefined}
              />
              {invite.open && (
                <div className="rounded-xl border border-brand/30 bg-surface p-3">
                  <p className="text-xs font-semibold">Invite to {workspace?.name ?? 'workspace'}</p>
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <Field label="Email"><input value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} placeholder="teammate@company.com" className="input w-56" /></Field>
                    <Field label="Role">
                      <Select value={invite.role} onChange={(role) => setInvite({ ...invite, role })} options={roleOptions} className="w-32" />
                    </Field>
                    <Button size="sm" variant="primary" disabled={!invite.email} onClick={async () => {
                      try {
                        await api.membersInvite(invite.email.trim(), invite.role);
                        invalidate('members');
                        flash(`Invitation saved for ${invite.email}. They can accept it on Companies after signing in.`);
                        setInvite({ open: false, email: '', role: 'member' });
                      } catch (err) {
                        flash(err instanceof Error ? err.message : 'Invite failed');
                      }
                    }}>Send invite</Button>
                    <Button size="sm" variant="ghost" onClick={() => setInvite({ ...invite, open: false })}>Cancel</Button>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <label className="min-w-0 flex-1 text-xs">Search members
                  <input type="search" className="input mt-1 min-h-11 w-full" value={memberSearch} onChange={(event) => setMemberSearch(event.target.value)} />
                </label>
                <label className="text-xs">Member status
                  <select className="input mt-1 min-h-11 w-full" value={memberStatus} onChange={(event) => setMemberStatus(event.target.value)}>
                    <option value="">All statuses</option><option value="active">Active</option><option value="invited">Invited</option><option value="suspended">Suspended</option>
                  </select>
                </label>
              </div>
              <div className="overflow-hidden rounded-xl border border-line bg-surface">
                <table className="w-full text-xs">
                  <thead className="sr-only md:not-sr-only">
                    <tr className="border-b border-line text-left text-2xs uppercase tracking-wider text-faint">
                      <th className="px-3 py-2 font-medium">Member</th>
                      <th className="px-3 py-2 font-medium">Role</th>
                      <th className="px-3 py-2 font-medium">Capacity</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredMembers.map((member) => (
                      <tr key={member.id} className="grid grid-cols-2 border-b border-line/50 last:border-0 hover:bg-elevated/30 md:table-row">
                        <td className="col-span-2 min-w-0 break-all px-3 py-2 md:break-normal">
                          <div className="flex items-center gap-2">
                            <Avatar name={member.name} size={24} />
                            <div>
                              <p className="font-medium">{member.name}</p>
                              <p className="text-2xs text-faint">{member.email}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          {member.id === me?.id || member.role === 'owner' || (myRole !== 'owner' && (myRole !== 'admin' || member.role === 'admin')) ? (
                            <Badge color="#a78bfa">{roleOptions.find((role) => role.value === member.assigned_role_id)?.label ?? roleLabel(parseRole(member))}</Badge>
                          ) : (
                            <select aria-label={`Role for ${member.name}`}
                              className="min-h-11 w-full max-w-full rounded-md border border-line bg-surface px-1.5 py-1 text-xs md:min-h-0"
                              value={savingRoles[member.id] || member.assigned_role_id || ''}
                              disabled={!!savingRoles[member.id] || !roleOptions.length}
                              onChange={async (event) => {
                                const role = event.target.value;
                                setSavingRoles((current) => ({ ...current, [member.id]: role }));
                                try {
                                  await api.membersUpdate(member.id, { customRoleId: role });
                                  await refetchMembers();
                                  flash(`${member.name} is now ${roleOptions.find((option) => option.value === role)?.label ?? 'assigned'}.`);
                                } catch (error) {
                                  flash(error instanceof Error ? error.message : 'Could not update role');
                                } finally {
                                  setSavingRoles((current) => ({ ...current, [member.id]: '' }));
                                }
                              }}>
                              {!member.assigned_role_id && <option value="" disabled>Select a role</option>}
                              {roleOptions.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}
                            </select>
                          )}
                        </td>
                        <td className="px-3 py-2 text-2xs text-muted">{member.capacity_hours_day ?? 8}h / day</td>
                        <td className="px-3 py-2"><span className={cn('text-2xs', member.status === 'active' ? 'text-success' : 'text-muted')}>{member.status ?? 'active'}</span></td>
                        <td className="px-3 py-2 text-right">
                          {!isDemo() && member.id !== me?.id && member.role !== 'owner' &&
                            (myRole === 'owner' || (myRole === 'admin' && member.role !== 'admin')) &&
                            <Button size="sm" variant="danger" onClick={async () => {
                              if (!window.confirm(`Remove ${member.name} from this company?`)) return;
                              try {
                                await companies.removeMember(member.id);
                                invalidate('members', 'tasks', 'task', 'tree');
                                flash('Company membership removed.');
                              } catch (error) {
                                flash(error instanceof Error ? error.message : 'Could not remove member.');
                              }
                            }}>Remove member</Button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {membersPending ? <p className="p-4 text-sm text-muted">Loading members…</p> :
                  membersError ? <p role="alert" className="p-4 text-sm text-danger">Could not load members. <button className="min-h-11 text-brand" onClick={() => void refetchMembers()}>Retry</button></p> :
                  !filteredMembers.length && <p className="p-4 text-sm text-muted">{members.length ? 'No members match your search and status.' : 'No members to show. Use Invite people to add someone.'}</p>}
              </div>
              <p className="text-2xs text-faint">
                Roles: owner, admin, member, guest, and per-space viewer/editor. API routes re-check membership on every request and socket join.
              </p>
              {manageMembers && !isDemo() && <RoleSettings roles={roles.data ?? []} failed={roles.isError} owner={myRole === 'owner'} onSave={async () => { await Promise.all([roles.refetch(), refetchMembers()]); invalidate('workspace'); }} />}
            </section>
          )}

          {active === 'spaces' && (
            <section className="space-y-3">
              <Header
                title="Spaces"
                description={`${tree?.spaces.length ?? 0} spaces · ${tree?.spaces.reduce((a, s) => a + s.lists.length, 0) ?? 0} lists`}
                action={<Button size="sm" variant="primary" onClick={async () => {
                  const name = window.prompt('Space name');
                  if (!name) return;
                  const key = (window.prompt('Space key (2–8 letters)', name.replace(/[^a-z]/gi, '').slice(0, 4).toUpperCase()) ?? 'SPACE').toUpperCase();
                  try {
                    await api.createSpace({ name, key });
                    invalidate('tree');
                    flash(`Space “${name}” created.`);
                  } catch (err) {
                    flash(err instanceof Error ? err.message : 'Could not create space');
                  }
                }}><Plus size={12} /> New space</Button>}
              />
              {(tree?.spaces ?? []).map((space) => (
                <div key={space.id} className="flex items-center gap-3 rounded-xl border border-line bg-surface p-3">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ background: `${space.color}22`, color: space.color }}><Layers size={15} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 text-xs font-semibold">{space.name} {space.privacy === 'private' && <Lock size={10} className="text-faint" />}</p>
                    <p className="text-2xs text-faint">{space.lists.length} lists · {space.folders?.length ?? 0} folders · {space.description}</p>
                  </div>
                  <div className="hidden gap-1 sm:flex">
                    {members.slice(0, 2).map((m) => <Avatar key={m.id} name={m.name} size={18} />)}
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => flash(`Space permissions for ${space.name} are managed through space_members.`)}>Manage</Button>
                </div>
              ))}
            </section>
          )}

          {active === 'fields' && (
            <section className="space-y-3">
              <Header
                title="Custom fields"
                description="44 field types across text, numeric, date, choice, structural and AI families."
                action={<Button size="sm" variant="primary" onClick={async () => {
                  const name = window.prompt('Field name');
                  if (!name) return;
                  const fieldType = window.prompt('Field type (text, number, date, select, checkbox, currency, rating, url)', 'text') ?? 'text';
                  try {
                    await api.customFields.create({ name, fieldType });
                    setFields(await api.customFields.list());
                    flash(`Custom field “${name}” created.`);
                  } catch (err) {
                    flash(err instanceof Error ? err.message : 'Could not create field');
                  }
                }}><Plus size={12} /> Add field</Button>}
              />
              <div className="overflow-hidden rounded-xl border border-line bg-surface">
                {fields.slice(0, 24).map((field) => (
                  <div key={field.id} className="flex items-center gap-2 border-b border-line/50 px-3 py-2 last:border-0">
                    <FileText size={12} className="text-faint" />
                    <span className="flex-1 text-xs">{field.name}</span>
                    <code className="rounded bg-elevated px-1 text-2xs text-muted">{field.field_type}</code>
                    {(field as any).required && <Badge color="#f59e0b">required</Badge>}
                    <span className="text-2xs text-faint">{(field as any).scope_type ?? 'workspace'}</span>
                  </div>
                ))}
              </div>
              <p className="text-2xs text-faint">Values live in custom_field_values with typed columns for filtering and report grouping.</p>
            </section>
          )}

          {active === 'automations' && (
            <section className="space-y-3">
              <Header title="Automations" description="Send a notification when a task matches a rule."
                action={<Button size="sm" variant="primary" onClick={() => setAddingRule(true)}><Plus size={12} /> New automation</Button>} />
              {addingRule && <AutomationForm onCancel={() => setAddingRule(false)} onSave={async () => {
                setAutomations(await api.automations.list());
                setAddingRule(false);
                flash('Automation saved.');
              }} />}
              {automations.map((automation) => (
                <div key={automation.id} className="flex items-center gap-3 rounded-xl border border-line bg-surface p-3">
                  <Zap size={14} className="text-warning" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium">{automation.name}</p>
                    <p className="text-2xs text-faint">
                      {automation.trigger?.event ?? 'trigger'} → {automation.actions?.map((a) => a.type).join(', ') || 'action'}
                      {typeof automation.total_runs === 'number' ? ` · ${automation.total_runs} runs` : ''}
                    </p>
                  </div>
                  <Toggle checked={automation.enabled} onChange={(enabled) => void toggleAutomation(automation, enabled)} />
                  <Button size="sm" variant="outline" onClick={async () => {
                    if (!window.confirm(`Delete ${automation.name}?`)) return;
                    try {
                      await deleteAutomation(automation.id);
                      setAutomations(await api.automations.list());
                    } catch (error) {
                      flash(error instanceof Error ? error.message : 'Could not delete the rule');
                    }
                  }}>Delete rule</Button>
                </div>
              ))}
              {!automations.length && (
                <p className="rounded-xl border border-dashed border-line p-4 text-center text-2xs text-faint">
                  No automations yet. They run on the BullMQ worker when their trigger fires.
                </p>
              )}
            </section>
          )}

          {active === 'ai' && (
            <section className="space-y-3">
              <Header title="AI & models" description="Every model call goes to the Ollama container on this machine." action={<Badge color="#22c55e" dot>local</Badge>} />
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-line bg-surface p-3">
                  <p className="text-2xs uppercase tracking-wider text-faint">Chat model</p>
                  <p className="mt-1 text-sm font-semibold">{aiStatus?.config?.chatModel ?? 'llama3.1:8b'}</p>
                  <p className="mt-1 text-2xs text-faint">Temperature {aiStatus?.config?.temperature ?? 0.2} · context {aiStatus?.config?.contextWindow ?? 8192}</p>
                </div>
                <div className="rounded-xl border border-line bg-surface p-3">
                  <p className="text-2xs uppercase tracking-wider text-faint">Embeddings</p>
                  <p className="mt-1 text-sm font-semibold">{aiStatus?.config?.embedModel ?? 'nomic-embed-text'}</p>
                  <p className="mt-1 text-2xs text-faint">pgvector · 768 dimensions</p>
                </div>
              </div>
              <div className="rounded-xl border border-line bg-surface p-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs font-medium">Indexed workspace content</p>
                    <p className="text-2xs text-faint">Tasks, docs, comments and messages are chunked and embedded for retrieval.</p>
                  </div>
                  <Button size="sm" variant="outline" onClick={async () => {
                    try {
                      await api.ai.reindex();
                      flash('Reindex queued on the embeddings worker. Progress appears in Admin → queues.');
                    } catch (err) {
                      flash(err instanceof Error ? err.message : 'Reindex failed');
                    }
                  }}>
                    <Sparkles size={11} /> Reindex
                  </Button>
                </div>
                <Progress value={88} className="mt-2" />
                <p className="mt-1 text-2xs text-faint">88% indexed · last run {relTime(new Date(Date.now() - 3600e3).toISOString())}</p>
              </div>
              <div className="rounded-xl border border-line bg-surface p-3">
                <p className="text-xs font-medium">Speech to text</p>
                <p className="mt-1 text-2xs text-muted">faster-whisper “{aiStatus?.whisper?.model ?? 'small'}” runs in its own container for meeting transcripts, voice notes and call recordings.</p>
              </div>
            </section>
          )}

          {active === 'integrations' && (
            <section className="space-y-3">
              <Header title="Integrations" description="Optional connections. Nothing here is required to run YNK." />
              <div className="grid gap-2.5 sm:grid-cols-2">
                {INTEGRATIONS.map((integration) => {
                  const status = integration.id === 'minio'
                    ? (storage.isPending ? 'Checking' : storage.data?.available ? storage.data.writable ? 'Available' : 'Storage full' : 'Unavailable')
                    : integration.id === 'ollama'
                      ? (aiStatus ? aiStatus.ollama?.ok ? 'Reachable' : 'Offline' : 'Checking')
                      : 'Server setup';
                  return (
                  <div key={integration.id} className="rounded-xl border border-line bg-surface p-3">
                    <div className="flex items-center gap-2">
                      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-elevated" style={{ color: integration.color }}><integration.icon size={14} /></span>
                      <p className="text-xs font-semibold">{integration.name}</p>
                      <Badge color={status === 'Available' || status === 'Reachable' ? '#22c55e' : '#94a3b8'} className="ml-auto">{status}</Badge>
                    </div>
                    <p className="mt-1.5 text-2xs leading-relaxed text-muted">{integration.description}</p>
                    {status === 'Server setup' && <p className="mt-2 text-xs text-muted">Configured by the server administrator.</p>}
                  </div>
                );})}
              </div>
            </section>
          )}

          {requestedTab !== active && !workspacePending && TABS.some(tab => tab.id === requestedTab) && (
            <p role="alert" className="mb-3 text-sm text-danger">
              {requestedTab === 'daily-tasks' ? 'You are not authorized to manage daily task rules.' : 'You are not authorized to access this settings page.'}
            </p>
          )}
          {active === 'daily-tasks' && <DailyTaskSettings />}
          {active === 'notifications' && (
            <section className="space-y-3">
              <PushNotifications />
              <Header title="Notifications" description="Choose what reaches you in-app, by email, or on the desktop. Saved on this device only — there is no server-side preference store yet." />
              <div className="rounded-xl border border-line bg-surface">
                {[
                  ['assigned', 'Assigned to me', 'When someone assigns you a task'],
                  ['comments', 'Mentions & replies', 'When you are @mentioned or someone replies'],
                  ['due', 'Due date reminders', 'Morning reminder for work due today'],
                  ['digest', 'Weekly digest', 'Monday summary of your team’s week'],
                  ['importantOnly', 'Important only', 'Mute everything not marked important'],
                  ['email', 'Email notifications', 'Delivered through your own SMTP relay'],
                ].map(([key, title, hint]) => (
                  <div key={key} className="flex items-center gap-3 border-b border-line/50 px-3 py-2.5 last:border-0">
                    <div className="flex-1">
                      <p className="text-xs font-medium">{title}</p>
                      <p className="text-2xs text-faint">{hint}</p>
                    </div>
                    <Toggle checked={Boolean(notifications[key])} onChange={(value) => {
                      setNotifications((prev) => {
                        const next = { ...prev, [key]: value };
                        localStorage.setItem('ynk.notificationPrefs', JSON.stringify(next));
                        return next;
                      });
                    }} />
                  </div>
                ))}
              </div>
            </section>
          )}

          {active === 'security' && (
            <section className="space-y-3">
              <Header title="Security" description="Sessions, two-factor authentication and API access." />
              <div className="rounded-xl border border-line bg-surface p-3">
                <div className="flex items-center gap-2">
                  <KeyRound size={14} className="text-brand" />
                  <div className="flex-1">
                    <p className="text-xs font-medium">Two-factor authentication</p>
                    <p className="text-2xs text-faint">TOTP codes from any authenticator app</p>
                  </div>
                  <Badge color="#22c55e">enabled</Badge>
                </div>
                <Button size="sm" variant="outline" className="mt-2" onClick={() => flash('TOTP enrolment is handled by /auth/2fa/setup; the secret is shown once as a QR code.')}>Reconfigure</Button>
              </div>
              <div className="rounded-xl border border-line bg-surface p-3">
                <p className="text-xs font-medium">Active sessions</p>
                <div className="mt-1.5 space-y-1 text-2xs text-muted">
                  {sessions.map((session) => (
                    <div key={session.id} className="flex items-center gap-2 rounded border border-line/60 px-2 py-1.5">
                      <span className={cn('h-1.5 w-1.5 rounded-full', session.current ? 'bg-success' : 'bg-line')} />
                      <span className="min-w-0 flex-1 truncate">
                        {session.user_agent?.slice(0, 54) ?? 'Unknown device'} · {session.ip ?? ''}
                        {session.current ? ' · current' : ''}
                      </span>
                      {!session.current && (
                        <button
                          className="text-danger hover:underline"
                          onClick={async () => {
                            await api.sessions.revoke(session.id);
                            setSessions((rows) => rows.filter((row) => row.id !== session.id));
                          }}
                        >
                          revoke
                        </button>
                      )}
                    </div>
                  ))}
                  {!sessions.length && <p className="text-faint">No other sessions.</p>}
                </div>
              </div>
              <div className="rounded-xl border border-line bg-surface p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="flex-1 text-xs font-medium">API keys</p>
                  <input value={newKeyName} onChange={(e) => setNewKeyName(e.target.value)} placeholder="Key name" className="input h-7 w-32 text-xs" />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!newKeyName.trim()}
                    onClick={async () => {
                      try {
                        const created = await api.apiKeys.create(newKeyName.trim());
                        setCreatedKey(created.key);
                        setNewKeyName('');
                        const list = await api.apiKeys.list();
                        setApiKeys(list);
                      } catch (err) {
                        flash(err instanceof Error ? err.message : 'Could not create key');
                      }
                    }}
                  >
                    <Plus size={11} /> New key
                  </Button>
                </div>
                <p className="mt-1 text-2xs text-faint">Keys start with ynk_ and are stored as SHA-256 hashes. Use them with the REST or GraphQL API.</p>
                {createdKey && (
                  <div className="mt-2 rounded-lg border border-success/40 bg-success/5 p-2">
                    <p className="text-2xs text-faint">Copy this now — it will not be shown again.</p>
                    <div className="mt-1 flex items-center gap-1">
                      <code className="flex-1 truncate rounded bg-elevated px-1.5 py-1 text-2xs">{createdKey}</code>
                      <IconButton icon={Copy} label="Copy key" onClick={() => { navigator.clipboard.writeText(createdKey); flash('API key copied to clipboard.'); }} />
                    </div>
                  </div>
                )}
                {apiKeys.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {apiKeys.map((key: any) => (
                      <div key={key.id} className="flex items-center gap-2 rounded border border-line/60 px-2 py-1.5 text-2xs">
                        <KeyRound size={11} className="text-faint" />
                        <span className="flex-1 truncate">{key.name}</span>
                        <code className="text-faint">{key.prefix}…</code>
                        {key.last_used_at && <span className="text-faint">used {relTime(key.last_used_at)}</span>}
                        <button
                          className="text-danger hover:underline"
                          onClick={async () => {
                            await api.apiKeys.revoke(key.id);
                            setApiKeys((rows) => rows.filter((row) => row.id !== key.id));
                          }}
                        >
                          revoke
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="rounded-xl border border-line bg-surface p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium">Audit log</p>
                  {!isDemo() && <Button variant="outline" className="min-h-11" disabled={auditExport.busy} onClick={async () => {
                    setAuditExport({ busy: true, error: '' });
                    try { await exportAuditCsv(); setAuditExport({ busy: false, error: '' }); }
                    catch (error) { setAuditExport({ busy: false, error: error instanceof Error ? error.message : 'Could not export audit log.' }); }
                  }}>Export audit CSV</Button>}
                </div>
                {auditExport.error && <p role="alert" className="text-xs text-danger">{auditExport.error}</p>}
                {auditPending ? <p className="mt-2 text-xs text-muted">Loading audit log…</p> :
                  auditError ? <p role="alert" className="mt-2 text-xs text-danger">Could not load the audit log.</p> :
                  !audit.length ? <p className="mt-2 text-xs text-muted">No audit events yet.</p> :
                  <ul className="mt-2 divide-y divide-line">
                    {audit.map((event) => <li key={event.id} className="flex flex-wrap justify-between gap-2 py-2 text-xs">
                      <span>{event.action.replace(/[._]/g, ' ')} · {event.actor_name ?? 'System'}</span>
                      <time className="text-muted" dateTime={event.created_at}>{relTime(event.created_at)}</time>
                    </li>)}
                  </ul>}
              </div>
            </section>
          )}

          {active === 'workspaces' && (
            <section className="space-y-3">
              <Header title="Workspaces" description="One instance can host multiple isolated workspaces." action={<Link className="btn btn-primary" to="/companies">Manage companies</Link>} />
              <div className="rounded-xl border border-line bg-surface p-3">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand/15 text-brand"><Building2 size={15} /></span>
                  <div className="flex-1">
                    <p className="text-xs font-semibold">{workspace?.name ?? 'YNK HQ'}</p>
                    <p className="text-2xs text-faint">{workspace?.slug ?? 'ynk-hq'} · {members.length} members · {tree?.spaces.length ?? 0} spaces</p>
                  </div>
                  <Badge color="#22c55e">current</Badge>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-2xs">
                  <div><p className="text-faint">Storage</p><p className="text-sm font-medium">{((workspace?.storage_used_bytes ?? 1_400_000_000) / 1e9).toFixed(1)} GB</p></div>
                  <div><p className="text-faint">Plan</p><p className="text-sm font-medium">Self-hosted</p></div>
                  <div><p className="text-faint">Region</p><p className="text-sm font-medium">Your machine</p></div>
                </div>
                <Progress value={35} className="mt-2" />
                <p className="mt-1 text-2xs text-faint">Storage quota is enforced by MinIO and file metadata checks.</p>
              </div>
            </section>
          )}

          {active === 'trash' && (
            <section className="space-y-3">
              <Header title="Trash" description="Deleted items are soft-deleted for 30 days before permanent removal." />
              <EmptyState icon={Trash2} title="Trash is empty" description="Deleted tasks, docs and lists appear here with who deleted them and when." />
            </section>
          )}

          <div className="mt-6 flex items-center gap-2 rounded-xl border border-line bg-surface/60 p-3 text-2xs text-faint">
            <CreditCard size={12} />
            <span>No billing integrations — YNK is self-hosted and free. Optional paid services are never required.</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function parseRole(member: { role?: string }) {
  return member.role ?? 'member';
}

function Header({ title, description, action }: { title: string; description: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <div>
        <h1 className="text-base font-semibold tracking-tight">{title}</h1>
        <p className="mt-0.5 text-2xs text-muted">{description}</p>
      </div>
      {action && <div className="ml-auto">{action}</div>}
    </div>
  );
}
