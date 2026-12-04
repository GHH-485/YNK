import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q } from '../db';
import { badRequest, notFound, uuidParam } from '../lib/http';
import { requireWorkspaceAccess } from '../lib/permissions';
import { buildKey, deleteObject, putObject, signedUrl } from '../services/storage';
import { addJob, Q } from '../queues';

export default async function fileRoutes(app: FastifyInstance) {
  app.post('/files', { preHandler: [app.authenticate] }, async (req) => {
    const data = await req.file();
    if (!data) throw badRequest('No file uploaded');
    const fields = data.fields as Record<string, any>;
    const workspaceId = fields.workspaceId?.value ?? fields.workspaceid?.value;
    if (!workspaceId) throw badRequest('workspaceId field is required');
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');

    const entityType = fields.entityType?.value ?? 'workspace';
    const entityId = fields.entityId?.value ?? 'general';
    const buffer = await data.toBuffer();
    const key = buildKey({ workspaceId, entityType, entityId, filename: data.filename });

    await putObject(key, buffer, data.mimetype || 'application/octet-stream');
    const attachment = await one<any>(
      `INSERT INTO attachments
        (workspace_id, entity_type, entity_id, uploader_id, storage_key, filename, mime_type, size_bytes, meta)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [
        workspaceId, entityType, entityId, req.user.sub, key, data.filename,
        data.mimetype || 'application/octet-stream', buffer.length,
        JSON.stringify({ source: fields.source?.value ?? 'upload' }),
      ],
    );

    await q('UPDATE workspaces SET storage_used_bytes = storage_used_bytes + $1 WHERE id=$2', [buffer.length, workspaceId]);
    const url = await signedUrl(key);
    return {
      ...attachment,
      url,
      isMedia: /^(image|video|audio)\//.test(data.mimetype),
      transcriptionQueued: false,
    };
  });

  app.get('/files', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, entityType, entityId } = req.query as Record<string, string>;
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    const rows = await q<any>(
      `SELECT a.*, u.name AS uploader_name FROM attachments a LEFT JOIN users u ON u.id=a.uploader_id
       WHERE a.workspace_id=$1 AND a.deleted_at IS NULL
         AND ($2::text IS NULL OR a.entity_type=$2) AND ($3::text IS NULL OR a.entity_id=$3)
       ORDER BY a.created_at DESC LIMIT 200`,
      [workspaceId, entityType ?? null, entityId ?? null],
    );
    return Promise.all(rows.map(async (r) => ({ ...r, url: await signedUrl(r.storage_key) })));
  });

  app.get('/files/:id/url', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const att = await one<any>('SELECT * FROM attachments WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!att) throw notFound();
    await requireWorkspaceAccess(req.user.sub, att.workspace_id, 'view');
    return { url: await signedUrl(att.storage_key), filename: att.filename, mime: att.mime_type };
  });

  app.delete('/files/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const att = await one<any>('SELECT * FROM attachments WHERE id=$1', [id]);
    if (!att) throw notFound();
    await requireWorkspaceAccess(req.user.sub, att.workspace_id, 'edit');
    await deleteObject(att.storage_key).catch(() => undefined);
    await q('UPDATE attachments SET deleted_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  app.post('/files/:id/transcribe', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const att = await one<any>('SELECT * FROM attachments WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!att) throw notFound();
    await requireWorkspaceAccess(req.user.sub, att.workspace_id, 'view');
    const transcription = await one<any>(
      `INSERT INTO transcriptions (workspace_id, entity_type, entity_id, status)
       VALUES ($1,$2,$3,'queued') RETURNING *`,
      [att.workspace_id, att.entity_type, att.entity_id],
    );
    await addJob(Q.transcription, 'transcribe', { transcriptionId: transcription!.id });
    return transcription;
  });

  /** Upload a completed screen/webcam recording. */
  app.post('/clips', { preHandler: [app.authenticate] }, async (req) => {
    const data = await req.file();
    if (!data) throw badRequest('No recording uploaded');
    const fields = data.fields as Record<string, any>;
    const workspaceId = fields.workspaceId?.value;
    if (!workspaceId) throw badRequest('workspaceId field is required');
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    const entityType = fields.entityType?.value ?? 'workspace';
    const entityId = fields.entityId?.value ?? 'clips';
    const buffer = await data.toBuffer();
    const key = buildKey({ workspaceId, entityType, entityId, filename: data.filename });
    await putObject(key, buffer, data.mimetype || 'video/webm');
    const attachment = await one<any>(
      `INSERT INTO attachments
        (workspace_id, entity_type, entity_id, uploader_id, storage_key, filename, mime_type, size_bytes, meta)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [
        workspaceId, entityType, entityId, req.user.sub, key, data.filename,
        data.mimetype || 'video/webm', buffer.length,
        JSON.stringify({ source: 'clip', duration: fields.duration?.value ?? null }),
      ],
    );
    const transcription = await one<any>(
      `INSERT INTO transcriptions (workspace_id, entity_type, entity_id, status)
       VALUES ($1,$2,$3,'queued') RETURNING *`,
      [workspaceId, entityType, entityId],
    );
    await addJob(Q.transcription, 'transcribe', { transcriptionId: transcription!.id });
    return { attachment, transcriptionId: transcription!.id, url: await signedUrl(key) };
  });

  app.get('/storage/usage', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId } = req.query as { workspaceId: string };
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    const row = await one<any>(
      `SELECT w.storage_used_bytes, w.storage_quota_bytes,
              (SELECT count(*) FROM attachments a WHERE a.workspace_id=w.id AND a.deleted_at IS NULL) AS file_count
       FROM workspaces w WHERE w.id=$1`, [workspaceId],
    );
    return row;
  });
}
