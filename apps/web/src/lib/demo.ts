import type {
  ActivityEvent, Channel, Comment, DashboardWidget, Doc, Folder, Goal, List, Message,
  NotificationItem, Space, Sprint, Status, Tag, Task, TreeResponse, User, ViewConfig,
  ViewType, WorkloadMember,
} from './types';
import { addDays, DAY } from './utils';

const now = new Date();
const iso = (d: Date | number) => new Date(d).toISOString();
const at = (days: number, hour = 17) => {
  const d = addDays(now, days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

export const demoUsers: User[] = [
  { id: 'u1', name: 'Maya Chen', email: 'maya@ynk.local', title: 'Head of Product', color: '#6366f1', capacity_hours_day: 8, role: 'admin' },
  { id: 'u2', name: 'Jonas Weber', email: 'jonas@ynk.local', title: 'Staff Engineer', color: '#22c55e', capacity_hours_day: 8, role: 'member' },
  { id: 'u3', name: 'Priya Nair', email: 'priya@ynk.local', title: 'Design Lead', color: '#ec4899', capacity_hours_day: 7, role: 'member' },
  { id: 'u4', name: 'Sam Okafor', email: 'sam@ynk.local', title: 'Growth Marketer', color: '#f59e0b', capacity_hours_day: 8, role: 'member' },
  { id: 'u5', name: 'Lena Fischer', email: 'lena@ynk.local', title: 'Engineering Manager', color: '#06b6d4', capacity_hours_day: 6, role: 'member' },
  { id: 'u6', name: 'Alex Rivera', email: 'alex@ynk.local', title: 'Customer Success', color: '#a78bfa', capacity_hours_day: 8, role: 'guest' },
];

const statusTemplate: Status[] = [
  { id: 'st1', name: 'Backlog', color: '#94a3b8', bucket: 'not_started', position: 0 },
  { id: 'st2', name: 'To Do', color: '#60a5fa', bucket: 'not_started', position: 1 },
  { id: 'st3', name: 'In Progress', color: '#f59e0b', bucket: 'active', position: 2 },
  { id: 'st4', name: 'In Review', color: '#a78bfa', bucket: 'active', position: 3 },
  { id: 'st5', name: 'Complete', color: '#22c55e', bucket: 'done', position: 4 },
  { id: 'st6', name: 'Closed', color: '#475569', bucket: 'closed', position: 5 },
];

const tags: Tag[] = [
  { id: 't1', name: 'launch', color: '#6366f1' },
  { id: 't2', name: 'design', color: '#ec4899' },
  { id: 't3', name: 'infra', color: '#22c55e' },
  { id: 't4', name: 'customer', color: '#f59e0b' },
  { id: 't5', name: 'ai', color: '#06b6d4' },
  { id: 't6', name: 'content', color: '#a78bfa' },
];

const customFieldDefs = [
  { id: 'f1', name: 'Effort', field_type: 'dropdown', config: { options: [
    { id: 'xs', label: 'XS', color: '#22c55e' }, { id: 's', label: 'S', color: '#84cc16' },
    { id: 'm', label: 'M', color: '#f59e0b' }, { id: 'l', label: 'L', color: '#ef4444' },
  ] }, position: 0 },
  { id: 'f2', name: 'Impact', field_type: 'rating', config: { max: 5 }, position: 1 },
  { id: 'f3', name: 'Budget', field_type: 'currency', config: { currency: 'USD' }, position: 2 },
  { id: 'f4', name: 'Progress', field_type: 'progress', config: {}, position: 3 },
  { id: 'f5', name: 'Customer', field_type: 'text', config: {}, position: 4 },
  { id: 'f6', name: 'Launch date', field_type: 'date', config: {}, position: 5 },
  { id: 'f7', name: 'Health score', field_type: 'formula', config: { formula: '{Impact} * 10 - {Budget} / 1000' }, position: 6 },
  { id: 'f8', name: 'AI summary', field_type: 'ai_summary', config: {}, position: 7 },
];

const makeList = (id: string, space_id: string, folder_id: string | null, name: string, icon: string): List => ({
  id, space_id, folder_id, name, icon, statuses: statusTemplate, open_tasks: 0, total_tasks: 0,
});

const folders: Folder[] = [
  { id: 'fd1', space_id: 'sp1', name: 'Q3 Launch', icon: 'rocket' },
  { id: 'fd2', space_id: 'sp2', name: 'Platform', icon: 'server' },
  { id: 'fd3', space_id: 'sp2', name: 'Mobile App', icon: 'smartphone' },
];

const lists: List[] = [
  makeList('l1', 'sp1', 'fd1', 'Launch checklist', 'list-checks'),
  makeList('l2', 'sp1', 'fd1', 'Copy & content', 'pen-line'),
  makeList('l3', 'sp1', null, 'Product backlog', 'inbox'),
  makeList('l4', 'sp2', 'fd2', 'Platform roadmap', 'map'),
  makeList('l5', 'sp2', 'fd2', 'Infrastructure', 'server'),
  makeList('l6', 'sp2', 'fd3', 'Mobile backlog', 'smartphone'),
  makeList('l7', 'sp3', null, 'Campaigns', 'megaphone'),
  makeList('l8', 'sp3', null, 'Content calendar', 'calendar'),
];

export const demoSpaces: Space[] = [
  {
    id: 'sp1', name: 'Product', key: 'PRD', icon: 'layers', color: '#6366f1', privacy: 'public',
    description: 'Discovery, roadmap and launch', folders: [folders[0]],
    lists: lists.filter((l) => l.space_id === 'sp1'),
  },
  {
    id: 'sp2', name: 'Engineering', key: 'ENG', icon: 'code', color: '#22c55e', privacy: 'public',
    description: 'Platform and infrastructure', folders: [folders[1], folders[2]],
    lists: lists.filter((l) => l.space_id === 'sp2'),
  },
  {
    id: 'sp3', name: 'Marketing', key: 'MKT', icon: 'megaphone', color: '#f59e0b', privacy: 'public',
    description: 'Campaigns, content and growth', folders: [],
    lists: lists.filter((l) => l.space_id === 'sp3'),
  },
];

interface TaskSeed {
  list: string; title: string; status: string; priority: string; assignee: string;
  due: number; start?: number; estimate?: number; points?: number; type?: string;
  tags?: string[]; effort?: string; impact?: number; budget?: number; customer?: string;
  location?: { lat: number; lng: number; address: string };
  description?: string; subtasks?: string[]; checklist?: string[];
}

const seeds: TaskSeed[] = [
  { list: 'l1', title: 'Finalise Q3 launch narrative', status: 'In Progress', priority: 'high', assignee: 'u1', due: 3, start: -2, estimate: 480, points: 5, type: 'milestone', tags: ['launch'], effort: 'm', impact: 5, budget: 42000, customer: 'Acme Corp', description: 'Lock the positioning, the three proof points and the launch headline. This drives the landing page, the announcement email and the sales deck.', checklist: ['Positioning approved', 'Proof points sourced', 'Narrative review with sales'] },
  { list: 'l1', title: 'Approve pricing page copy', status: 'In Review', priority: 'urgent', assignee: 'u3', due: 1, start: -1, estimate: 180, points: 3, tags: ['launch', 'content'], effort: 's', impact: 4, budget: 0, description: 'Final copy pass on pricing, including the enterprise tier description and the FAQ.' },
  { list: 'l1', title: 'Launch checklist sign-off', status: 'To Do', priority: 'high', assignee: 'u5', due: 6, start: 2, estimate: 240, points: 3, tags: ['launch'], effort: 'm', impact: 3, checklist: ['DNS + status page', 'Support macros', 'Rollback plan'] },
  { list: 'l1', title: 'Customer interview synthesis', status: 'Complete', priority: 'normal', assignee: 'u1', due: -2, start: -8, estimate: 300, points: 4, tags: ['customer'], effort: 'm', impact: 4, budget: 12000, customer: 'Northwind', description: 'Synthesise 12 interviews into the four jobs-to-be-done that shape the launch narrative.' },
  { list: 'l1', title: 'Press embargo briefing', status: 'Backlog', priority: 'low', assignee: 'u4', due: 12, estimate: 120, points: 2, tags: ['launch'], effort: 's', impact: 3 },
  { list: 'l2', title: 'Rewrite onboarding email sequence', status: 'In Progress', priority: 'normal', assignee: 'u4', due: 4, start: -3, estimate: 300, points: 3, tags: ['content'], effort: 's', impact: 4, budget: 8000 },
  { list: 'l2', title: 'Design new pricing table', status: 'To Do', priority: 'high', assignee: 'u3', due: 5, start: 1, estimate: 360, points: 4, tags: ['design', 'launch'], effort: 'm', impact: 5 },
  { list: 'l2', title: 'Homepage hero illustration', status: 'In Progress', priority: 'normal', assignee: 'u3', due: 8, estimate: 420, points: 3, tags: ['design'], effort: 'm', impact: 3 },
  { list: 'l2', title: 'Launch announcement email', status: 'To Do', priority: 'high', assignee: 'u4', due: 9, estimate: 180, points: 2, tags: ['content', 'launch'], effort: 's', impact: 4 },
  { list: 'l3', title: 'Customer feedback taxonomy', status: 'Backlog', priority: 'normal', assignee: 'u1', due: 20, estimate: 240, points: 3, tags: ['customer'], effort: 'm', impact: 3 },
  { list: 'l3', title: 'Explore usage-based pricing', status: 'Backlog', priority: 'low', assignee: 'u1', due: 30, estimate: 600, points: 5, tags: [], effort: 'l', impact: 4 },
  { list: 'l3', title: 'Reduce API p95 latency below 180ms', status: 'In Progress', priority: 'urgent', assignee: 'u2', due: 2, start: -4, estimate: 720, points: 8, type: 'initiative', tags: ['infra'], effort: 'l', impact: 5, budget: 98000, customer: 'Internal', description: 'Profile the hot path, add a Redis read cache for list views and prefetch workspace trees.' },
  { list: 'l4', title: 'Migrate attachments to MinIO lifecycle rules', status: 'To Do', priority: 'normal', assignee: 'u2', due: 9, estimate: 300, points: 3, tags: ['infra'], effort: 'm', impact: 3 },
  { list: 'l4', title: 'Add pgvector semantic search endpoint', status: 'In Progress', priority: 'high', assignee: 'u2', due: 7, start: -2, estimate: 600, points: 5, tags: ['infra', 'ai'], effort: 'l', impact: 5 },
  { list: 'l4', title: 'Audit log retention policy', status: 'Backlog', priority: 'low', assignee: 'u5', due: 20, estimate: 180, points: 2, tags: ['infra'], effort: 's', impact: 2 },
  { list: 'l4', title: 'Gantt critical path highlighting', status: 'In Progress', priority: 'high', assignee: 'u2', due: 3, start: -1, estimate: 360, points: 5, tags: ['launch'], effort: 'm', impact: 4 },
  { list: 'l4', title: 'Dependency cycle guard', status: 'Complete', priority: 'normal', assignee: 'u2', due: -3, start: -7, estimate: 240, points: 3, tags: ['infra'], effort: 's', impact: 3 },
  { list: 'l4', title: 'Baseline comparison view', status: 'To Do', priority: 'low', assignee: 'u5', due: 14, estimate: 300, points: 3, tags: [], effort: 'm', impact: 3 },
  { list: 'l5', title: 'Redis pub/sub reconnection hardening', status: 'In Review', priority: 'high', assignee: 'u5', due: 4, start: -2, estimate: 240, points: 3, tags: ['infra'], effort: 's', impact: 4 },
  { list: 'l5', title: 'Backup + restore drill', status: 'To Do', priority: 'urgent', assignee: 'u5', due: 2, estimate: 300, points: 4, tags: ['infra'], effort: 'm', impact: 5 },
  { list: 'l5', title: 'Prometheus metrics for BullMQ', status: 'Backlog', priority: 'normal', assignee: 'u2', due: 18, estimate: 240, points: 3, tags: ['infra'], effort: 'm', impact: 2 },
  { list: 'l6', title: 'Offline task cache for mobile', status: 'Backlog', priority: 'normal', assignee: 'u2', due: 24, estimate: 720, points: 8, tags: [], effort: 'l', impact: 3 },
  { list: 'l6', title: 'Push notification permissions', status: 'Backlog', priority: 'low', assignee: 'u3', due: 28, estimate: 180, points: 2, tags: ['design'], effort: 's', impact: 2 },
  { list: 'l6', title: 'Mobile board swipe gestures', status: 'In Progress', priority: 'normal', assignee: 'u3', due: 11, start: -1, estimate: 300, points: 3, tags: ['design'], effort: 'm', impact: 3 },
  { list: 'l7', title: 'Autumn campaign landing page', status: 'In Progress', priority: 'high', assignee: 'u4', due: 5, start: -5, estimate: 420, points: 4, tags: ['content', 'launch'], effort: 'm', impact: 4, budget: 22000, customer: 'Acme Corp', location: { lat: 52.52, lng: 13.405, address: 'Berlin, DE' } },
  { list: 'l7', title: 'Webinar: AI for project teams', status: 'To Do', priority: 'normal', assignee: 'u4', due: 10, start: 3, estimate: 240, points: 3, tags: ['ai'], effort: 'm', impact: 4, location: { lat: 51.5072, lng: -0.1276, address: 'London, UK' } },
  { list: 'l7', title: 'Partner co-marketing brief', status: 'In Review', priority: 'normal', assignee: 'u1', due: 2, start: -3, estimate: 180, points: 3, tags: ['content'], effort: 's', impact: 3, customer: 'Globex', location: { lat: 40.7128, lng: -74.006, address: 'New York, US' } },
  { list: 'l7', title: 'Paid search experiment', status: 'Active' === 'Active' ? 'In Progress' : 'To Do', priority: 'low', assignee: 'u4', due: 16, estimate: 180, points: 2, tags: [], effort: 's', impact: 2, location: { lat: 35.6762, lng: 139.6503, address: 'Tokyo, JP' } },
  { list: 'l8', title: 'October product newsletter', status: 'To Do', priority: 'normal', assignee: 'u4', due: 6, estimate: 120, points: 2, tags: ['content'], effort: 's', impact: 3 },
  { list: 'l8', title: 'Customer story: Northwind', status: 'In Progress', priority: 'low', assignee: 'u4', due: 8, start: -2, estimate: 240, points: 3, tags: ['content', 'customer'], effort: 'm', impact: 3, customer: 'Northwind', location: { lat: 48.8566, lng: 2.3522, address: 'Paris, FR' } },
  { list: 'l8', title: 'SEO refresh: templates hub', status: 'Backlog', priority: 'low', assignee: 'u4', due: 22, estimate: 360, points: 3, tags: ['content'], effort: 'm', impact: 2 },
  { list: 'l8', title: 'Case study video script', status: 'To Do', priority: 'normal', assignee: 'u3', due: 13, estimate: 180, points: 2, tags: ['content', 'design'], effort: 's', impact: 3 },
];

let idCounter = 1000;

export const demoTasks: Task[] = seeds.map((seed, index) => {
  idCounter += 1;
  const list = lists.find((l) => l.id === seed.list)!;
  const space = demoSpaces.find((s) => s.id === list.space_id)!;
  const status = statusTemplate.find((s) => s.name === seed.status) ?? statusTemplate[1];
  const assignee = demoUsers.find((u) => u.id === seed.assignee);
  const task: Task = {
    id: idCounter,
    custom_id: `${space.key}-${idCounter}`,
    title: seed.title,
    description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: seed.description ?? seed.title }] }] },
    description_text: seed.description ?? seed.title,
    status_id: status.id,
    status_name: status.name,
    status_color: status.color,
    status_bucket: status.bucket,
    priority: seed.priority,
    task_type: seed.type ?? (index % 9 === 0 ? 'milestone' : index % 11 === 0 ? 'bug' : 'task'),
    start_date: seed.start !== undefined ? at(seed.start, 9) : at(-1, 9),
    due_date: at(seed.due),
    time_estimate: seed.estimate ?? 240,
    sprint_points: seed.points ?? 2,
    primary_list_id: list.id,
    list_name: list.name,
    space_id: space.id,
    space_name: space.name,
    folder_id: list.folder_id ?? null,
    position: index * 1000,
    completed_at: status.bucket === 'done' || status.bucket === 'closed' ? at(-1, 12) : null,
    created_at: at(-20, 10),
    updated_at: at(-(index % 5), 15),
    assignees: assignee ? [{ user_id: assignee.id, user_id_dummy: true, name: assignee.name, email: assignee.email } as any] : [],
    tags: tags.filter((t) => seed.tags?.includes(t.name)),
    location: seed.location ?? (index % 6 === 0 ? { lat: 52.52, lng: 13.405, address: 'Berlin, DE' } : null),
    customValues: {
      f1: seed.effort ?? 'm',
      f2: seed.impact ?? 3,
      f3: seed.budget ?? 0,
      f4: status.bucket === 'done' ? 100 : status.bucket === 'active' ? 45 : 0,
      f5: seed.customer ?? null,
      f6: seed.due,
      f7: (seed.impact ?? 3) * 10 - (seed.budget ?? 0) / 1000,
    },
    subtasks: (seed.subtasks ?? []).map((title, i) => ({ id: 9000 + index * 10 + i, title })),
    checklist: seed.checklist
      ? { total: seed.checklist.length, resolved: Math.max(0, Math.floor(seed.checklist.length / 3)) }
      : null,
    checklists: seed.checklist
      ? [{
          id: `cl-${idCounter}`,
          title: 'Readiness',
          items: seed.checklist.map((content, i) => ({
            id: `ci-${idCounter}-${i}`, content, resolved: i < Math.floor(seed.checklist!.length / 3), position: i,
          })),
        }]
      : [],
    comments: [],
    time_tracked: (index % 4) * 1800,
    timeTracked: (index % 4) * 1800,
    commentCount: 0,
  };
  return task;
});

// Subtasks become real tasks, parented.
const subtaskTasks: Task[] = [];
let subId = 5000;
for (const parent of demoTasks) {
  if (!parent.subtasks?.length) continue;
  parent.subtasks = parent.subtasks.map((sub) => {
    subId += 1;
    const child: Task = {
      id: subId,
      custom_id: `${parent.custom_id}-${subId}`,
      title: sub.title,
      priority: 'normal',
      task_type: 'task',
      status_id: parent.status_id,
      status_name: parent.status_name,
      status_color: parent.status_color,
      status_bucket: parent.status_bucket,
      primary_list_id: parent.primary_list_id,
      list_name: parent.list_name,
      space_id: parent.space_id,
      folder_id: parent.folder_id,
      parent_task_id: parent.id,
      due_date: parent.due_date,
      assignees: parent.assignees,
      tags: [],
      customValues: {},
      subtasks: [],
      completed_at: null,
    };
    subtaskTasks.push(child);
    return { id: child.id, title: child.title, status_name: child.status_name, status_color: child.status_color };
  });
}
demoTasks.push(...subtaskTasks);

demoTasks[0].assignees.push({ user_id: 'u5', name: 'Lena Fischer', email: 'lena@ynk.local' } as any);
demoTasks[11].assignees.push({ user_id: 'u5', name: 'Lena Fischer', email: 'lena@ynk.local' } as any);
demoTasks[4].checklists = [{
  id: 'cl-4', title: 'Acceptance', items: [
    { id: 'ci-4-1', content: 'Legal review', resolved: true },
    { id: 'ci-4-2', content: 'Press list locked', resolved: false },
  ],
}];
demoTasks[4].checklist = { total: 2, resolved: 1 };

const commentsSeed: Array<[number, string, string]> = [
  [0, 'u3', 'Positioning is strong. I’d tighten the second paragraph — the benefit is buried.'],
  [0, 'u1', 'Agreed. Pushed a revision, please re-read the proof points.'],
  [1, 'u1', 'Pricing copy is approved from product side. Waiting on legal for the enterprise wording.'],
  [5, 'u4', 'Sequence now has 4 emails instead of 5. The activation email tested best.'],
  [11, 'u5', 'Caching cut p95 to 204ms. Next step is the workspace tree prefetch.'],
];

export const demoComments: Comment[] = commentsSeed.map(([taskIndex, authorId, text], i) => {
  const task = demoTasks[taskIndex];
  const author = demoUsers.find((u) => u.id === authorId)!;
  const comment: Comment = {
    id: `c${i + 1}`,
    entity_type: 'task',
    entity_id: String(task.id),
    author_id: authorId,
    author_name: author.name,
    body_text: text,
    resolved: i === 3,
    created_at: at(-(3 - (i % 3)), 11 + i),
    reactions: i === 0 ? [{ emoji: '👍', userId: 'u1' }, { emoji: '🎯', userId: 'u5' }] : [],
  };
  task.comments?.push(comment);
  task.commentCount = (task.commentCount ?? 0) + 1;
  return comment;
});
demoComments.push({
  id: 'c-assigned',
  entity_type: 'task',
  entity_id: String(demoTasks[1].id),
  author_id: 'u3',
  author_name: 'Priya Nair',
  body_text: 'Can you confirm the enterprise tier price before I lock the page?',
  resolved: false,
  assigned_to: 'u1',
  created_at: at(-1, 16),
  reactions: [],
});

export const demoDocs: Doc[] = [
  {
    id: 'd1', parent_doc_id: null, title: 'Product handbook', icon: 'book-open', is_wiki: true, verified: true,
    verify_expires_at: at(120), space_id: 'sp1', updated_at: at(-1),
    content_text: `How we build at YNK

Principles
• Ship small, learn fast.
• Every task has exactly one owner.
• Docs are the source of truth. Verified wikis power YNK Brain.

Rituals
• Monday planning, Thursday demo, Friday retro.
• Two-week sprints with a hard WIP limit of three per person.

Launch definition of done
1. Positioning approved by product and sales.
2. Pricing live with the enterprise tier.
3. Support macros and rollback plan in place.`,
  },
  {
    id: 'd2', parent_doc_id: 'd1', title: 'Launch runbook', icon: 'rocket', is_wiki: true, verified: true,
    verify_expires_at: at(45), space_id: 'sp1', updated_at: at(-3),
    content_text: `Launch day runbook

T-24h
• Freeze non-critical deploys.
• Send internal launch note in #general.

T-0
• Flip feature flag launch_v1 at 09:00 UTC.
• Publish announcement post and email.
• Watch error budget and p95 latency for 60 minutes.

Rollback
• Disable launch_v1, restore pricing table from the snapshot, post status update.`,
  },
  {
    id: 'd3', parent_doc_id: 'd1', title: 'Pricing FAQ', icon: 'circle-dollar-sign', space_id: 'sp1', updated_at: at(-6),
    content_text: `Pricing FAQ

Do you offer annual discounts? Yes — 2 months free on annual plans.
What counts as a seat? Any member who can edit tasks or docs. Guests and commenters are free.
Is self-hosting included? YNK is self-hosted by design. Enterprise adds SSO, audit retention and support SLAs.`,
  },
  {
    id: 'd4', parent_doc_id: null, title: 'Engineering standards', icon: 'code', is_wiki: true, verified: true,
    verify_expires_at: at(200), space_id: 'sp2', updated_at: at(-2),
    content_text: `Engineering standards

• TypeScript strict everywhere; no implicit any in new code.
• Every API route resolves workspace access before touching data.
• Background work runs in BullMQ with idempotent handlers.
• Migrations are forward-only and reviewed with the schema diff.`,
  },
  {
    id: 'd5', parent_doc_id: 'd4', title: 'Incident response', icon: 'siren', space_id: 'sp2', updated_at: at(-9),
    content_text: `Incident response

Sev1: customer-facing outage. Page on-call, open a war room in #incidents, update status page within 15 minutes.
Blameless postmortem within 48 hours, with one owned follow-up task per action.`,
  },
];

export const demoChannels: Channel[] = [
  { id: 'ch1', name: 'general', kind: 'channel', topic: 'Company-wide updates', unread: 2, member_count: 6, last_message: { body_text: 'Q3 launch is green ✅', created_at: at(0, 9), author: 'Maya Chen' } },
  { id: 'ch2', name: 'product', kind: 'channel', topic: 'Product discussion', unread: 0, member_count: 5, last_message: { body_text: 'Pushed the new pricing table designs.', created_at: at(0, 10), author: 'Priya Nair' } },
  { id: 'ch3', name: 'engineering', kind: 'channel', topic: 'Build, ship, learn', unread: 4, member_count: 4, last_message: { body_text: 'p95 is 204ms after the cache.', created_at: at(-1, 18), author: 'Jonas Weber' } },
  { id: 'ch4', name: 'design-review', kind: 'channel', topic: 'Critique and polish', unread: 0, member_count: 4, last_message: { body_text: 'Hero illustration v3 attached.', created_at: at(-2, 14), author: 'Priya Nair' } },
  { id: 'ch5', name: 'Maya Chen', kind: 'dm', unread: 1, member_count: 2, last_message: { body_text: 'Can you review the launch narrative?', created_at: at(-1, 16), author: 'Maya Chen' } },
  { id: 'ch6', name: 'Launch war room', kind: 'group_dm', unread: 0, member_count: 4, last_message: { body_text: 'Runbook is ready for review.', created_at: at(-3, 11), author: 'Lena Fischer' } },
];

export const demoMessages: Message[] = [
  { id: 'm1', channel_id: 'ch1', author_id: 'u1', author_name: 'Maya Chen', body_text: 'Morning all — Q3 launch is green. Two blockers left, both in the launch checklist.', created_at: at(-1, 9), reactions: [{ emoji: '🚀', userId: 'u2' }, { emoji: '🚀', userId: 'u3' }] },
  { id: 'm2', channel_id: 'ch1', author_id: 'u5', author_name: 'Lena Fischer', body_text: 'Infra is quiet and last night’s backup verified. I’ll run the restore drill tomorrow.', created_at: at(-1, 9), reactions: [{ emoji: '✅', userId: 'u1' }] },
  { id: 'm3', channel_id: 'ch1', author_id: 'u4', author_name: 'Sam Okafor', body_text: 'Announcement email is in review. Subject line test: “Your work OS, finally on your own hardware”.', created_at: at(0, 8), reactions: [] },
  { id: 'm4', channel_id: 'ch1', author_id: 'u1', author_name: 'Maya Chen', body_text: 'That subject line is strong. Ship it once pricing copy clears legal.', created_at: at(0, 9), reactions: [{ emoji: '💯', userId: 'u4' }], reply_count: 2 },
  { id: 'm5', channel_id: 'ch2', author_id: 'u3', author_name: 'Priya Nair', body_text: 'Pushed the new pricing table designs. The comparison view feels much calmer now.', created_at: at(0, 10), reactions: [{ emoji: '👀', userId: 'u1' }] },
  { id: 'm6', channel_id: 'ch2', author_id: 'u1', author_name: 'Maya Chen', body_text: 'Love it. Let’s use the launch narrative task for the headline decision.', created_at: at(0, 10), task_id: demoTasks[0].id, task_title: demoTasks[0].title, task_custom_id: demoTasks[0].custom_id, reactions: [] },
  { id: 'm7', channel_id: 'ch3', author_id: 'u2', author_name: 'Jonas Weber', body_text: 'p95 is 204ms after the Redis read cache. Next: prefetch the workspace tree on login.', created_at: at(-1, 18), reactions: [{ emoji: '🔥', userId: 'u5' }, { emoji: '🔥', userId: 'u1' }] },
  { id: 'm8', channel_id: 'ch3', author_id: 'u5', author_name: 'Lena Fischer', body_text: 'Nice. Add the metric to the dashboard so we can see it regress.', created_at: at(-1, 18), task_id: demoTasks[11].id, task_title: demoTasks[11].title, task_custom_id: demoTasks[11].custom_id, reactions: [] },
  { id: 'm9', channel_id: 'ch4', author_id: 'u3', author_name: 'Priya Nair', body_text: 'Hero illustration v3 — I reduced the gradient noise and tightened the mark.', created_at: at(-2, 14), reactions: [{ emoji: '😍', userId: 'u4' }] },
  { id: 'm10', channel_id: 'ch5', author_id: 'u1', author_name: 'Maya Chen', body_text: 'Can you review the launch narrative before tomorrow’s planning?', created_at: at(-1, 16), reactions: [] },
  { id: 'm11', channel_id: 'ch6', author_id: 'u5', author_name: 'Lena Fischer', body_text: 'Runbook is ready for review. Rollback path is tested.', created_at: at(-3, 11), reactions: [{ emoji: '👍', userId: 'u1' }] },
];

export const demoGoals: Goal[] = [
  {
    id: 'g1', name: 'Launch YNK 1.0 to 500 teams', description: 'Company-level objective for the quarter',
    owner_name: 'Maya Chen', due_date: at(45), color: '#6366f1', progress: 58,
    targets: [
      { id: 'gt1', name: 'Active workspaces', target_type: 'number', start_value: 0, target_value: 500, current_value: 182, unit: 'workspaces' },
      { id: 'gt2', name: 'Launch readiness', target_type: 'task_progress', start_value: 0, target_value: 100, current_value: 64, unit: '%' },
      { id: 'gt3', name: 'NPS', target_type: 'number', start_value: 0, target_value: 60, current_value: 48, unit: 'score' },
    ],
  },
  {
    id: 'g2', name: 'Make YNK the fastest work OS', description: 'Performance and reliability',
    owner_name: 'Lena Fischer', due_date: at(70), color: '#22c55e', progress: 41,
    targets: [
      { id: 'gt4', name: 'p95 under 180ms', target_type: 'number', start_value: 0, target_value: 100, current_value: 41, unit: '%' },
      { id: 'gt5', name: 'Uptime', target_type: 'number', start_value: 0, target_value: 99.9, current_value: 99.94, unit: '%' },
    ],
  },
];

export const demoSprints: Sprint[] = [
  { id: 'sp24', name: 'Sprint 24 · Launch hardening', goal: 'Ship launch-ready platform', start_date: at(-4), end_date: at(10), status: 'active', points_committed: 34, points_completed: 18, task_count: 12 },
  { id: 'sp23', name: 'Sprint 23 · AI foundation', goal: 'RAG + embeddings', start_date: at(-18), end_date: at(-5), status: 'completed', points_committed: 31, points_completed: 31 },
  { id: 'sp22', name: 'Sprint 22 · Realtime', goal: 'Presence and live updates', start_date: at(-32), end_date: at(-19), status: 'completed', points_committed: 28, points_completed: 24 },
  { id: 'sp21', name: 'Sprint 21 · Views engine', goal: 'Ship all 11 views', start_date: at(-46), end_date: at(-33), status: 'completed', points_committed: 36, points_completed: 33 },
];

export const demoNotifications: NotificationItem[] = [
  { id: 'n1', kind: 'assignment', title: 'Priya assigned you a comment on “Approve pricing page copy”', body: 'Can you confirm the enterprise tier price before I lock the page?', important: true, read_at: null, entity_type: 'task', entity_id: String(demoTasks[1].id), actor_name: 'Priya Nair', created_at: at(-1, 16) },
  { id: 'n2', kind: 'mention', title: 'Maya mentioned you in #general', body: 'That subject line is strong. Ship it once pricing clears legal.', important: false, read_at: null, entity_type: 'channel', entity_id: 'ch1', actor_name: 'Maya Chen', created_at: at(0, 9) },
  { id: 'n3', kind: 'due_soon', title: 'Due soon: Approve pricing page copy', body: 'Due tomorrow at 5:00 PM', important: true, read_at: null, entity_type: 'task', entity_id: String(demoTasks[1].id), created_at: at(0, 7) },
  { id: 'n4', kind: 'status_change', title: 'Jonas moved “Dependency cycle guard” to Complete', important: false, read_at: at(0, 8), entity_type: 'task', entity_id: String(demoTasks[16].id), actor_name: 'Jonas Weber', created_at: at(-1, 15) },
  { id: 'n5', kind: 'automation', title: 'Automation ran: Triage urgent bugs', body: 'Assigned 1 urgent bug to the on-call engineer', important: false, read_at: null, entity_type: 'workspace', created_at: at(-2, 12) },
];

export const demoActivity: ActivityEvent[] = [
  { id: 1, entity_type: 'task', entity_id: String(demoTasks[0].id), actor_id: 'u1', actor_name: 'Maya Chen', verb: 'task.status_changed', field: 'status', new_value: 'In Progress', created_at: at(0, 9) },
  { id: 2, entity_type: 'task', entity_id: String(demoTasks[1].id), actor_id: 'u3', actor_name: 'Priya Nair', verb: 'comment.created', new_value: { excerpt: 'Can you confirm the enterprise tier price…' }, created_at: at(-1, 16) },
  { id: 3, entity_type: 'task', entity_id: String(demoTasks[11].id), actor_id: 'u5', actor_name: 'Lena Fischer', verb: 'task.assignee_added', new_value: ['Jonas Weber'], created_at: at(-1, 14) },
  { id: 4, entity_type: 'task', entity_id: String(demoTasks[16].id), actor_id: 'u2', actor_name: 'Jonas Weber', verb: 'task.completed', created_at: at(-1, 11) },
  { id: 5, entity_type: 'doc', entity_id: 'd2', actor_id: 'u1', actor_name: 'Maya Chen', verb: 'doc.verified', new_value: 'Verified wiki · 6 months', created_at: at(-2, 10) },
  { id: 6, entity_type: 'workspace', entity_id: 'ws1', actor_id: 'u1', actor_name: 'Maya Chen', verb: 'automation.run', new_value: 'Triage urgent bugs', created_at: at(-2, 12) },
];

export const demoSavedViews: Record<string, Array<{ id: string; name: string; view_type: ViewType; config: ViewConfig }>> = {
  everything: [
    { id: 'v-e1', name: 'My Work', view_type: 'list', config: { group_by: 'status' } },
    { id: 'v-e2', name: 'Timeline', view_type: 'gantt', config: {} },
    { id: 'v-e3', name: 'Activity', view_type: 'activity', config: {} },
  ],
  'sp1': [
    { id: 'v-p1', name: 'Roadmap', view_type: 'gantt', config: { group_by: 'status' } },
    { id: 'v-p2', name: 'Board', view_type: 'board', config: { group_by: 'status' } },
  ],
  'l1': [
    { id: 'v-l1', name: 'List', view_type: 'list', config: { group_by: 'status' } },
    { id: 'v-l2', name: 'Board', view_type: 'board', config: { group_by: 'status' } },
    { id: 'v-l3', name: 'Table', view_type: 'table', config: {} },
    { id: 'v-l4', name: 'Calendar', view_type: 'calendar', config: { calendar_mode: 'month' } },
    { id: 'v-l5', name: 'Gantt', view_type: 'gantt', config: {} },
    { id: 'v-l6', name: 'Workload', view_type: 'workload', config: { workload: { metric: 'hours' } } },
    { id: 'v-l7', name: 'Map', view_type: 'map', config: {} },
    { id: 'v-l8', name: 'Mind map', view_type: 'mindmap', config: {} },
  ],
};

export const dashboardWidgets: DashboardWidget[] = [
  { id: 'w1', type: 'kpi', title: 'Open tasks', span: 1, metric: 'open' },
  { id: 'w2', type: 'kpi', title: 'Completion rate', span: 1, metric: 'completion' },
  { id: 'w3', type: 'kpi', title: 'Overdue', span: 1, metric: 'overdue' },
  { id: 'w4', type: 'kpi', title: 'Tracked this week', span: 1, metric: 'tracked' },
  { id: 'w5', type: 'bar', title: 'Tasks by status', span: 2, groupBy: 'status' },
  { id: 'w6', type: 'donut', title: 'Work by priority', span: 2, groupBy: 'priority' },
  { id: 'w7', type: 'area', title: 'Activity (14 days)', span: 2, dataset: 'activity' },
  { id: 'w8', type: 'line', title: 'Sprint velocity', span: 2, dataset: 'velocity' },
  { id: 'w9', type: 'table', title: 'List health', span: 2, dataset: 'portfolio' },
  { id: 'w10', type: 'ai', title: 'AI executive summary', span: 2 },
];

// ── Mutable demo state ─────────────────────────────────────────────────────
export const demoState = {
  tasks: demoTasks,
  comments: demoComments,
  docs: demoDocs,
  channels: demoChannels,
  messages: demoMessages,
  notifications: demoNotifications,
  goals: demoGoals,
  sprints: demoSprints,
  activity: demoActivity,
  timer: null as { taskId: number; startedAt: number } | null,
  timeEntries: [
    { id: 'te1', task_id: demoTasks[0].id, user_id: 'u1', duration_seconds: 5400, billable: true, started_at: at(-1, 10), notes: 'Narrative drafting' },
    { id: 'te2', task_id: demoTasks[11].id, user_id: 'u2', duration_seconds: 7200, billable: true, started_at: at(-1, 9), notes: 'Cache profiling' },
    { id: 'te3', task_id: demoTasks[2].id, user_id: 'u5', duration_seconds: 3600, billable: false, started_at: at(-2, 14), notes: 'Checklist review' },
  ],
};

export const DEMO_WORKSPACE = {
  id: 'ws1', name: 'YNK HQ', slug: 'ynk-hq', role: 'owner', accent_color: '#818cf8',
  storage_used_bytes: 734_003_200, storage_quota_bytes: 107_374_182_400,
  settings: { modules: { goals: true, docs: true, chat: true, ai: true } },
};

export const DEMO_ME = { id: 'u1', name: 'Maya Chen', email: 'maya@ynk.local', avatar_url: null };

export function buildTree(): TreeResponse {
  return {
    spaces: demoSpaces.map((space) => ({
      ...space,
      folders: space.folders.map((folder) => ({
        ...folder,
        lists: space.lists.filter((l) => l.folder_id === folder.id),
      })),
      lists: space.lists.filter((l) => !l.folder_id),
    })),
    docs: demoDocs.map((d) => ({ id: d.id, parent_doc_id: d.parent_doc_id, title: d.title, icon: d.icon, verified: d.verified, is_wiki: d.is_wiki, updated_at: d.updated_at })),
    channels: demoChannels.map((c) => ({ id: c.id, name: c.name, kind: c.kind, is_private: Boolean(c.is_private) })),
  };
}

export const LIST_LOOKUP = Object.fromEntries(lists.map((l) => [l.id, l]));
export const CUSTOM_FIELDS = customFieldDefs;
export const DEMO_TAGS = tags;
export const demoWorkload: WorkloadMember[] = demoUsers
  .filter((u) => u.role !== 'guest')
  .map((user) => {
    const mine = demoState.tasks.filter((t) => !t.parent_task_id && t.assignees.some((a) => a.user_id === user.id) && t.status_bucket !== 'closed');
    const estimateMinutes = mine.reduce((a, t) => a + Number(t.time_estimate ?? 0), 0);
    const capacityMinutes = Math.round((user.capacity_hours_day ?? 8) * 60 * 5);
    return {
      userId: user.id, name: user.name, avatarUrl: user.avatar_url, role: user.role ?? 'member',
      taskCount: mine.length, points: mine.reduce((a, t) => a + Number(t.sprint_points ?? 0), 0),
      estimateMinutes, capacityMinutes,
      utilization: capacityMinutes ? Math.round((estimateMinutes / capacityMinutes) * 100) : 0,
      tasks: mine,
    };
  });
