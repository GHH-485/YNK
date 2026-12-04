import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  CopyObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../env';

export const s3 = new S3Client({
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  forcePathStyle: true,
  credentials: {
    accessKeyId: env.S3_ACCESS_KEY,
    secretAccessKey: env.S3_SECRET_KEY,
  },
});

export const BUCKET = env.S3_BUCKET;

export async function ensureBucket(): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: BUCKET }));
  } catch {
    try {
      const { CreateBucketCommand } = await import('@aws-sdk/client-s3');
      await s3.send(new CreateBucketCommand({ Bucket: BUCKET }));
    } catch (err) {
      console.warn('[storage] bucket ensure failed:', (err as Error).message);
    }
  }
}

export function buildKey(params: {
  workspaceId: string;
  entityType: string;
  entityId: string | number;
  filename: string;
}): string {
  const safe = params.filename.replace(/[^\w.\-() ]+/g, '_').slice(0, 160);
  const stamp = new Date().toISOString().slice(0, 10);
  return `${params.workspaceId}/${params.entityType}/${params.entityId}/${stamp}/${crypto.randomUUID()}-${safe}`;
}

export async function putObject(
  key: string,
  body: Buffer | Uint8Array,
  contentType: string,
): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
      ServerSideEncryption: 'AES256',
    }),
  );
}

export async function getObjectBuffer(key: string): Promise<Buffer> {
  const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const chunks: Buffer[] = [];
  for await (const chunk of res.Body as any) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export async function deleteObject(key: string): Promise<void> {
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
}

export async function copyObject(from: string, to: string): Promise<void> {
  await s3.send(new CopyObjectCommand({ Bucket: BUCKET, CopySource: `${BUCKET}/${from}`, Key: to }));
}

/** Short-lived signed URL; Caddy proxies /storage/* to MinIO for playback. */
export async function signedUrl(key: string, expiresIn = 3600): Promise<string> {
  const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key }), { expiresIn });
  if (env.S3_PUBLIC_ENDPOINT && env.S3_PUBLIC_ENDPOINT.startsWith('/')) {
    const u = new URL(url);
    return `${env.S3_PUBLIC_ENDPOINT}${u.pathname}${u.search}`;
  }
  return url;
}
