import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q, tx } from '../db';
import { badRequest, notFound, parse, richTextToPlain, uuidParam } from '../lib/http';
import { requireChannelAccess, requireScopeAccess, requireTaskAccess, requireWorkspaceAccess } from '../lib/permissions';
import { forbidden } from '../lib/http';
import { logActivity, mentionTargets, notify } from '../lib/activity';
import { emitToChannelAudience } from '../realtime/bus';
import { createTask } from '../lib/tasks';
import { env } from '../env';

/** Load a message and make sure the caller can see the channel it lives in. */
async function loadMessageFor(userId: string, id: string, need: 'view' | 'comment' | 'edit' = 'comment') {
  const message = await one<any>('SELECT * FROM messages WHERE id=$1 AND deleted_at IS NULL', [id]);
  if (!message) throw notFound();
  if (message.channel_id) {
    const channel = await one<any>('SELECT * FROM channels WHERE id=$1', [message.channel_id]);
    if (channel) await requireChannelAccess(userId, channel, need);
    else await requireWorkspaceAccess(userId, message.workspace_id, need);
  } else {
    await requireWorkspaceAccess(userId, message.workspace_id, need);
  }
  return message;
}

/** The channel row for a message (falls back to a public, workspace-wide audience). */
async function channelOf(message: any) {
  const ch = message.channel_id ? await one<any>('SELECT * FROM channels WHERE id=$1', [message.channel_id]) : null;
  return ch ?? { id: message.channel_id ?? '', workspace_id: message.workspace_id };
}

/** Only real members of the workspace may be added to a channel. */
async function onlyWorkspaceMembers(workspaceId: string, userIds: string[]): Promise<string[]> {
  if (!userIds.length) return [];
  const rows = await q<{ user_id: string }>(
    `SELECT user_id FROM workspace_members WHERE workspace_id=$1 AND status='active' AND user_id = ANY($2::uuid[])`,
    [workspaceId, userIds],
  );
  return rows.map((r) => r.user_id);
}

export default async function chatRoutes(app: FastifyInstance) {
  // ── Channels ──────────────────────────────────────────────────────────────
  app.get('/channels', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    const channels = await q<any>(
      `SELECT c.*,
              (SELECT count(*) FROM channel_members m WHERE m.channel_id=c.id) AS member_count,
              (SELECT count(*) FROM messages msg
                 WHERE msg.channel_id=c.id AND msg.created_at > coalesce(
                   (SELECT last_read_at FROM channel_members WHERE channel_id=c.id AND user_id=$2), 'epoch')) AS unread,
              (SELECT row_to_json(last) FROM (
                 SELECT m2.body_text, m2.created_at, u.name AS author
                 FROM messages m2 LEFT JOIN users u ON u.id=m2.author_id
                 WHERE m2.channel_id=c.id AND m2.deleted_at IS NULL
                 ORDER BY m2.created_at DESC LIMIT 1) last) AS last_message
       FROM channels c
       WHERE c.workspace_id=$1 AND c.archived_at IS NULL
         AND (NOT c.is_private OR EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=$2))
       ORDER BY c.kind, c.name`,
      [workspaceId, req.user.sub],
    );
    return { channels };
  });

  app.post('/channels', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), name: z.string().min(1),
        kind: z.enum(['channel', 'dm', 'group_dm', 'post']).optional(),
        isPrivate: z.boolean().optional(), topic: z.string().optional(),
        spaceId: z.string().uuid().nullable().optional(), memberIds: z.array(z.string().uuid()).optional(),
      }),
      req.body,
    );
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'edit');
    if (body.spaceId) await requireScopeAccess(req.user.sub, { workspaceId: body.workspaceId, spaceId: body.spaceId }, 'edit');
    const channel = await one<any>(
      `INSERT INTO channels (workspace_id, space_id, name, kind, topic, is_private, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [body.workspaceId, body.spaceId ?? null, body.name, body.kind ?? 'channel', body.topic ?? null, body.isPrivate ?? false, req.user.sub],
    );
    const members = new Set([req.user.sub, ...(await onlyWorkspaceMembers(body.workspaceId, body.memberIds ?? []))]);
    for (const userId of members) {
      await q('INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [channel!.id, userId]);
    }
    return channel;
  });

  app.post('/channels/:id/members', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const channel = await one<any>('SELECT * FROM channels WHERE id=$1', [id]);
    if (!channel) throw notFound();
    const access = await requireChannelAccess(req.user.sub, channel, 'edit');
    if (channel.kind === 'dm') throw forbidden('Members cannot be added to a direct message');
    if (channel.is_private && channel.created_by !== req.user.sub && access.role !== 'owner' && access.role !== 'admin') {
      throw forbidden('Only the channel creator or a workspace admin can add people to a private channel');
    }
    const body = parse(z.object({ userIds: z.array(z.string().uuid()).max(100) }), req.body);
    for (const userId of await onlyWorkspaceMembers(channel.workspace_id, body.userIds)) {
      await q('INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, userId]);
    }
    return { ok: true };
  });

  // ── Messages ──────────────────────────────────────────────────────────────
  app.get('/channels/:id/messages', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const channel = await one<any>('SELECT * FROM channels WHERE id=$1', [id]);
    if (!channel) throw notFound();
    await requireChannelAccess(req.user.sub, channel, 'view');
    const { before, limit } = req.query as { before?: string; limit?: string };
    const messages = await q<any>(
      `SELECT m.*, u.name AS author_name, u.avatar_url AS author_avatar,
              (SELECT coalesce(json_agg(json_build_object('emoji', r.emoji, 'userId', r.user_id)), '[]'::json)
                 FROM message_reactions r WHERE r.message_id=m.id) AS reactions,
              (SELECT count(*) FROM messages replies WHERE replies.parent_message_id=m.id AND replies.deleted_at IS NULL) AS reply_count,
              t.title AS task_title, t.custom_id AS task_custom_id
       FROM messages m LEFT JOIN users u ON u.id=m.author_id
       LEFT JOIN tasks t ON t.id=m.task_id
       WHERE m.channel_id=$1 AND m.deleted_at IS NULL
         AND ($2::timestamptz IS NULL OR m.created_at < $2)
       ORDER BY m.created_at DESC LIMIT $3`,
      [id, before ?? null, Math.min(Number(limit ?? 80), 200)],
    );
    await q('UPDATE channel_members SET last_read_at=now() WHERE channel_id=$1 AND user_id=$2', [id, req.user.sub]);
    return { messages: messages.reverse() };
  });

  app.post('/channels/:id/messages', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const channel = await one<any>('SELECT * FROM channels WHERE id=$1', [id]);
    if (!channel) throw notFound();
    await requireChannelAccess(req.user.sub, channel, 'comment');
    const body = parse(
      z.object({
        text: z.string().min(1).max(20_000),
        parentMessageId: z.string().uuid().nullable().optional(),
        taskId: z.coerce.number().nullable().optional(),
        kind: z.enum(['message', 'post', 'system']).optional(),
      }),
      req.body,
    );
    if (body.taskId) {
      const { task } = await requireTaskAccess(req.user.sub, body.taskId, 'view');
      if (task.workspace_id !== channel.workspace_id) throw notFound('Task not found');
    }
    if (body.parentMessageId) {
      const parent = await one<any>('SELECT 1 AS ok FROM messages WHERE id=$1 AND channel_id=$2', [body.parentMessageId, id]);
      if (!parent) throw notFound('Parent message not found');
    }
    const message = await one<any>(
      `INSERT INTO messages (workspace_id, channel_id, parent_message_id, author_id, body, body_text, task_id, kind)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        channel.workspace_id, id, body.parentMessageId ?? null, req.user.sub,
        JSON.stringify({ text: body.text }), body.text, body.taskId ?? null, body.kind ?? 'message',
      ],
    );
    const author = await one<any>('SELECT name, avatar_url FROM users WHERE id=$1', [req.user.sub]);
    const mentions = await mentionTargets(channel.workspace_id, body.text);
    await notify({
      workspaceId: channel.workspace_id, userIds: mentions.filter((m) => m !== req.user.sub),
      kind: 'mention', title: `${author?.name} mentioned you in #${channel.name}`,
      body: body.text.slice(0, 240), entityType: 'channel', entityId: id, actorId: req.user.sub,
    });
    const emitted = { ...message, author_name: author?.name, author_avatar: author?.avatar_url, reactions: [] };
    await emitToChannelAudience(channel, 'message.created', { channelId: id, message: emitted });
    if (body.parentMessageId) {
      const parent = await one<any>('SELECT author_id FROM messages WHERE id=$1', [body.parentMessageId]);
      if (parent?.author_id && parent.author_id !== req.user.sub) {
        await notify({
          workspaceId: channel.workspace_id, userIds: [parent.author_id], kind: 'comment',
          title: `${author?.name} replied to your message`, body: body.text.slice(0, 240),
          entityType: 'channel', entityId: id, actorId: req.user.sub,
        });
      }
    }
    return emitted;
  });

  app.patch('/messages/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const message = await one<any>('SELECT * FROM messages WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!message) throw notFound();
    if (message.author_id !== req.user.sub) throw badRequest('You can only edit your own messages');
    await loadMessageFor(req.user.sub, id, 'comment');
    const body = parse(z.object({ text: z.string().min(1).max(20_000) }), req.body);
    await q('UPDATE messages SET body=$1::jsonb, body_text=$2, edited_at=now() WHERE id=$3', [
      JSON.stringify({ text: body.text }), body.text, id,
    ]);
    await emitToChannelAudience(await channelOf(message), 'message.updated', { channelId: message.channel_id, messageId: id, text: body.text });
    return { ok: true };
  });

  app.delete('/messages/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const message = await one<any>('SELECT * FROM messages WHERE id=$1', [id]);
    if (!message) throw notFound();
    if (message.author_id !== req.user.sub) {
      const access = await requireWorkspaceAccess(req.user.sub, message.workspace_id, 'edit');
      if (access.role !== 'owner' && access.role !== 'admin') throw forbidden('You can only delete your own messages');
    }
    await q('UPDATE messages SET deleted_at=now() WHERE id=$1', [id]);
    await emitToChannelAudience(await channelOf(message), 'message.deleted', { channelId: message.channel_id, messageId: id });
    return { ok: true };
  });

  app.post('/messages/:id/reactions', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const message = await loadMessageFor(req.user.sub, id, 'comment');
    const body = parse(z.object({ emoji: z.string().min(1).max(16) }), req.body);
    await q(
      `INSERT INTO message_reactions (message_id, user_id, emoji) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [id, req.user.sub, body.emoji],
    );
    await emitToChannelAudience(await channelOf(message), 'message.reaction', { channelId: message.channel_id, messageId: id, emoji: body.emoji });
    return { ok: true };
  });

  /** Convert any chat message into a tracked task in a list. */
  app.post('/messages/:id/to-task', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const message = await loadMessageFor(req.user.sub, id, 'view');
    const body = parse(
      z.object({
        listId: z.string().uuid(), title: z.string().optional(),
        assignees: z.array(z.string().uuid()).optional(),
        priority: z.enum(['urgent', 'high', 'normal', 'low', 'none']).optional(),
      }),
      req.body,
    );
    const list = await one<any>('SELECT space_id FROM lists WHERE id=$1', [body.listId]);
    if (!list) throw notFound('List not found');
    await requireScopeAccess(req.user.sub, { workspaceId: message.workspace_id, listId: body.listId, spaceId: list.space_id }, 'edit');
    const text = message.body_text ?? '';
    const task = await createTask({
      workspaceId: message.workspace_id, listId: body.listId, actorId: req.user.sub,
      fields: {
        title: body.title ?? text.split('\n')[0].slice(0, 140) ?? 'Task from chat',
        description: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text }] },
            { type: 'paragraph', content: [{ type: 'text', text: `From #chat message ${id}` }] },
          ],
        },
        priority: body.priority ?? 'normal',
      },
      assignees: body.assignees,
    });
    await q('UPDATE messages SET task_id=$1 WHERE id=$2', [task.id, id]);
    return task;
  });

  // ── SyncUps calls ─────────────────────────────────────────────────────────
  app.post('/calls', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(z.object({ workspaceId: z.string().uuid(), channelId: z.string().uuid().optional() }), req.body);
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'comment');
    if (body.channelId) {
      const ch = await one<any>('SELECT * FROM channels WHERE id=$1 AND workspace_id=$2', [body.channelId, body.workspaceId]);
      if (!ch) throw notFound('Channel not found');
      await requireChannelAccess(req.user.sub, ch, 'comment');
    }
    const call = await tx(async (client) => {
      if (body.channelId) {
        await client.query('SELECT id FROM channels WHERE id=$1 AND workspace_id=$2 FOR UPDATE', [body.channelId, body.workspaceId]);
        const { rows: [active] } = await client.query(
          `SELECT * FROM call_sessions WHERE workspace_id=$1 AND channel_id=$2 AND ended_at IS NULL
           ORDER BY started_at DESC LIMIT 1`, [body.workspaceId, body.channelId],
        );
        if (active) return active;
      }
      const { rows: [created] } = await client.query(
        `INSERT INTO call_sessions (workspace_id,channel_id,started_by)
         VALUES ($1,$2,$3) RETURNING *`, [body.workspaceId, body.channelId ?? null, req.user.sub],
      );
      return created;
    });
    return {
      call,
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: env.TURN_URL, username: env.TURN_USERNAME, credential: env.TURN_PASSWORD },
      ],
    };
  });

  app.post('/calls/:id/end', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const call = await one<any>('SELECT * FROM call_sessions WHERE id=$1', [id]);
    if (!call) throw notFound();
    const access = await requireWorkspaceAccess(req.user.sub, call.workspace_id, 'comment');
    if (call.started_by !== req.user.sub && access.role !== 'owner' && access.role !== 'admin') {
      throw forbidden('Only the person who started the call can end it');
    }
    await q('UPDATE call_sessions SET ended_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  app.post('/calls/:id/recording', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const call = await one<any>('SELECT * FROM call_sessions WHERE id=$1', [id]);
    if (!call) throw notFound();
    await requireWorkspaceAccess(req.user.sub, call.workspace_id, 'comment');
    const body = parse(z.object({ attachmentId: z.string().uuid() }), req.body);
    const att = await one<any>('SELECT storage_key FROM attachments WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL', [body.attachmentId, call.workspace_id]);
    if (!att) throw notFound();
    await q('UPDATE call_sessions SET recording_key=$1 WHERE id=$2', [att.storage_key, id]);
    const transcription = await one<any>(
      `INSERT INTO transcriptions (workspace_id, entity_type, entity_id, status)
       VALUES ($1,'call',$2,'queued') RETURNING id`,
      [call.workspace_id, id],
    );
    const { addJob, Q } = await import('../queues');
    await addJob(Q.transcription, 'transcribe-call', { transcriptionId: transcription!.id });
    await q('UPDATE call_sessions SET transcript_id=$1 WHERE id=$2', [transcription!.id, id]);
    return { ok: true, transcriptionId: transcription!.id };
  });

  // ── Notifications / unified inbox ────────────────────────────────────────
  app.get('/notifications', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, filter } = req.query as { workspaceId: string; filter?: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    const conditions: string[] = ['n.user_id=$2', 'n.cleared_at IS NULL'];
    if (filter === 'unread') conditions.push('n.read_at IS NULL');
    if (filter === 'important') conditions.push('n.important = true');
    if (filter === 'snoozed') conditions.push('n.snoozed_until > now()');
    const rows = await q(
      `SELECT n.*, u.name AS actor_name, u.avatar_url AS actor_avatar
       FROM notifications n LEFT JOIN users u ON u.id=n.actor_id
       WHERE n.workspace_id=$1 AND ${conditions.join(' AND ')}
       ORDER BY n.created_at DESC LIMIT 100`,
      [workspaceId, req.user.sub],
    );
    const counts = await one<any>(
      `SELECT count(*) FILTER (WHERE read_at IS NULL) AS unread,
              count(*) FILTER (WHERE important AND read_at IS NULL) AS important,
              count(*) FILTER (WHERE snoozed_until > now()) AS snoozed
       FROM notifications WHERE user_id=$1 AND workspace_id=$2 AND cleared_at IS NULL`,
      [req.user.sub, workspaceId],
    );
    return { notifications: rows, counts };
  });

  app.patch('/notifications/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const body = parse(
      z.object({
        read: z.boolean().optional(), important: z.boolean().optional(),
        cleared: z.boolean().optional(), snoozeMinutes: z.number().optional(),
      }),
      req.body,
    );
    if (body.read !== undefined) await q('UPDATE notifications SET read_at=$1 WHERE id=$2 AND user_id=$3', [body.read ? new Date() : null, id, req.user.sub]);
    if (body.important !== undefined) await q('UPDATE notifications SET important=$1 WHERE id=$2 AND user_id=$3', [body.important, id, req.user.sub]);
    if (body.cleared !== undefined) await q('UPDATE notifications SET cleared_at=$1 WHERE id=$2 AND user_id=$3', [body.cleared ? new Date() : null, id, req.user.sub]);
    if (body.snoozeMinutes) await q('UPDATE notifications SET snoozed_until=now() + ($1 || \' minutes\')::interval WHERE id=$2 AND user_id=$3', [body.snoozeMinutes, id, req.user.sub]);
    return { ok: true };
  });

  app.post('/notifications/read-all', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(z.object({ workspaceId: z.string().uuid() }), req.body);
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'view');
    await q('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND workspace_id=$2 AND read_at IS NULL', [req.user.sub, body.workspaceId]);
    return { ok: true };
  });

  app.get('/inbox/summary', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    const [assigned, mentions, due, unread, timeEntries] = await Promise.all([
      q(
        `SELECT t.id, t.custom_id, t.title, t.due_date, t.priority, t.status_id, s.name AS status_name, s.color AS status_color
         FROM tasks t JOIN task_assignees a ON a.task_id=t.id
         LEFT JOIN statuses s ON s.id=t.status_id
         WHERE t.workspace_id=$1 AND a.user_id=$2 AND t.deleted_at IS NULL AND t.completed_at IS NULL
           AND t.parent_task_id IS NULL
         ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.due_date NULLS LAST
         LIMIT 50`,
        [workspaceId, req.user.sub],
      ),
      q<{ id: string; body_text: string; entity_type: string; entity_id: string; created_at: string; author: string | null }>(
        `SELECT c.id, c.body_text, c.entity_type, c.entity_id, c.created_at, u.name AS author
         FROM comments c LEFT JOIN users u ON u.id=c.author_id
         WHERE c.workspace_id=$1 AND c.assigned_to=$2 AND c.entity_type='task'
           AND c.resolved=false AND c.deleted_at IS NULL
         ORDER BY c.created_at DESC LIMIT 30`,
        [workspaceId, req.user.sub],
      ),
      q(
        `SELECT t.id, t.custom_id, t.title, t.due_date, t.priority, s.name AS status_name, s.color AS status_color
         FROM tasks t JOIN task_assignees a ON a.task_id=t.id
         LEFT JOIN statuses s ON s.id=t.status_id
         WHERE t.workspace_id=$1 AND a.user_id=$2 AND t.deleted_at IS NULL AND t.completed_at IS NULL
           AND t.due_date IS NOT NULL AND t.due_date <= now() + interval '3 days'
         ORDER BY t.due_date LIMIT 30`,
        [workspaceId, req.user.sub],
      ),
      one<any>(
        `SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND workspace_id=$2
           AND read_at IS NULL AND cleared_at IS NULL`, [req.user.sub, workspaceId],
      ),
      q(
        `SELECT te.*, t.title, t.custom_id FROM time_entries te JOIN tasks t ON t.id=te.task_id
         WHERE te.user_id=$1 AND te.workspace_id=$2 ORDER BY te.started_at DESC LIMIT 10`,
        [req.user.sub, workspaceId],
      ),
    ]);
    const visibleComments = await Promise.all(mentions.map(async (comment) => {
      try {
        await requireTaskAccess(req.user.sub, Number(comment.entity_id), 'view');
        return comment;
      } catch (error) {
        if ([403, 404].includes((error as { statusCode?: number }).statusCode ?? 0)) return null;
        throw error;
      }
    }));
    return {
      myWork: assigned,
      assignedComments: visibleComments.filter(Boolean),
      dueSoon: due,
      unread: unread?.n ?? 0,
      recentTime: timeEntries,
    };
  });
}
