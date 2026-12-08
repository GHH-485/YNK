import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { one, q, tx } from './db';
import { env } from './env';
import { hashPassword } from './lib/auth';

const STATUS_TEMPLATE = [
  ['Backlog', '#94a3b8', 'not_started'],
  ['To Do', '#60a5fa', 'not_started'],
  ['In Progress', '#f59e0b', 'active'],
  ['In Review', '#a78bfa', 'active'],
  ['Complete', '#22c55e', 'done'],
  ['Closed', '#475569', 'closed'],
] as const;

async function seedStatuses(workspaceId: string, spaceId: string, client?: PoolClient) {
  for (const [index, [name, color, bucket]] of STATUS_TEMPLATE.entries()) {
    const sql = `INSERT INTO statuses (workspace_id, scope_type, scope_id, name, color, bucket, position, is_default)
                 VALUES ($1,'space',$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`;
    const values = [workspaceId, spaceId, name, color, bucket, index, index === 1];
    if (client) await client.query(sql, values);
    else await q(sql, values);
  }
}

export async function provisionWorkspace(input: {
  ownerId: string;
  name: string;
  demo?: boolean;
}): Promise<any> {
  const slugBase = input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workspace';
  const workspace = await tx(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [slugBase]);
    const existingSlug = await client.query('SELECT 1 FROM workspaces WHERE slug=$1', [slugBase]);
    const slug = existingSlug.rowCount ? `${slugBase}-${randomUUID()}` : slugBase;

    const { rows: [company] } = await client.query(
      `INSERT INTO workspaces (name, slug, owner_id, settings)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [
        input.name, slug, input.ownerId,
        JSON.stringify({
          modules: { goals: true, docs: true, whiteboards: true, chat: true, ai: true, automations: true, time: true, sprints: true },
          ai: { provider: 'ollama', chat_model: env.OLLAMA_CHAT_MODEL, embed_model: env.OLLAMA_EMBED_MODEL },
          notifications: { digest: 'daily', desktop: true },
          security: { require2fa: false },
          branding: { productName: 'YNK' },
        }),
      ],
    );
    const workspaceId = company.id as string;

    await client.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, title)
       VALUES ($1,$2,'owner','active','Workspace owner') ON CONFLICT DO NOTHING`,
      [workspaceId, input.ownerId],
    );

    if (input.demo) return company;

    const { rows: [space] } = await client.query(
      `INSERT INTO spaces (workspace_id, name, key, icon, color, created_by) VALUES ($1,'General','GEN','layers','#6366f1',$2) RETURNING *`,
      [workspaceId, input.ownerId],
    );
    await seedStatuses(workspaceId, space.id, client);
    const { rows: [list] } = await client.query(
      `INSERT INTO lists (workspace_id, space_id, name, created_by) VALUES ($1,$2,'My first list',$3) RETURNING *`,
      [workspaceId, space.id, input.ownerId],
    );
    await client.query(
      `INSERT INTO views (workspace_id, scope_type, scope_id, name, view_type, config, is_default, created_by)
       VALUES ($1,'list',$2,'List','list','{"group_by":"status"}'::jsonb,true,$3),
              ($1,'list',$2,'Board','board','{"group_by":"status"}'::jsonb,false,$3)`,
      [workspaceId, list.id, input.ownerId],
    );
    return { ...company, spaces: [space], lists: [list] };
  });
  if (!input.demo) return workspace;
  const workspaceId = workspace.id as string;

  // ── Demo team ─────────────────────────────────────────────────────────────
  const demoPassword = await hashPassword('demo1234');
  const team = [
    ['Maya Chen', 'maya@ynk.local', 'Head of Product', '#6366f1'],
    ['Jonas Weber', 'jonas@ynk.local', 'Staff Engineer', '#22c55e'],
    ['Priya Nair', 'priya@ynk.local', 'Design Lead', '#ec4899'],
    ['Sam Okafor', 'sam@ynk.local', 'Growth Marketer', '#f59e0b'],
    ['Lena Fischer', 'lena@ynk.local', 'Engineering Manager', '#06b6d4'],
  ] as const;

  const userIds: string[] = [input.ownerId];
  for (const [name, email, title] of team) {
    const existing = await one<any>('SELECT id FROM users WHERE email=$1', [email]);
    const userId =
      existing?.id ??
      (
        await one<any>(
          `INSERT INTO users (email, password_hash, name, title, onboarding_done)
           VALUES ($1,$2,$3,$4,true) RETURNING id`,
          [email, demoPassword, name, title],
        )
      )!.id;
    userIds.push(userId);
    await q(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, title)
       VALUES ($1,$2,$3,'active',$4)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET title=EXCLUDED.title`,
      [workspaceId, userId, name === 'Maya Chen' ? 'admin' : 'member', title],
    );
  }
  const [owner, maya, jonas, priya, sam, lena] = userIds;

  const spaceSpecs = [
    ['Product', 'PRD', 'layers', '#6366f1', 'Product discovery, roadmap and launches'],
    ['Engineering', 'ENG', 'code', '#22c55e', 'Platform, infrastructure and shipping'],
    ['Marketing', 'MKT', 'megaphone', '#f59e0b', 'Campaigns, content and growth'],
  ] as const;

  const spaces: any[] = [];
  const folders: any[] = [];
  const lists: any[] = [];
  for (const [index, [name, key, icon, color, description]] of spaceSpecs.entries()) {
    const space = await one<any>(
      `INSERT INTO spaces (workspace_id, name, key, icon, color, description, position, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [workspaceId, name, key, icon, color, description, index, owner],
    );
    spaces.push(space);
    await seedStatuses(workspaceId, space.id);
    await q(
      `INSERT INTO space_members (space_id, user_id, perm) VALUES ($1,$2,'full'),($1,$3,'edit') ON CONFLICT DO NOTHING`,
      [space.id, owner, maya],
    );
  }

  const folderSpecs: Array<[number, string, string]> = [
    [0, 'Q3 Launch', 'rocket'],
    [1, 'Platform', 'server'],
    [1, 'Mobile App', 'smartphone'],
  ];
  for (const [spaceIndex, name, icon] of folderSpecs) {
    const folder = await one<any>(
      `INSERT INTO folders (workspace_id, space_id, name, icon, path, created_by)
       VALUES ($1,$2,$3,$4,''::ltree,$5) RETURNING *`,
      [workspaceId, spaces[spaceIndex].id, name, icon, owner],
    );
    folders.push(folder);
  }

  const listSpecs: Array<[number, number | null, string, string]> = [
    [0, 0, 'Launch checklist', 'list-checks'],
    [0, 0, 'Copy & content', 'pen-line'],
    [0, null, 'Product backlog', 'inbox'],
    [1, 1, 'Platform roadmap', 'map'],
    [1, 1, 'Infrastructure', 'server'],
    [1, 2, 'Mobile backlog', 'smartphone'],
    [2, null, 'Campaigns', 'megaphone'],
    [2, null, 'Content calendar', 'calendar'],
  ];
  for (const [spaceIndex, folderIndex, name, icon] of listSpecs) {
    const list = await one<any>(
      `INSERT INTO lists (workspace_id, space_id, folder_id, name, icon, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [
        workspaceId, spaces[spaceIndex].id,
        folderIndex === null ? null : folders[folderIndex].id, name, icon, owner,
      ],
    );
    lists.push(list);
    await q(
      `INSERT INTO views (workspace_id, scope_type, scope_id, name, view_type, config, is_default, created_by)
       VALUES ($1,'list',$2,'List','list','{"group_by":"status","show_subtasks":true}'::jsonb,true,$3),
              ($1,'list',$2,'Board','board','{"group_by":"status"}'::jsonb,false,$3),
              ($1,'list',$2,'Table','table','{}'::jsonb,false,$3),
              ($1,'list',$2,'Calendar','calendar','{"calendar_mode":"month"}'::jsonb,false,$3),
              ($1,'list',$2,'Gantt','gantt','{"critical_path":true}'::jsonb,false,$3),
              ($1,'list',$2,'Workload','workload','{"metric":"hours"}'::jsonb,false,$3),
              ($1,'list',$2,'Map','map','{"map":{"lat":52.52,"lng":13.405,"zoom":4}}'::jsonb,false,$3)`,
      [workspaceId, list.id, owner],
    );
  }

  // Custom fields
  const fieldSpecs: Array<[string, string, any]> = [
    ['Effort', 'dropdown', { options: [
      { id: 'xs', label: 'XS', color: '#22c55e' }, { id: 's', label: 'S', color: '#84cc16' },
      { id: 'm', label: 'M', color: '#f59e0b' }, { id: 'l', label: 'L', color: '#ef4444' },
    ] }],
    ['Impact', 'rating', { max: 5 }],
    ['Budget', 'currency', { currency: 'USD', precision: 0 }],
    ['Progress', 'progress', {}],
    ['Customer', 'text', {}],
    ['Location', 'location', {}],
    ['Health score', 'formula', { formula: '{Impact} * 10 - {Budget} / 1000' }],
    ['AI summary', 'ai_summary', { model: 'llama3.1:8b' }],
  ];
  const fields: Record<string, string> = {};
  for (const [index, [name, type, config]] of fieldSpecs.entries()) {
    const field = await one<any>(
      `INSERT INTO custom_field_defs (workspace_id, scope_type, name, field_type, config, position, ai_prompt)
       VALUES ($1,'workspace',$2,$3,$4,$5,$6) RETURNING *`,
      [
        workspaceId, name, type, JSON.stringify(config), index,
        type === 'ai_summary' ? 'Summarise this task in one sentence for an executive.' : null,
      ],
    );
    fields[name] = field!.id;
  }

  const statuses = await q<any>('SELECT id, name, bucket FROM statuses WHERE scope_id = ANY($1::uuid[])', [spaces.map((s) => s.id)]);
  const statusId = (spaceId: string, name: string) => {
    const space = spaces.find((s) => s.id === spaceId);
    const candidate = statuses.find((s) => s.name === name && s.id && true);
    return candidate?.id ?? null;
  };
  const statusByName = Object.fromEntries(statuses.map((s) => [s.name, s.id]));

  const now = Date.now();
  const day = 86400_000;
  const taskSpecs = [
    [0, 'Finalise Q3 launch narrative', 'In Progress', 'high', maya, 3, 5, 'm', 5, 42000, 'Acme Corp'],
    [0, 'Approve pricing page copy', 'In Review', 'urgent', priya, 1, 3, 's', 4, 0, null],
    [0, 'Launch checklist sign-off', 'To Do', 'high', lena, 6, 8, 'm', 3, 0, null],
    [0, 'Customer interview synthesis', 'Complete', 'normal', maya, -2, 4, 'm', 4, 12000, 'Northwind'],
    [1, 'Rewrite onboarding email sequence', 'In Progress', 'normal', sam, 4, 3, 's', 3, 8000, null],
    [1, 'Design new pricing table', 'To Do', 'high', priya, 5, 6, 'm', 4, 0, null],
    [2, 'Reduce API p95 latency below 180ms', 'In Progress', 'urgent', jonas, 2, 8, 'l', 5, 98000, 'Internal'],
    [2, 'Migrate attachments to MinIO lifecycle rules', 'To Do', 'normal', jonas, 9, 5, 'm', 3, 0, 'Internal'],
    [2, 'Add pgvector semantic search endpoint', 'In Progress', 'high', jonas, 7, 8, 'l', 5, 0, 'Internal'],
    [2, 'Audit log retention policy', 'Backlog', 'low', lena, 20, 3, 's', 2, 0, 'Internal'],
    [3, 'Gantt critical path highlighting', 'In Progress', 'high', jonas, 3, 5, 'm', 4, 0, 'Internal'],
    [3, 'Dependency cycle guard', 'Complete', 'normal', jonas, -3, 2, 's', 3, 0, 'Internal'],
    [3, 'Baseline comparison view', 'To Do', 'low', lena, 12, 5, 'm', 3, 0, 'Internal'],
    [4, 'Redis pub/sub reconnection hardening', 'In Review', 'high', lena, 4, 3, 's', 4, 0, 'Internal'],
    [4, 'Backup restore drill', 'To Do', 'urgent', lena, 2, 4, 'm', 5, 0, 'Internal'],
    [5, 'Offline task cache for mobile', 'Backlog', 'normal', jonas, 18, 8, 'l', 3, 0, 'Internal'],
    [5, 'Push notification permissions', 'Backlog', 'low', priya, 24, 3, 's', 2, 0, 'Internal'],
    [6, 'Autumn campaign landing page', 'In Progress', 'high', sam, 5, 6, 'm', 4, 22000, 'Acme Corp'],
    [6, 'Webinar: AI for project teams', 'To Do', 'normal', sam, 10, 4, 'm', 3, 0, null],
    [6, 'Partner co-marketing brief', 'In Review', 'normal', maya, 2, 3, 's', 3, 0, 'Globex'],
    [7, 'October product newsletter', 'To Do', 'normal', sam, 6, 2, 's', 3, 0, null],
    [7, 'Customer story: Northwind', 'In Progress', 'low', sam, 8, 4, 'm', 3, 0, 'Northwind'],
  ] as const;

  for (const [index, [listIndex, title, status, priority, assignee, dueOffset, estimate, effort, impact, budget, customer]] of taskSpecs.entries()) {
    const list = lists[listIndex];
    const due = new Date(now + dueOffset * day);
    const task = await one<any>(
      `INSERT INTO tasks (workspace_id, primary_list_id, title, description, description_text,
         status_id, priority, task_type, due_date, start_date, time_estimate, sprint_points,
         created_by, position)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [
        workspaceId, list.id, title,
        JSON.stringify({ type: 'doc', content: [
          { type: 'paragraph', content: [{ type: 'text', text: `${title}.` }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Owned by the launch squad. Add context, links and acceptance criteria here.' }] },
        ] }),
        `${title}. Owned by the launch squad.`,
        statusByName[status] ?? null, priority, index % 7 === 0 ? 'milestone' : 'task',
        due, new Date(due.getTime() - 5 * day), estimate * 60, effort === 'l' ? 5 : effort === 'm' ? 3 : 2,
        owner, index * 1000,
      ],
    );
    await q('INSERT INTO task_list_placements (task_id, list_id, is_primary) VALUES ($1,$2,true)', [task.id, list.id]);
    await q('UPDATE tasks SET custom_id=$1 WHERE id=$2', [`${spaces[listIndex <= 3 ? 0 : listIndex <= 6 ? 1 : 2].key}-${task.id}`, task.id]);
    if (assignee) {
      await q('INSERT INTO task_assignees (task_id, user_id, assigned_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [task.id, assignee, owner]);
    }
    await q(
      `INSERT INTO custom_field_values (task_id, field_id, value, num_value, text_value) VALUES
       ($1,$2,$3,$4,$5), ($6,$7,$8,$9,$10), ($11,$12,$13,$14,$15)`,
      [
        task.id, fields.Effort, JSON.stringify(effort), null, effort,
        task.id, fields.Impact, JSON.stringify(impact), impact, null,
        task.id, fields.Budget, JSON.stringify(budget), budget, null,
      ],
    );
    if (customer) {
      await q(
        `INSERT INTO custom_field_values (task_id, field_id, value, text_value) VALUES ($1,$2,$3,$4)`,
        [task.id, fields.Customer, JSON.stringify(customer), customer],
      );
    }
    if (index % 4 === 0) {
      await q(
        `INSERT INTO task_list_placements (task_id, list_id, is_primary) VALUES ($1,$2,false) ON CONFLICT DO NOTHING`,
        [task.id, lists[(listIndex + 2) % lists.length].id],
      );
    }
  }

  // Subtasks + checklists on the first task
  const firstTask = await one<any>('SELECT id FROM tasks WHERE workspace_id=$1 ORDER BY id LIMIT 1', [workspaceId]);
  if (firstTask) {
    for (const [i, title] of ['Draft narrative', 'Review with design', 'Final legal pass'].entries()) {
      const sub = await one<any>(
        `INSERT INTO tasks (workspace_id, primary_list_id, parent_task_id, title, status_id, priority, created_by)
         VALUES ($1,$2,$3,$4,$5,'normal',$6) RETURNING id`,
        [workspaceId, lists[0].id, firstTask.id, title, statusByName['To Do'], owner],
      );
      await q('INSERT INTO task_list_placements (task_id, list_id, is_primary) VALUES ($1,$2,true)', [sub!.id, lists[0].id]);
    }
    const checklist = await one<any>(
      `INSERT INTO checklists (task_id, title) VALUES ($1,'Launch readiness') RETURNING id`, [firstTask.id],
    );
    for (const [i, item] of ['Positioning approved', 'Pricing live', 'Support macros updated'].entries()) {
      await q(
        `INSERT INTO checklist_items (checklist_id, content, resolved, position) VALUES ($1,$2,$3,$4)`,
        [checklist!.id, item, i === 0, i],
      );
    }
    await q('INSERT INTO task_watchers (task_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [firstTask.id, maya]);
  }

  // Docs / verified wiki
  const handbook = await one<any>(
    `INSERT INTO docs (workspace_id, space_id, title, icon, path, is_wiki, verified, verified_by, verify_expires_at,
       content_text, created_by, updated_by)
     VALUES ($1,$2,'Product handbook','book-open',''::ltree,true,true,$3, now() + interval '6 months',$4,$3,$3)
     RETURNING *`,
    [workspaceId, spaces[0].id, maya, 'How we build at YNK\n\n## Principles\n- Ship small, learn fast.\n- Every task has one owner.\n- Docs are the source of truth; verified wikis power YNK Brain.\n\n## Rituals\n- Monday planning, Thursday demo, Friday retro.\n- Sprint length: two weeks.'],
  );
  for (const [title, text] of [
    ['Launch runbook', 'Checklist for launch day: DNS, status page, support rota, analytics, rollback plan.'],
    ['Pricing FAQ', 'Common pricing questions, discount policy and enterprise thresholds.'],
  ] as const) {
    await q(
      `INSERT INTO docs (workspace_id, space_id, parent_doc_id, title, path, content_text, created_by, updated_by)
       VALUES ($1,$2,$3,$4,''::ltree,$5,$6,$6)`,
      [workspaceId, spaces[0].id, handbook!.id, title, text, maya],
    );
  }

  // Chat
  const general = await one<any>(
    `INSERT INTO channels (workspace_id, name, kind, topic, created_by) VALUES ($1,'general','channel','Company-wide updates',$2) RETURNING *`,
    [workspaceId, owner],
  );
  const product = await one<any>(
    `INSERT INTO channels (workspace_id, space_id, name, kind, topic, created_by)
     VALUES ($1,$2,'product','channel','Product discussion',$3) RETURNING *`,
    [workspaceId, spaces[0].id, owner],
  );
  for (const channel of [general, product]) {
    for (const userId of userIds) {
      await q('INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [channel.id, userId]);
    }
  }
  const seedMessages: Array<[any, string, string]> = [
    [general, maya, 'Morning all — Q3 launch is green. Two blockers left, both in the launch checklist.'],
    [general, lena, 'infra is quiet, backups verified last night ✅'],
    [product, priya, 'Pushed the new pricing table designs. The comparison view feels much calmer now.'],
    [product, sam, 'Landing page copy is in review. Need a final call on the headline by Thursday.'],
    [product, maya, 'Let’s use the launch narrative task for that — @Sam Okafor can you attach the draft?'],
  ];
  for (const [channel, author, text] of seedMessages) {
    await q(
      `INSERT INTO messages (workspace_id, channel_id, author_id, body, body_text, created_at)
       VALUES ($1,$2,$3,$4,$5, now() - (random() * interval '2 days'))`,
      [workspaceId, channel.id, author, JSON.stringify({ text }), text],
    );
  }

  // Sprint
  const sprint = await one<any>(
    `INSERT INTO sprints (workspace_id, space_id, folder_id, name, goal, start_date, end_date, status, points_committed)
     VALUES ($1,$2,$3,'Sprint 24 · Launch hardening','Ship launch-ready platform', current_date - 4, current_date + 10, 'active', 34) RETURNING *`,
    [workspaceId, spaces[1].id, folders[1].id],
  );
  await q('UPDATE tasks SET sprint_id=$1, sprint_points=3 WHERE primary_list_id = ANY($2::uuid[])', [
    sprint!.id, lists.filter((_, i) => i >= 3 && i <= 5).map((l) => l.id),
  ]);

  // Goals
  const goal = await one<any>(
    `INSERT INTO goals (workspace_id, name, description, owner_id, due_date, color)
     VALUES ($1,'Launch YNK 1.0 to 500 teams','Company-level objective for Q3',$2, current_date + 45, '#6366f1') RETURNING *`,
    [workspaceId, maya],
  );
  await q(
    `INSERT INTO goal_targets (goal_id, name, target_type, start_value, target_value, current_value, unit)
     VALUES ($1,'Active workspaces','number',0,500,182,'workspaces'),
            ($1,'Launch readiness','task_progress',0,100,64,'%'),
            ($1,'NPS','number',0,60,48,'score')`,
    [goal!.id],
  );

  // Automations + AI agent
  await q(
    `INSERT INTO automations (workspace_id, scope_type, scope_id, name, description, trigger, conditions, actions, created_by)
     VALUES ($1,'space',$2,'Triage urgent bugs','Auto-assign urgent bugs to the on-call engineer and comment','{"event":"task_created"}'::jsonb,
       '[{"field":"priority","op":"is","value":"urgent"}]'::jsonb,
       '[{"type":"assign","user_id":"auto"},{"type":"comment","value":"Auto-triaged by YNK. On-call has been notified."}]'::jsonb,$3),
            ($1,'workspace',NULL,'Completion celebration','Post to the launch list when work is done','{"event":"status_changed"}'::jsonb,
       '[{"field":"status_bucket","op":"is","value":"done"}]'::jsonb,
       '[{"type":"notify","value":"Nice work — a task just moved to Done"}]'::jsonb,$3)`,
    [workspaceId, spaces[1].id, owner],
  );
  await q(
    `INSERT INTO ai_agents (workspace_id, scope_type, scope_id, name, kind, instructions, created_by)
     VALUES ($1,'space',$2,'Bug triager','autopilot','You triage incoming bugs. Set priority from severity, pick an on-call owner, and reply with one sentence of reasoning.',$3)`,
    [workspaceId, spaces[1].id, owner],
  );

  // Time entries
  const timeTasks = await q<any>('SELECT id FROM tasks WHERE workspace_id=$1 LIMIT 8', [workspaceId]);
  for (const [i, task] of timeTasks.entries()) {
    await q(
      `INSERT INTO time_entries (workspace_id, task_id, user_id, started_at, ended_at, duration_seconds, billable, notes, source)
       VALUES ($1,$2,$3, now() - ($4 || ' days')::interval, now() - ($4 || ' days')::interval + interval '90 minutes', 5400, $5, 'Implementation focus', 'manual')`,
      [workspaceId, task.id, [jonas, priya, sam, maya][i % 4], i + 1, i % 2 === 0],
    );
  }

  // Activity
  await q(
    `INSERT INTO activity_events (workspace_id, entity_type, entity_id, actor_id, verb, meta)
     VALUES ($1,'workspace',$2,$3,'workspace.created','{}'::jsonb)`, [workspaceId, workspaceId, owner],
  );

  return { ...workspace, seeded: true, spaces, lists };
}

export async function bootstrapSystem(): Promise<void> {
  const count = Number((await one<{ n: string }>('SELECT count(*)::text AS n FROM users'))?.n ?? 0);
  if (count > 0) return;

  const owner = await one<any>(
    `INSERT INTO users (email, password_hash, name, is_server_admin, onboarding_done, timezone)
     VALUES ($1,$2,'Workspace Owner',true,true,'UTC') RETURNING *`,
    [env.YNK_BOOTSTRAP_EMAIL, await hashPassword(env.YNK_BOOTSTRAP_PASSWORD)],
  );
  await provisionWorkspace({ ownerId: owner!.id, name: env.YNK_BOOTSTRAP_WORKSPACE, demo: false });
  console.log(`[bootstrap] created owner ${env.YNK_BOOTSTRAP_EMAIL} with demo workspace`);
}
