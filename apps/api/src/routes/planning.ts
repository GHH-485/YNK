import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q } from '../db';
import { badRequest, forbidden, notFound, parse, uuidParam } from '../lib/http';
import { requireScopeAccess, requireTaskAccess, requireLeadership, requireWorkspaceAccess, visibleListIds } from '../lib/permissions';
import { logActivity } from '../lib/activity';

export default async function planningRoutes(app: FastifyInstance) {
  // ── Sprints ───────────────────────────────────────────────────────────────
  app.get('/sprints', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, spaceId } = req.query as Record<string, string>;
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    return q(
      `SELECT s.*,
              (SELECT count(*) FROM tasks t WHERE t.sprint_id=s.id AND t.deleted_at IS NULL) AS task_count,
              (SELECT coalesce(sum(t.sprint_points),0) FROM tasks t WHERE t.sprint_id=s.id AND t.deleted_at IS NULL) AS points,
              (SELECT coalesce(sum(t.sprint_points),0) FROM tasks t
                 JOIN statuses st ON st.id=t.status_id
                 WHERE t.sprint_id=s.id AND t.deleted_at IS NULL AND st.bucket IN ('done','closed')) AS completed_points
       FROM sprints s WHERE s.workspace_id=$1 AND ($2::uuid IS NULL OR s.space_id=$2)
       ORDER BY s.start_date DESC`,
      [workspaceId, spaceId ?? null],
    );
  });

  app.post('/sprints', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), spaceId: z.string().uuid(),
        folderId: z.string().uuid().nullable().optional(), name: z.string().min(1),
        goal: z.string().optional(), startDate: z.string(), endDate: z.string(),
      }),
      req.body,
    );
    await requireScopeAccess(req.user.sub, { workspaceId: body.workspaceId, spaceId: body.spaceId }, 'edit');
    return one(
      `INSERT INTO sprints (workspace_id, space_id, folder_id, name, goal, start_date, end_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [body.workspaceId, body.spaceId, body.folderId ?? null, body.name, body.goal ?? null, body.startDate, body.endDate],
    );
  });

  app.post('/sprints/:id/start', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const sprint = await one<any>('SELECT * FROM sprints WHERE id=$1', [id]);
    if (!sprint) throw notFound();
    await requireWorkspaceAccess(req.user.sub, sprint.workspace_id, 'edit');
    await q(`UPDATE sprints SET status='completed' WHERE space_id=$1 AND status='active'`, [sprint.space_id]);
    return one(`UPDATE sprints SET status='active' WHERE id=$1 RETURNING *`, [id]);
  });

  app.post('/sprints/:id/complete', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const sprint = await one<any>('SELECT * FROM sprints WHERE id=$1', [id]);
    if (!sprint) throw notFound();
    await requireWorkspaceAccess(req.user.sub, sprint.workspace_id, 'edit');
    await q(`UPDATE sprints SET status='completed' WHERE id=$1`, [id]);
    return { ok: true, rolledOver: Number((await one<{ n: string }>(
      `SELECT count(*)::text AS n FROM tasks t JOIN statuses s ON s.id=t.status_id
       WHERE t.sprint_id=$1 AND s.bucket NOT IN ('done','closed')`, [id],
    ))?.n ?? 0) };
  });

  app.get('/sprints/:id/metrics', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const sprint = await one<any>('SELECT * FROM sprints WHERE id=$1', [id]);
    if (!sprint) throw notFound();
    await requireWorkspaceAccess(req.user.sub, sprint.workspace_id, 'view');
    const days: string[] = [];
    const start = new Date(sprint.start_date);
    const end = new Date(sprint.end_date);
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      days.push(d.toISOString().slice(0, 10));
    }
    const tasks = await q<any>(
      `SELECT t.id, t.sprint_points, t.completed_at, t.created_at, s.bucket
       FROM tasks t LEFT JOIN statuses s ON s.id=t.status_id WHERE t.sprint_id=$1 AND t.deleted_at IS NULL`,
      [id],
    );
    const committed = tasks.reduce((a, t) => a + Number(t.sprint_points ?? 0), 0);
    const burndown = days.map((day) => {
      const remaining = tasks
        .filter((t) => !t.completed_at || new Date(t.completed_at) > new Date(`${day}T23:59:59Z`))
        .reduce((a, t) => a + Number(t.sprint_points ?? 0), 0);
      const done = tasks.filter((t) => t.completed_at && new Date(t.completed_at) <= new Date(`${day}T23:59:59Z`)).length;
      return { date: day, remaining, completed: done };
    });
    const history = await q<any>(
      `SELECT id, name, start_date, end_date,
              (SELECT coalesce(sum(t.sprint_points),0) FROM tasks t WHERE t.sprint_id=sprints.id) AS committed,
              (SELECT coalesce(sum(t.sprint_points),0) FROM tasks t JOIN statuses st ON st.id=t.status_id
                 WHERE t.sprint_id=sprints.id AND st.bucket IN ('done','closed')) AS completed
       FROM sprints WHERE space_id=$1 AND status='completed' ORDER BY start_date DESC LIMIT 8`,
      [sprint.space_id],
    );
    const cumulative = days.map((day) => {
      const created = tasks.filter((t) => new Date(t.created_at) <= new Date(`${day}T23:59:59Z`)).length;
      const closed = tasks.filter((t) => t.completed_at && new Date(t.completed_at) <= new Date(`${day}T23:59:59Z`)).length;
      return { date: day, backlog: created - closed, done: closed };
    });
    return { sprint, committed, burndown, velocity: history.reverse(), cumulative };
  });

  // ── Goals & OKRs ─────────────────────────────────────────────────────────
  app.get('/goals', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    const goals = await q<any>(
      `SELECT g.*, u.name AS owner_name FROM goals g LEFT JOIN users u ON u.id=g.owner_id
       WHERE g.workspace_id=$1 AND g.deleted_at IS NULL ORDER BY g.created_at DESC`,
      [workspaceId],
    );
    const targets = await q<any>('SELECT * FROM goal_targets WHERE goal_id = ANY($1::uuid[])', [goals.map((g) => g.id)]);
    return goals.map((g) => {
      const mine = targets.filter((t) => t.goal_id === g.id);
      const progress = mine.length
        ? mine.reduce((a, t) => {
            const span = Number(t.target_value) - Number(t.start_value);
            const done = Number(t.current_value) - Number(t.start_value);
            return a + (span === 0 ? 0 : Math.max(0, Math.min(100, (done / span) * 100)));
          }, 0) / mine.length
        : 0;
      return { ...g, targets: mine, progress: Math.round(progress) };
    });
  });

  app.post('/goals', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), name: z.string().min(1), description: z.string().optional(),
        dueDate: z.string().optional(), ownerId: z.string().uuid().optional(), color: z.string().optional(),
      }),
      req.body,
    );
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'edit');
    return one(
      `INSERT INTO goals (workspace_id, name, description, due_date, owner_id, color)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [body.workspaceId, body.name, body.description ?? null, body.dueDate ?? null, body.ownerId ?? req.user.sub, body.color ?? '#0a6a65'],
    );
  });

  app.delete('/goals/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const goal = await one<{ workspace_id: string }>('SELECT workspace_id FROM goals WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!goal) throw notFound('Goal not found');
    await requireWorkspaceAccess(req.user.sub, goal.workspace_id, 'edit');
    await q('UPDATE goals SET deleted_at=now() WHERE id=$1 AND deleted_at IS NULL', [id]);
    return { ok: true };
  });

  app.post('/goals/:id/targets', { preHandler: [app.authenticate] }, async (req) => {
    const goalId = uuidParam((req.params as any).id);
    const goal = await one<any>('SELECT * FROM goals WHERE id=$1 AND deleted_at IS NULL', [goalId]);
    if (!goal) throw notFound();
    await requireWorkspaceAccess(req.user.sub, goal.workspace_id, 'edit');
    const body = parse(
      z.object({
        name: z.string().min(1),
        targetType: z.enum(['number', 'currency', 'boolean', 'task_progress', 'formula']).optional(),
        startValue: z.number().optional(), targetValue: z.number(),
        currentValue: z.number().optional(), unit: z.string().optional(),
        source: z.record(z.any()).optional(),
      }),
      req.body,
    );
    return one(
      `INSERT INTO goal_targets (goal_id, name, target_type, start_value, target_value, current_value, unit, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        goalId, body.name, body.targetType ?? 'number', body.startValue ?? 0,
        body.targetValue, body.currentValue ?? 0, body.unit ?? null, JSON.stringify(body.source ?? {}),
      ],
    );
  });

  /** Record a check-in against a key result (persisted so dashboards update). */
  app.patch('/goals/:id/targets/:targetId', { preHandler: [app.authenticate] }, async (req) => {
    const goalId = uuidParam((req.params as any).id);
    const targetId = uuidParam((req.params as any).targetId);
    const goal = await one<any>('SELECT * FROM goals WHERE id=$1 AND deleted_at IS NULL', [goalId]);
    if (!goal) throw notFound('Goal not found');
    await requireWorkspaceAccess(req.user.sub, goal.workspace_id, 'edit');
    const body = parse(
      z.object({
        currentValue: z.number(),
        name: z.string().min(1).optional(),
        targetValue: z.number().optional(),
        unit: z.string().nullable().optional(),
        note: z.string().optional(),
      }),
      req.body,
    );
    const existing = await one<any>('SELECT * FROM goal_targets WHERE id=$1 AND goal_id=$2', [targetId, goalId]);
    if (!existing) throw notFound('Key result not found');
    const target = await one<any>(
      `UPDATE goal_targets SET current_value=$1,
         name=coalesce($2, name), target_value=coalesce($3, target_value),
         unit=coalesce($4, unit), updated_at=now()
       WHERE id=$5 RETURNING *`,
      [body.currentValue, body.name ?? null, body.targetValue ?? null, body.unit ?? null, targetId],
    );
    await logActivity({
      workspaceId: goal.workspace_id, entityType: 'goal', entityId: goalId, actorId: req.user.sub,
      verb: 'goal.checkin',
      newValue: { targetId, currentValue: body.currentValue, note: body.note ?? null },
    });
    return target;
  });

  app.get('/goals/:id/progress', { preHandler: [app.authenticate] }, async (req) => {
    const goalId = uuidParam((req.params as any).id);
    const goal = await one<any>('SELECT * FROM goals WHERE id=$1 AND deleted_at IS NULL', [goalId]);
    if (!goal) throw notFound();
    await requireWorkspaceAccess(req.user.sub, goal.workspace_id, 'edit');
    const targets = await q<any>('SELECT * FROM goal_targets WHERE goal_id=$1', [goalId]);
    for (const target of targets) {
      if (target.target_type === 'task_progress' && target.source?.listId) {
        const stats = await one<any>(
          `SELECT count(*) AS total,
                  count(*) FILTER (WHERE s.bucket IN ('done','closed')) AS done
           FROM tasks t LEFT JOIN statuses s ON s.id=t.status_id
           WHERE t.primary_list_id=$1 AND t.deleted_at IS NULL`,
          [target.source.listId],
        );
        if (stats?.total) {
          const pct = Math.round((Number(stats.done) / Number(stats.total)) * 100);
          await q('UPDATE goal_targets SET current_value=$1, updated_at=now() WHERE id=$2', [pct, target.id]);
          target.current_value = pct;
        }
      }
    }
    return { targets };
  });

  // ── Time tracking ─────────────────────────────────────────────────────────
  app.get('/time/active', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId?: string };
    if (workspaceId) await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    const entry = await one<any>(
      `SELECT te.*, t.title, t.custom_id FROM time_entries te JOIN tasks t ON t.id=te.task_id
       WHERE te.user_id=$1 AND te.ended_at IS NULL AND ($2::uuid IS NULL OR te.workspace_id=$2)`, [req.user.sub, workspaceId ?? null],
    );
    if (entry && !workspaceId) await requireWorkspaceAccess(req.user.sub, entry.workspace_id, 'edit');
    return { entry };
  });

  app.post('/time/start', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(z.object({ taskId: z.coerce.number(), billable: z.boolean().optional(), notes: z.string().optional() }), req.body);
    const { task } = await requireTaskAccess(req.user.sub, body.taskId, 'edit');
    await q('UPDATE time_entries SET ended_at=now(), duration_seconds=extract(epoch FROM (now()-started_at))::int WHERE user_id=$1 AND ended_at IS NULL', [req.user.sub]);
    return one(
      `INSERT INTO time_entries (workspace_id, task_id, user_id, billable, notes, source)
       VALUES ($1,$2,$3,$4,$5,'timer') RETURNING *`,
      [task.workspace_id, body.taskId, req.user.sub, body.billable ?? true, body.notes ?? null],
    );
  });

  app.post('/time/stop', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId?: string };
    if (workspaceId) await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    const entry = await one<any>('SELECT * FROM time_entries WHERE user_id=$1 AND ended_at IS NULL AND ($2::uuid IS NULL OR workspace_id=$2)', [req.user.sub, workspaceId ?? null]);
    if (!entry) throw badRequest('No running timer');
    if (!workspaceId) await requireWorkspaceAccess(req.user.sub, entry.workspace_id, 'edit');
    const stopped = await one<any>(
      `UPDATE time_entries SET ended_at=now(),
         duration_seconds=greatest(1, extract(epoch FROM (now()-started_at))::int)
       WHERE id=$1 RETURNING *`, [entry.id],
    );
    await q('UPDATE tasks SET time_spent=time_spent+$1 WHERE id=$2', [stopped!.duration_seconds, entry.task_id]);
    return stopped;
  });

  app.post('/time/entries', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        taskId: z.coerce.number(), minutes: z.number().min(1).max(24 * 60 * 30),
        startedAt: z.string().optional(), billable: z.boolean().optional(), notes: z.string().optional(),
      }),
      req.body,
    );
    const { task } = await requireTaskAccess(req.user.sub, body.taskId, 'edit');
    const started = body.startedAt ? new Date(body.startedAt) : new Date();
    const ended = new Date(started.getTime() + body.minutes * 60_000);
    const entry = await one<any>(
      `INSERT INTO time_entries (workspace_id, task_id, user_id, started_at, ended_at, duration_seconds, billable, notes, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'manual') RETURNING *`,
      [task.workspace_id, body.taskId, req.user.sub, started, ended, body.minutes * 60, body.billable ?? true, body.notes ?? null],
    );
    await q('UPDATE tasks SET time_spent=time_spent+$1 WHERE id=$2', [body.minutes * 60, body.taskId]);
    return entry;
  });

  app.delete('/time/entries/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const entry = await one<{ workspace_id: string }>(
      'SELECT workspace_id FROM time_entries WHERE id=$1 AND user_id=$2 AND ended_at IS NOT NULL',
      [id, req.user.sub],
    );
    if (!entry) throw notFound('Completed time entry not found');
    await requireWorkspaceAccess(req.user.sub, entry.workspace_id, 'edit');
    await q(
      `WITH removed AS (
         DELETE FROM time_entries WHERE id=$1 AND user_id=$2 AND ended_at IS NOT NULL
         RETURNING task_id, duration_seconds
       )
       UPDATE tasks SET time_spent=greatest(0, time_spent-removed.duration_seconds)
       FROM removed WHERE tasks.id=removed.task_id`,
      [id, req.user.sub],
    );
    return { ok: true };
  });

  app.get('/timesheets', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, from, to, userId } = req.query as Record<string, string>;
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    const rows = await q<any>(
      `SELECT te.*, t.title, t.custom_id, u.name AS user_name, u.avatar_url
       FROM time_entries te JOIN tasks t ON t.id=te.task_id JOIN users u ON u.id=te.user_id
       WHERE te.workspace_id=$1 AND te.started_at >= $2 AND te.started_at <= $3
         AND ($4::uuid IS NULL OR te.user_id=$4)
       ORDER BY te.started_at DESC`,
      [workspaceId, from ?? new Date(Date.now() - 7 * 864e5), to ?? new Date(), userId ?? null],
    );
    const total = rows.reduce((a, r) => a + Number(r.duration_seconds), 0);
    const billable = rows.filter((r) => r.billable).reduce((a, r) => a + Number(r.duration_seconds), 0);
    const byUser = Object.values(
      rows.reduce((acc: Record<string, any>, r) => {
        acc[r.user_id] ??= { userId: r.user_id, name: r.user_name, seconds: 0, billable: 0 };
        acc[r.user_id].seconds += Number(r.duration_seconds);
        if (r.billable) acc[r.user_id].billable += Number(r.duration_seconds);
        return acc;
      }, {}),
    );
    return { entries: rows, totalSeconds: total, billableSeconds: billable, byUser };
  });

  app.get('/timesheets/export', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, from, to } = req.query as Record<string, string>;
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    const rows = await q<any>(
      `SELECT te.started_at, u.name, t.custom_id, t.title, te.duration_seconds, te.billable, te.notes
       FROM time_entries te JOIN tasks t ON t.id=te.task_id JOIN users u ON u.id=te.user_id
       WHERE te.workspace_id=$1 AND te.started_at >= $2 AND te.started_at <= $3
       ORDER BY te.started_at DESC`,
      [workspaceId, from ?? new Date(Date.now() - 30 * 864e5), to ?? new Date()],
    );
    const header = 'date,user,task_id,task,minutes,billable,notes';
    const csv = [
      header,
      ...rows.map((r) =>
        [
          new Date(r.started_at).toISOString(), JSON.stringify(r.name), r.custom_id,
          JSON.stringify(r.title), (Number(r.duration_seconds) / 60).toFixed(2),
          r.billable ? 'yes' : 'no', JSON.stringify(r.notes ?? ''),
        ].join(','),
      ),
    ].join('\n');
    return { filename: 'ynk-timesheet.csv', content: csv, mime: 'text/csv' };
  });

  // ── Workload / capacity ──────────────────────────────────────────────────
  app.get('/reports/recurring-templates', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, search } = parse(z.object({
      workspaceId: z.string().uuid(), search: z.string().trim().max(120).default(''),
    }), req.query);
    const access = await requireLeadership(req.user.sub, workspaceId);
    if (access.features.tasks === false) throw forbidden('Tasks are disabled for your role');
    const lists = await visibleListIds(req.user.sub, workspaceId);
    return q(
      `SELECT t.id,t.title,t.custom_id,r.next_run_at FROM recurring_rules r JOIN tasks t ON t.id=r.task_id
       WHERE t.workspace_id=$1 AND t.primary_list_id=ANY($2::uuid[]) AND t.deleted_at IS NULL AND r.active
         AND (strpos(lower(t.title),lower($3))>0 OR strpos(lower(t.custom_id),lower($3))>0 OR $3='')
       ORDER BY t.title,t.id LIMIT 51`, [workspaceId, lists, search],
    );
  });

  app.get('/reports/workload', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, spaceId, from, to } = parse(z.object({
      workspaceId: z.string().uuid(), spaceId: z.string().uuid().optional(),
      from: z.string().date().optional(), to: z.string().date().optional(),
    }), req.query);
    await requireLeadership(req.user.sub, workspaceId);
    const listIds = await visibleListIds(req.user.sub, workspaceId);
    const start = from ?? new Date().toISOString().slice(0, 10);
    const end = to ?? new Date(Date.parse(start) + 6 * 864e5).toISOString().slice(0, 10);
    const days = (Date.parse(end) - Date.parse(start)) / 864e5 + 1;
    if (days < 1 || days > 366) throw badRequest('Choose a capacity period of up to one year');
    const weekdays = Array.from({ length: days }, (_, day) => new Date(Date.parse(start) + day * 864e5).getUTCDay())
      .filter((day) => day > 0 && day < 6).length;
    const members = await q<any>(
      `SELECT u.id, u.name, u.avatar_url, wm.capacity_hours_day, wm.points_per_sprint, wm.role
       FROM workspace_members wm JOIN users u ON u.id=wm.user_id
       WHERE wm.workspace_id=$1 AND wm.status='active' AND u.deleted_at IS NULL ORDER BY u.name`,
      [workspaceId],
    );
    const tasks = await q<any>(
      `SELECT t.id, t.title, t.due_date, t.time_estimate, t.sprint_points, t.priority,
              s.name AS status_name, s.color AS status_color,
              (SELECT array_agg(a.user_id) FROM task_assignees a WHERE a.task_id=t.id) AS assignees
       FROM tasks t
       JOIN lists l ON l.id=t.primary_list_id
       LEFT JOIN statuses s ON s.id=t.status_id
       WHERE t.workspace_id=$1 AND t.deleted_at IS NULL AND t.completed_at IS NULL
         AND ($2::uuid IS NULL OR l.space_id=$2) AND l.id=ANY($3::uuid[])
         AND (t.due_date IS NULL OR t.due_date::date <= $4::date)
       ORDER BY t.due_date NULLS LAST,t.id`,
      [workspaceId, spaceId ?? null, listIds, end],
    );
    const workload = members.map((m) => {
      const mine = tasks.filter((t) => (t.assignees ?? []).includes(m.id));
      const estimateMinutes = mine.reduce((a, t) => a + Number(t.time_estimate ?? 0), 0);
      const capacityMinutes = Number(m.capacity_hours_day) * 60 * weekdays;
      return {
        userId: m.id, name: m.name, avatarUrl: m.avatar_url, role: m.role,
        taskCount: mine.length,
        points: mine.reduce((a, t) => a + Number(t.sprint_points ?? 0), 0),
        estimateMinutes, capacityMinutes,
        utilization: capacityMinutes ? Math.round((estimateMinutes / capacityMinutes) * 100) : 0,
        tasks: mine.slice(0, 20),
      };
    });
    return { workload, range: { from: start, to: end } };
  });

  // ── Reporting for dashboard widgets ──────────────────────────────────────
  app.get('/reports/chart', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, groupBy, listId, spaceId, metric } = req.query as Record<string, string>;
    await requireLeadership(req.user.sub, workspaceId);
    const listIds = await visibleListIds(req.user.sub, workspaceId);
    const groupColumn =
      groupBy === 'priority' ? 't.priority' :
      groupBy === 'task_type' ? 't.task_type' :
      groupBy === 'assignee' ? 'u.name' :
      groupBy === 'list' ? 'l.name' :
      groupBy === 'status' ? 's.name' : "'All'";
    const joinAssignee = groupBy === 'assignee' ? 'LEFT JOIN task_assignees ta ON ta.task_id=t.id LEFT JOIN users u ON u.id=ta.user_id' : '';
    const rows = await q<any>(
      `SELECT ${groupColumn} AS label,
              count(*) AS count,
              coalesce(sum(t.time_estimate),0) AS minutes,
              coalesce(sum(t.sprint_points),0) AS points
       FROM tasks t
       JOIN lists l ON l.id=t.primary_list_id
       LEFT JOIN statuses s ON s.id=t.status_id
       ${joinAssignee}
       WHERE t.workspace_id=$1 AND t.deleted_at IS NULL
         AND ($2::uuid IS NULL OR t.primary_list_id=$2)
         AND ($3::uuid IS NULL OR l.space_id=$3) AND l.id=ANY($4::uuid[])
       GROUP BY 1 ORDER BY count DESC LIMIT 20`,
      [workspaceId, listId ?? null, spaceId ?? null, listIds],
    );
    const valueKey = metric === 'minutes' ? 'minutes' : metric === 'points' ? 'points' : 'count';
    return {
      data: rows.map((r) => ({ label: r.label ?? 'None', value: Number(r[valueKey]), count: Number(r.count) })),
    };
  });

  app.get('/reports/overview', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, spaceId } = req.query as Record<string, string>;
    await requireLeadership(req.user.sub, workspaceId);
    const listIds = await visibleListIds(req.user.sub, workspaceId);
    const stats = await one<any>(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE s.bucket IN ('done','closed')) AS done,
              count(*) FILTER (WHERE t.due_date < now() AND t.completed_at IS NULL) AS overdue,
              count(*) FILTER (WHERE t.priority IN ('urgent','high')) AS high_priority,
              coalesce(sum(t.time_estimate),0) AS estimate_minutes
       FROM tasks t JOIN lists l ON l.id=t.primary_list_id
       LEFT JOIN statuses s ON s.id=t.status_id
       WHERE t.workspace_id=$1 AND t.deleted_at IS NULL AND ($2::uuid IS NULL OR l.space_id=$2)
         AND l.id=ANY($3::uuid[])`,
      [workspaceId, spaceId ?? null, listIds],
    );
    const [statusBreakdown, prio, activity, velocity] = await Promise.all([
      q(`SELECT s.name AS label, s.color, count(t.id) AS count FROM statuses s
         JOIN tasks t ON t.status_id=s.id AND t.deleted_at IS NULL AND t.primary_list_id=ANY($2::uuid[])
         WHERE s.workspace_id=$1 GROUP BY s.id, s.name, s.color ORDER BY s.position`,
        [workspaceId, listIds]),
      q(`SELECT priority AS label, count(*) AS count FROM tasks
         WHERE workspace_id=$1 AND deleted_at IS NULL AND primary_list_id=ANY($2::uuid[]) GROUP BY priority`, [workspaceId, listIds]),
      q(`SELECT date_trunc('day', created_at)::date AS day, count(*) AS count
         FROM activity_events WHERE workspace_id=$1 AND created_at > now() - interval '14 days'
         GROUP BY 1 ORDER BY 1`, [workspaceId]),
      q(`SELECT s.name AS label, s.points_committed AS committed, s.points_completed AS completed
         FROM sprints s WHERE s.workspace_id=$1 AND s.status='completed'
         ORDER BY s.start_date DESC LIMIT 6`, [workspaceId]),
    ]);
    return {
      totals: {
        ...stats,
        completionRate: stats.total ? Math.round((Number(stats.done) / Number(stats.total)) * 100) : 0,
        trackedSeconds: Number((await one<any>(
          `SELECT coalesce(sum(te.duration_seconds),0) AS s FROM time_entries te JOIN tasks t ON t.id=te.task_id
           WHERE te.workspace_id=$1 AND t.primary_list_id=ANY($2::uuid[])`, [workspaceId, listIds],
        ))?.s ?? 0),
      },
      statusBreakdown,
      priorityBreakdown: prio,
      activity,
      velocity: velocity.reverse(),
    };
  });

  app.get('/reports/time-leaderboard', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, days } = req.query as Record<string, string>;
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    const rows = await q(
      `SELECT u.id, u.name, u.avatar_url, coalesce(sum(te.duration_seconds),0) AS seconds,
              coalesce(sum(te.duration_seconds) FILTER (WHERE te.billable),0) AS billable
       FROM users u
       JOIN workspace_members wm ON wm.user_id=u.id AND wm.workspace_id=$1
       LEFT JOIN time_entries te ON te.user_id=u.id AND te.workspace_id=$1
         AND te.started_at > now() - ($2 || ' days')::interval
       GROUP BY u.id, u.name, u.avatar_url ORDER BY seconds DESC`,
      [workspaceId, Number(days ?? 7)],
    );
    return rows;
  });

  app.get('/reports/portfolio', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    return q(
      `SELECT l.id, l.name, sp.name AS space_name, sp.color AS space_color,
              count(t.id) AS total,
              count(*) FILTER (WHERE s.bucket IN ('done','closed')) AS done,
              count(*) FILTER (WHERE t.due_date < now() AND t.completed_at IS NULL) AS overdue,
              coalesce(sum(t.sprint_points),0) AS points
       FROM lists l JOIN spaces sp ON sp.id=l.space_id
       LEFT JOIN tasks t ON t.primary_list_id=l.id AND t.deleted_at IS NULL
       LEFT JOIN statuses s ON s.id=t.status_id
       WHERE l.workspace_id=$1 AND l.deleted_at IS NULL
       GROUP BY l.id, l.name, sp.name, sp.color ORDER BY sp.name, l.name`,
      [workspaceId],
    );
  });
}
