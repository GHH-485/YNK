import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q } from '../db';
import { badRequest, forbidden, notFound, parse, richTextToPlain, uuidParam } from '../lib/http';
import { escapeHtml } from '../lib/security';

/** Download names: no path separators, angle brackets, quotes or control characters. */
const safeFileName = (name: string) => (String(name || 'document').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').trim().slice(0, 100) || 'document');
import { requireDocAccess, requireTaskAccess, requireWorkspaceAccess, requireScopeAccess, visibleSpaceIds } from '../lib/permissions';
import { logActivity, mentionTargets, notify } from '../lib/activity';
import { emitToSpaceAudience, emitToWorkspace } from '../realtime/bus';
import { indexEntity } from '../services/ai';

export default async function collabRoutes(app: FastifyInstance) {
  // ── Comments ──────────────────────────────────────────────────────────────
  app.get('/comments', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, entityType, entityId, assignedTo } = req.query as Record<string, string>;
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    const rows = await q(
      `SELECT c.*, u.name AS author_name, u.avatar_url AS author_avatar,
              (SELECT coalesce(json_agg(json_build_object('emoji', r.emoji, 'userId', r.user_id)), '[]'::json)
                 FROM comment_reactions r WHERE r.comment_id=c.id) AS reactions
       FROM comments c LEFT JOIN users u ON u.id=c.author_id
       WHERE c.workspace_id=$1 AND ($2::text IS NULL OR c.entity_type=$2)
         AND ($3::text IS NULL OR c.entity_id=$3)
         AND ($4::uuid IS NULL OR c.assigned_to=$4)
         AND c.deleted_at IS NULL
       ORDER BY c.created_at`,
      [workspaceId, entityType ?? null, entityId ?? null, assignedTo ?? null],
    );
    return { comments: rows };
  });

  app.post('/comments', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(),
        entityType: z.enum(['task', 'doc', 'whiteboard', 'file', 'message']),
        entityId: z.string(),
        body: z.record(z.any()).optional(),
        text: z.string().optional(),
        parentCommentId: z.string().uuid().nullable().optional(),
        assignedTo: z.string().uuid().nullable().optional(),
        anchor: z.record(z.any()).optional(),
      }),
      req.body,
    );
    let audienceSpace: string | null = null;
    if (body.entityType === 'task') {
      const { task } = await requireTaskAccess(req.user.sub, Number(body.entityId), 'comment');
      body.workspaceId = task.workspace_id;
      audienceSpace = task.space_id ?? null;
    } else if (body.entityType === 'doc') {
      const { doc } = await requireDocAccess(req.user.sub, body.entityId, 'comment');
      body.workspaceId = doc.workspace_id;
      audienceSpace = doc.space_id ?? null;
    } else {
      await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'comment');
    }
    if (body.assignedTo) {
      if (body.entityType === 'task') await requireTaskAccess(body.assignedTo, Number(body.entityId), 'comment');
      else if (body.entityType === 'doc') await requireDocAccess(body.assignedTo, body.entityId, 'comment');
      else await requireWorkspaceAccess(body.assignedTo, body.workspaceId, 'comment');
    }

    const doc =
      body.body ??
      { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: body.text ?? '' }] }] };
    const plain = body.text ?? richTextToPlain(doc);
    const comment = await one<any>(
      `INSERT INTO comments
        (workspace_id, entity_type, entity_id, parent_comment_id, author_id, body, body_text, assigned_to, anchor)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [
        body.workspaceId, body.entityType, body.entityId, body.parentCommentId ?? null,
        req.user.sub, JSON.stringify(doc), plain, body.assignedTo ?? null,
        body.anchor ? JSON.stringify(body.anchor) : null,
      ],
    );

    const author = await one<any>('SELECT name FROM users WHERE id=$1', [req.user.sub]);
    const mentions = await mentionTargets(body.workspaceId, plain);
    const targets = new Set(mentions);
    if (body.assignedTo) targets.add(body.assignedTo);
    if (body.entityType === 'task') {
      const watchers = await q<{ user_id: string }>(
        `SELECT user_id FROM task_watchers WHERE task_id=$1
         UNION SELECT user_id FROM task_assignees WHERE task_id=$1`,
        [Number(body.entityId)],
      );
      watchers.forEach((w) => targets.add(w.user_id));
    }
    targets.delete(req.user.sub);

    if (targets.size) {
      await notify({
        workspaceId: body.workspaceId, userIds: [...targets],
        kind: body.assignedTo ? 'assignment' : mentions.length ? 'mention' : 'comment',
        title: `${author?.name ?? 'Someone'} commented${body.assignedTo ? ' and assigned you' : ''}`,
        body: plain.slice(0, 240), entityType: body.entityType, entityId: body.entityId,
        actorId: req.user.sub, important: Boolean(body.assignedTo),
      });
    }
    await logActivity({
      workspaceId: body.workspaceId, entityType: body.entityType, entityId: body.entityId,
      actorId: req.user.sub, verb: 'comment.created', newValue: { excerpt: plain.slice(0, 200) },
    });
    await emitToSpaceAudience(body.workspaceId, audienceSpace, 'comment.created', {
      entityType: body.entityType, entityId: body.entityId, comment,
    });
    return comment;
  });

  app.patch('/comments/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const comment = await one<any>('SELECT * FROM comments WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!comment) throw notFound();
    const access = await requireWorkspaceAccess(req.user.sub, comment.workspace_id, 'comment');
    const isModerator = access.role === 'owner' || access.role === 'admin';
    const body = parse(
      z.object({
        text: z.string().optional(), body: z.record(z.any()).optional(),
        resolved: z.boolean().optional(), assignedTo: z.string().uuid().nullable().optional(),
      }),
      req.body,
    );
    if ((body.text !== undefined || body.body !== undefined) && comment.author_id !== req.user.sub && !isModerator) {
      throw forbidden('You can only edit your own comments');
    }
    if (body.text !== undefined) {
      await q('UPDATE comments SET body_text=$1 WHERE id=$2', [body.text, id]);
      const doc = body.body ?? {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: body.text }] }],
      };
      await q('UPDATE comments SET body=$1::jsonb WHERE id=$2', [JSON.stringify(doc), id]);
    }
    if (body.resolved !== undefined) {
      await q('UPDATE comments SET resolved=$1, resolved_at=$2, resolved_by=$3 WHERE id=$4', [
        body.resolved, body.resolved ? new Date() : null, body.resolved ? req.user.sub : null, id,
      ]);
    }
    if (body.assignedTo !== undefined) {
      await q('UPDATE comments SET assigned_to=$1 WHERE id=$2', [body.assignedTo, id]);
      if (body.assignedTo) {
        await notify({
          workspaceId: comment.workspace_id, userIds: [body.assignedTo], kind: 'assignment',
          title: 'A comment approval was assigned to you', body: comment.body_text?.slice(0, 200),
          entityType: comment.entity_type, entityId: comment.entity_id, actorId: req.user.sub, important: true,
        });
      }
    }
    return one('SELECT * FROM comments WHERE id=$1', [id]);
  });

  app.delete('/comments/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const comment = await one<any>('SELECT * FROM comments WHERE id=$1', [id]);
    if (!comment) throw notFound();
    const access = await requireWorkspaceAccess(req.user.sub, comment.workspace_id, 'comment');
    if (comment.author_id !== req.user.sub && access.role !== 'owner' && access.role !== 'admin') {
      throw forbidden('You can only delete your own comments');
    }
    await q('UPDATE comments SET deleted_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  app.post('/comments/:id/reactions', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const comment = await one<any>('SELECT workspace_id FROM comments WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!comment) throw notFound();
    await requireWorkspaceAccess(req.user.sub, comment.workspace_id, 'comment');
    const body = parse(z.object({ emoji: z.string().min(1).max(16) }), req.body);
    await q(
      `INSERT INTO comment_reactions (comment_id, user_id, emoji) VALUES ($1,$2,$3)
       ON CONFLICT DO NOTHING`,
      [id, req.user.sub, body.emoji],
    );
    return { ok: true };
  });

  // ── Activity ──────────────────────────────────────────────────────────────
  app.get('/activity', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, entityType, entityId, limit } = req.query as Record<string, string>;
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    return q(
      `SELECT a.*, u.name AS actor_name, u.avatar_url AS actor_avatar
       FROM activity_events a LEFT JOIN users u ON u.id=a.actor_id
       WHERE a.workspace_id=$1 AND ($2::text IS NULL OR a.entity_type=$2)
         AND ($3::text IS NULL OR a.entity_id=$3)
       ORDER BY a.created_at DESC LIMIT $4`,
      [workspaceId, entityType ?? null, entityId ?? null, Math.min(Number(limit ?? 100), 500)],
    );
  });

  // ── Docs ──────────────────────────────────────────────────────────────────
  app.get('/docs', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, spaceId } = req.query as Record<string, string>;
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    const spaces = await visibleSpaceIds(req.user.sub, workspaceId);
    return q(
      `SELECT d.id, d.parent_doc_id, d.title, d.icon, d.cover_url, d.is_wiki, d.verified,
              d.verify_expires_at, d.updated_at, d.space_id, d.path::text AS path,
              u.name AS updated_by_name,
              (SELECT count(*) FROM doc_links l WHERE l.source_doc_id=d.id) AS link_count
       FROM docs d LEFT JOIN users u ON u.id=d.updated_by
       WHERE d.workspace_id=$1 AND d.deleted_at IS NULL AND ($2::uuid IS NULL OR d.space_id=$2)
         AND (d.space_id IS NULL OR d.space_id=ANY($3::uuid[]))
       ORDER BY d.title`,
      [workspaceId, spaceId ?? null, spaces],
    );
  });

  app.post('/docs', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({
        workspaceId: z.string().uuid(), spaceId: z.string().uuid().nullable().optional(),
        parentDocId: z.string().uuid().nullable().optional(), title: z.string().optional(),
        icon: z.string().optional(), isWiki: z.boolean().optional(),
      }),
      req.body,
    );
    if (body.spaceId) await requireScopeAccess(req.user.sub, { workspaceId: body.workspaceId, spaceId: body.spaceId }, 'edit');
    else await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'edit');
    if (body.parentDocId) {
      const parent = await one<any>('SELECT 1 AS ok FROM docs WHERE id=$1 AND workspace_id=$2', [body.parentDocId, body.workspaceId]);
      if (!parent) throw notFound('Parent document not found');
    }
    return one(
      `INSERT INTO docs (workspace_id, space_id, parent_doc_id, title, icon, is_wiki, path, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,''::ltree,$7,$7) RETURNING *`,
      [
        body.workspaceId, body.spaceId ?? null, body.parentDocId ?? null,
        body.title ?? 'Untitled', body.icon ?? null, body.isWiki ?? false, req.user.sub,
      ],
    );
  });

  app.get('/docs/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const { doc } = await requireDocAccess(req.user.sub, id, 'view');
    const [children, backlinks, versions] = await Promise.all([
      q('SELECT id, title, icon FROM docs WHERE parent_doc_id=$1 AND deleted_at IS NULL ORDER BY title', [id]),
      q(
        `SELECT d.id, d.title FROM doc_links l JOIN docs d ON d.id=l.source_doc_id WHERE l.target_doc_id=$1`, [id],
      ),
      q('SELECT id, label, created_at, created_by FROM doc_versions WHERE doc_id=$1 ORDER BY created_at DESC LIMIT 20', [id]),
    ]);
    return {
      ...doc,
      contentState: doc.content_state ? Buffer.from(doc.content_state).toString('base64') : null,
      children,
      backlinks,
      versions,
    };
  });

  app.patch('/docs/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const { doc } = await requireDocAccess(req.user.sub, id, 'edit');
    const body = parse(
      z.object({
        title: z.string().optional(), icon: z.string().nullable().optional(),
        coverUrl: z.string().nullable().optional(), isWiki: z.boolean().optional(),
        parentDocId: z.string().uuid().nullable().optional(), spaceId: z.string().uuid().nullable().optional(),
        contentState: z.string().optional(), contentText: z.string().optional(),
        linkedDocIds: z.array(z.string().uuid()).optional(),
      }),
      req.body,
    );
    if (body.title !== undefined) await q('UPDATE docs SET title=$1 WHERE id=$2', [body.title, id]);
    if (body.icon !== undefined) await q('UPDATE docs SET icon=$1 WHERE id=$2', [body.icon, id]);
    if (body.coverUrl !== undefined) await q('UPDATE docs SET cover_url=$1 WHERE id=$2', [body.coverUrl, id]);
    if (body.isWiki !== undefined) await q('UPDATE docs SET is_wiki=$1 WHERE id=$2', [body.isWiki, id]);
    if (body.parentDocId !== undefined) await q('UPDATE docs SET parent_doc_id=$1 WHERE id=$2', [body.parentDocId, id]);
    if (body.spaceId !== undefined) await q('UPDATE docs SET space_id=$1 WHERE id=$2', [body.spaceId, id]);
    if (body.contentState !== undefined) {
      await q('UPDATE docs SET content_state=$1 WHERE id=$2', [Buffer.from(body.contentState, 'base64'), id]);
    }
    if (body.contentText !== undefined) {
      await q('UPDATE docs SET content_text=$1, updated_by=$2 WHERE id=$3', [body.contentText, req.user.sub, id]);
      void indexEntity({
        workspaceId: doc.workspace_id, entityType: 'doc', entityId: id,
        text: `${body.title ?? doc.title}\n${body.contentText}`,
        metadata: { verified: doc.verified },
      }).catch(() => undefined);
    }
    if (body.linkedDocIds) {
      await q('DELETE FROM doc_links WHERE source_doc_id=$1', [id]);
      for (const target of body.linkedDocIds) {
        await q('INSERT INTO doc_links (source_doc_id, target_doc_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, target]);
      }
    }
    await emitToSpaceAudience(doc.workspace_id, doc.space_id ?? null, 'doc.updated', { docId: id, by: req.user.sub });
    return one('SELECT * FROM docs WHERE id=$1', [id]);
  });

  app.delete('/docs/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const { doc } = await requireDocAccess(req.user.sub, id, 'edit');
    await q('UPDATE docs SET deleted_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  app.post('/docs/:id/verify', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const { doc } = await requireDocAccess(req.user.sub, id, 'edit');
    const body = parse(z.object({ months: z.number().min(1).max(24).default(6) }), req.body ?? {});
    await q(
      `UPDATE docs SET verified=true, verified_by=$1,
         verify_expires_at = now() + ($2 || ' months')::interval WHERE id=$3`,
      [req.user.sub, body.months, id],
    );
    await logActivity({
      workspaceId: doc.workspace_id, entityType: 'doc', entityId: id, actorId: req.user.sub,
      verb: 'doc.verified', newValue: { months: body.months },
    });
    return one('SELECT * FROM docs WHERE id=$1', [id]);
  });

  app.post('/docs/:id/versions', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    await requireDocAccess(req.user.sub, id, 'edit');
    const body = parse(z.object({ label: z.string().optional() }), req.body ?? {});
    return one(
      `INSERT INTO doc_versions (doc_id, label, content_state, content_text, created_by)
       SELECT id, $1, content_state, content_text, $2 FROM docs WHERE id=$3 RETURNING id, created_at`,
      [body.label ?? 'Manual snapshot', req.user.sub, id],
    );
  });

  app.get('/docs/:id/export', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const { doc } = await requireDocAccess(req.user.sub, id, 'view');
    const { format } = req.query as { format?: string };
    if (format === 'html') {
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(doc.title)}</title>
<style>body{font-family:Inter,system-ui,sans-serif;max-width:760px;margin:48px auto;line-height:1.7;color:#111}
h1{font-size:32px} .badge{font-size:11px;border:1px solid #22c55e;color:#16a34a;padding:2px 8px;border-radius:999px}</style>
</head><body><h1>${escapeHtml(doc.title)}</h1>${doc.verified ? '<span class="badge">Verified wiki</span>' : ''}
<pre style="white-space:pre-wrap;font-family:inherit">${(doc.content_text ?? '').replace(/[<>&]/g, (c: string) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] as string))}</pre></body></html>`;
      return { filename: `${safeFileName(doc.title)}.html`, content: html, mime: 'text/html' };
    }
    return {
      filename: `${safeFileName(doc.title)}.md`,
      content: `# ${doc.title}\n\n${doc.content_text ?? ''}`,
      mime: 'text/markdown',
    };
  });

  // ── Whiteboards ───────────────────────────────────────────────────────────
  app.get('/whiteboards', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'edit');
    return q('SELECT id, title, space_id, updated_at FROM whiteboards WHERE workspace_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC', [workspaceId]);
  });

  app.post('/whiteboards', { preHandler: [app.authenticate] }, async (req) => {
    const body = parse(
      z.object({ workspaceId: z.string().uuid(), spaceId: z.string().uuid().nullable().optional(), title: z.string().optional() }),
      req.body,
    );
    await requireWorkspaceAccess(req.user.sub, body.workspaceId, 'edit');
    return one(
      `INSERT INTO whiteboards (workspace_id, space_id, title, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [body.workspaceId, body.spaceId ?? null, body.title ?? 'Untitled board', req.user.sub],
    );
  });

  app.get('/whiteboards/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const board = await one<any>('SELECT * FROM whiteboards WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!board) throw notFound();
    await requireWorkspaceAccess(req.user.sub, board.workspace_id, 'edit');
    return board;
  });

  app.patch('/whiteboards/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const board = await one<any>('SELECT * FROM whiteboards WHERE id=$1', [id]);
    if (!board) throw notFound();
    await requireWorkspaceAccess(req.user.sub, board.workspace_id, 'edit');
    const body = parse(z.object({ title: z.string().optional(), scene: z.record(z.any()).optional() }), req.body);
    if (body.title) await q('UPDATE whiteboards SET title=$1 WHERE id=$2', [body.title, id]);
    if (body.scene) await q('UPDATE whiteboards SET scene=$1::jsonb WHERE id=$2', [JSON.stringify(body.scene), id]);
    emitToWorkspace(board.workspace_id, 'whiteboard.updated', { boardId: id });
    return { ok: true };
  });

  // ── Proofing annotations ─────────────────────────────────────────────────
  app.get('/attachments/:id/annotations', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const att = await one<any>('SELECT workspace_id FROM attachments WHERE id=$1', [id]);
    if (!att) throw notFound();
    await requireWorkspaceAccess(req.user.sub, att.workspace_id, 'view');
    return q(
      `SELECT a.*, c.body_text, c.author_id, u.name AS author_name
       FROM annotations a LEFT JOIN comments c ON c.id=a.comment_id
       LEFT JOIN users u ON u.id=c.author_id
       WHERE a.attachment_id=$1 ORDER BY a.number`,
      [id],
    );
  });

  app.post('/attachments/:id/annotations', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const att = await one<any>('SELECT * FROM attachments WHERE id=$1', [id]);
    if (!att) throw notFound();
    await requireWorkspaceAccess(req.user.sub, att.workspace_id, 'edit');
    const body = parse(
      z.object({
        text: z.string().min(1), x: z.number().min(0).max(1).optional(),
        y: z.number().min(0).max(1).optional(), timecode: z.number().optional(),
        page: z.number().optional(),
      }),
      req.body,
    );
    const doc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: body.text }] }],
    };
    const comment = await one<any>(
      `INSERT INTO comments (workspace_id, entity_type, entity_id, author_id, body, body_text, anchor)
       VALUES ($1,'file',$2,$3,$4,$5,$6) RETURNING *`,
      [
        att.workspace_id, id, req.user.sub, JSON.stringify(doc), body.text,
        JSON.stringify({ x: body.x, y: body.y, timecode: body.timecode, page: body.page }),
      ],
    );
    const number = Number(
      (await one<{ n: string }>('SELECT coalesce(max(number),0)+1 AS n FROM annotations WHERE attachment_id=$1', [id]))?.n ?? 1,
    );
    const annotation = await one(
      `INSERT INTO annotations (attachment_id, comment_id, number, x, y, timecode_seconds, page)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [id, comment!.id, number, body.x ?? null, body.y ?? null, body.timecode ?? null, body.page ?? null],
    );
    emitToWorkspace(att.workspace_id, 'annotation.created', { attachmentId: id, annotation });
    return { comment, annotation };
  });
}
