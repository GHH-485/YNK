import { z } from 'zod';

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code = 'error',
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (m: string, d?: unknown) => new HttpError(400, m, 'bad_request', d);
export const unauthorized = (m = 'Not authenticated') => new HttpError(401, m, 'unauthorized');
export const forbidden = (m = 'You do not have access to this resource') =>
  new HttpError(403, m, 'forbidden');
export const notFound = (m = 'Not found') => new HttpError(404, m, 'not_found');
export const conflict = (m: string) => new HttpError(409, m, 'conflict');

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw badRequest('Validation failed', result.error.flatten());
  }
  return result.data;
}

export function uuidParam(value: string, name = 'id'): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw badRequest(`Invalid ${name}`);
  }
  return value;
}

export function intParam(value: string, name = 'id'): number {
  if (!/^\d+$/.test(value)) throw badRequest(`Invalid ${name}`);
  return Number(value);
}

/** Extract readable plain text from a TipTap/ProseMirror JSON document. */
export function richTextToPlain(node: any): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(richTextToPlain).join(' ');
  const parts: string[] = [];
  if (node.text) parts.push(node.text);
  if (Array.isArray(node.content)) parts.push(richTextToPlain(node.content));
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}
