import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { one, q } from '../db';
import { HttpError, badRequest, notFound, uuidParam } from '../lib/http';
import { keySegment } from '../lib/security';
import { MAX_UPLOAD_BYTES, checkUpload } from '../lib/upload';
import { requireChannelAccess, requireWorkspaceAccess } from '../lib/permissions';
import { BUCKET, buildKey, deleteObject, putObject, s3, signedUrl } from '../services/storage';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { addJob, Q } from '../queues';


const ENTITY_TYPES = new Set(['workspace', 'task', 'doc', 'comment', 'message', 'channel', 'list', 'space', 'whiteboard', 'avatar', 'clips', 'call', 'form']);
let storageFullUntil = 0;
const storageFull = () => new HttpError(409, 'File storage is full. Ask your server administrator to free disk space before uploading.', 'storage_full');

async function requireChatFileAccess(userId: string, workspaceId: string, type: string, id: string | undefined, write = false) {
  if (type !== 'channel' && type !== 'message' && type !== 'call') return;
  const channelId = uuidParam(id ?? '', 'entityId');
  const channel = await one<{ id: string; workspace_id: string; is_private: boolean; kind: string }>(
    `SELECT c.id,c.workspace_id,c.is_private,c.kind FROM channels c
     WHERE c.workspace_id=$1 AND c.id=CASE WHEN $3='channel' THEN $2::uuid
       WHEN $3='call' THEN (SELECT channel_id FROM call_sessions WHERE id=$2 AND workspace_id=$1)
       ELSE (SELECT channel_id FROM messages WHERE id=$2 AND workspace_id=$1 AND deleted_at IS NULL) END`,
    [workspaceId, channelId, type],
  );
  if (!channel) throw notFound('Channel not found');
  await requireChannelAccess(userId, channel, write ? 'comment' : 'view');
}

/**
 * One upload path for files and clips: permission, size, quota, real-type check, safe key, safe headers.
 */
async function storeUpload(req: any, opts: { defaultEntity: string; source: string }) {
  let data;
  try {
    data = await req.file({ limits: { fileSize: MAX_UPLOAD_BYTES } });
  } catch {
    throw new HttpError(413, 'File is too large', 'too_large');
  }
  if (!data) throw badRequest('No file uploaded');
  const fields = data.fields as Record<string, any>;
  const workspaceId = String(fields.workspaceId?.value ?? fields.workspaceid?.value ?? '');
  uuidParam(workspaceId, 'workspaceId');
  // Guests are read-only; uploading needs at least comment access.
  await requireWorkspaceAccess(req.user.sub, workspaceId, 'comment');

  const requestedType = String(fields.entityType?.value ?? 'workspace');
  const entityType = ENTITY_TYPES.has(requestedType) ? requestedType : 'workspace';
  const entityId = keySegment(fields.entityId?.value, opts.defaultEntity);
  await requireChatFileAccess(req.user.sub, workspaceId, entityType, entityId, true);

  let buffer: Buffer;
  try {
    buffer = await data.toBuffer();
  } catch {
    throw new HttpError(413, 'File is too large', 'too_large');
  }
  if (data.file.truncated || buffer.length > MAX_UPLOAD_BYTES) throw new HttpError(413, 'File is too large', 'too_large');
  if (buffer.length === 0) throw badRequest('The file is empty');

  // Decide the type from the file's real bytes, never from the name or the browser's claim.
  const verdict = checkUpload(data.filename ?? 'file', buffer);

  const quota = await one<any>('SELECT storage_used_bytes, storage_quota_bytes FROM workspaces WHERE id=$1', [workspaceId]);
  if (quota && Number(quota.storage_quota_bytes) > 0 && Number(quota.storage_used_bytes) + buffer.length > Number(quota.storage_quota_bytes)) {
    throw new HttpError(413, 'Workspace storage quota exceeded', 'quota_exceeded');
  }

  const filename = String(data.filename ?? 'file').replace(/[\u0000-\u001f\u007f/\\]+/g, '_').slice(0, 200);
  const key = buildKey({ workspaceId, entityType, entityId, filename });
  if (Date.now() < storageFullUntil) throw storageFull();
  try {
    await putObject(key, buffer, verdict.mime, { inline: verdict.inline });
  } catch (error) {
    const storageError = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (storageError.name === 'XMinioStorageFull' || storageError.$metadata?.httpStatusCode === 507) {
      storageFullUntil = Date.now() + 60_000;
      throw storageFull();
    }
    req.log.warn({ errorCode: storageError.name }, 'File storage write unavailable');
    throw new HttpError(409, 'File storage could not accept this upload. Try again or contact your server administrator.', 'storage_unavailable');
  }
  const attachment = await one<any>(
    `INSERT INTO attachments
      (workspace_id, entity_type, entity_id, uploader_id, storage_key, filename, mime_type, size_bytes, meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [
      workspaceId, entityType, entityId, req.user.sub, key, filename, verdict.mime, buffer.length,
      JSON.stringify({ source: opts.source, duration: fields.duration?.value ?? null }),
    ],
  );
  await q('UPDATE workspaces SET storage_used_bytes = storage_used_bytes + $1 WHERE id=$2', [buffer.length, workspaceId]);
  const url = await signedUrl(key, 3600, { mime: verdict.mime, filename });
  return {
    ...attachment,
    url,
    isMedia: /^(image|video|audio)\//.test(verdict.mime),
    transcriptionQueued: false,
  };
}

export default async function fileRoutes(app: FastifyInstance) {
  app.get('/files/availability', { preHandler: [app.authenticate] }, async (req) => {
    const workspaceId = uuidParam((req.query as any).workspaceId, 'workspaceId');
    await requireWorkspaceAccess(req.user.sub, workspaceId);
    try {
      await s3.send(new HeadBucketCommand({ Bucket: BUCKET }), { abortSignal: AbortSignal.timeout(2500) });
      return { available: true, writable: Date.now() >= storageFullUntil };
    } catch { return { available: false, writable: false }; }
  });
  app.post('/files', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } }, preHandler: [app.authenticate] }, async (req) => {
    return storeUpload(req, { defaultEntity: 'general', source: 'upload' });
  });

  app.get('/files', { preHandler: [app.authenticate] }, async (req) => {
    const { workspaceId, entityType, entityId } = req.query as Record<string, string>;
    await requireWorkspaceAccess(req.user.sub, workspaceId, 'view');
    if (entityType) await requireChatFileAccess(req.user.sub, workspaceId, entityType, entityId);
    const rows = await q<any>(
      `SELECT a.*, u.name AS uploader_name FROM attachments a LEFT JOIN users u ON u.id=a.uploader_id
       WHERE a.workspace_id=$1 AND a.deleted_at IS NULL
         AND ($2::text IS NULL OR a.entity_type=$2) AND ($3::text IS NULL OR a.entity_id=$3)
         AND ($2 IS NOT NULL OR a.entity_type NOT IN ('channel','message','call'))
       ORDER BY a.created_at DESC LIMIT 200`,
      [workspaceId, entityType ?? null, entityId ?? null],
    );
    return Promise.all(rows.map(async (r) => ({ ...r, url: await signedUrl(r.storage_key, 3600, { mime: r.mime_type, filename: r.filename }) })));
  });

  app.get('/files/:id/url', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const att = await one<any>('SELECT * FROM attachments WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!att) throw notFound();
    await requireWorkspaceAccess(req.user.sub, att.workspace_id, 'view');
    await requireChatFileAccess(req.user.sub, att.workspace_id, att.entity_type, att.entity_id);
    return { url: await signedUrl(att.storage_key, 3600, { mime: att.mime_type, filename: att.filename }), filename: att.filename, mime: att.mime_type };
  });

  app.delete('/files/:id', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const att = await one<any>('SELECT * FROM attachments WHERE id=$1', [id]);
    if (!att) throw notFound();
    await requireWorkspaceAccess(req.user.sub, att.workspace_id, 'edit');
    await requireChatFileAccess(req.user.sub, att.workspace_id, att.entity_type, att.entity_id, true);
    await deleteObject(att.storage_key).catch(() => undefined);
    await q('UPDATE attachments SET deleted_at=now() WHERE id=$1', [id]);
    return { ok: true };
  });

  app.post('/files/:id/transcribe', { preHandler: [app.authenticate] }, async (req) => {
    const id = uuidParam((req.params as any).id);
    const att = await one<any>('SELECT * FROM attachments WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!att) throw notFound();
    await requireWorkspaceAccess(req.user.sub, att.workspace_id, 'view');
    await requireChatFileAccess(req.user.sub, att.workspace_id, att.entity_type, att.entity_id);
    const transcription = await one<any>(
      `INSERT INTO transcriptions (workspace_id, entity_type, entity_id, status)
       VALUES ($1,$2,$3,'queued') RETURNING *`,
      [att.workspace_id, att.entity_type, att.entity_id],
    );
    await addJob(Q.transcription, 'transcribe', { transcriptionId: transcription!.id });
    return transcription;
  });

  /** Upload a completed screen/webcam recording. */
  app.post('/clips', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, preHandler: [app.authenticate] }, async (req) => {
    const attachment = await storeUpload(req, { defaultEntity: 'clips', source: 'clip' });
    const transcription = await one<any>(
      `INSERT INTO transcriptions (workspace_id, entity_type, entity_id, status)
       VALUES ($1,$2,$3,'queued') RETURNING *`,
      [attachment.workspace_id, attachment.entity_type, attachment.entity_id],
    );
    await addJob(Q.transcription, 'transcribe', { transcriptionId: transcription!.id });
    return { attachment, transcriptionId: transcription!.id, url: attachment.url };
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
