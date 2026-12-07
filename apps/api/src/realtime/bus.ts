import type { Server } from 'socket.io';

let io: Server | null = null;

export function setIo(server: Server): void {
  io = server;
}

export function getIo(): Server | null {
  return io;
}

export function emitToWorkspace(workspaceId: string, event: string, payload: unknown): void {
  io?.to(`workspace:${workspaceId}`).emit(event, payload);
}

export function emitToUser(userId: string, event: string, payload: unknown): void {
  io?.to(`user:${userId}`).emit(event, payload);
}

export function emitToRoom(room: string, event: string, payload: unknown): void {
  io?.to(room).emit(event, payload);
}

/**
 * Emit only to people who may see the item: the whole workspace for public things,
 * but just the members (plus owners/admins) for private spaces.
 */
export async function emitToSpaceAudience(
  workspaceId: string,
  spaceId: string | null | undefined,
  event: string,
  payload: unknown,
): Promise<void> {
  if (!io) return;
  const { q, one } = await import('../db');
  if (spaceId) {
    const space = await one<{ privacy: string }>('SELECT privacy::text AS privacy FROM spaces WHERE id=$1', [spaceId]);
    if (space?.privacy === 'private') {
      const rows = await q<{ user_id: string }>(
        `SELECT user_id FROM space_members WHERE space_id=$1
         UNION SELECT user_id FROM workspace_members WHERE workspace_id=$2 AND role IN ('owner','admin') AND status='active'`,
        [spaceId, workspaceId],
      );
      for (const r of rows) io.to(`user:${r.user_id}`).emit(event, payload);
      return;
    }
  }
  io.to(`workspace:${workspaceId}`).emit(event, payload);
}

/** Emit a chat event: everyone for public channels, only members for private channels and DMs. */
export async function emitToChannelAudience(
  channel: { id: string; workspace_id: string; is_private?: boolean; kind?: string },
  event: string,
  payload: unknown,
): Promise<void> {
  if (!io) return;
  const restricted = channel.is_private || channel.kind === 'dm' || channel.kind === 'group_dm';
  if (!restricted) {
    io.to(`workspace:${channel.workspace_id}`).emit(event, payload);
    return;
  }
  const { q } = await import('../db');
  const rows = await q<{ user_id: string }>('SELECT user_id FROM channel_members WHERE channel_id=$1', [channel.id]);
  for (const r of rows) io.to(`user:${r.user_id}`).emit(event, payload);
}
