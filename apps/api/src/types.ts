import type { AccessClaims } from './lib/auth';
import type { AccessResult } from './lib/permissions';

declare module 'fastify' {
  interface FastifyRequest {
    user: AccessClaims;
    workspace?: { id: string; name: string; slug: string; role: string };
    access?: AccessResult;
  }
  interface FastifyInstance {
    authenticate: (req: any, reply: any) => Promise<void>;
  }
}

export {};
