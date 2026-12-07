import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { assertSessionActive, verifyAccess } from '../lib/auth';
import { env, allowedOrigins } from '../env';
import { requireChannelAccess, requireDocAccess, requireScopeAccess, requireTaskAccess, requireWorkspaceAccess, scopeRefFor } from '../lib/permissions';
import { emitToChannelAudience, emitToSpaceAudience } from './bus';
import { applyTaskPatch } from '../lib/tasks';
import { one, q } from '../db';
import { redis } from '../redis';
import { setIo } from './bus';

interface PresenceState {
  userId: string;
  name: string;
  color: string;
  cursor?: { x: number; y: number; entity?: string };
  at: number;
}

const PRESENCE_TTL = 45;

/** In-memory registry of live SyncUp calls. Media never touches the server. */
interface CallPeer {
  socketId: string;
  userId: string;
  name: string;
  mic: boolean;
  camera: boolean;
  screen: boolean;
  joinedAt: number;
}

const activeCalls = new Map<string, Map<string, CallPeer>>();

async function persistParticipants(callId: string) {
  const peers = activeCalls.get(callId);
  if (!peers) return;
  const participants = Array.from(peers.values()).map((peer) => ({
    userId: peer.userId,
    joinedAt: new Date(peer.joinedAt).toISOString(),
  }));
  await q('UPDATE call_sessions SET participants=$1::jsonb WHERE id=$2', [
    JSON.stringify(participants), callId,
  ]).catch(() => undefined);
}

export function attachSocket(server: HttpServer): Server {
  const io = new Server(server, {
    path: '/ws/socket.io',
    cors: { origin: allowedOrigins.length ? allowedOrigins : '*', credentials: true },
    transports: ['websocket', 'polling'],
    pingInterval: 20_000,
    pingTimeout: 25_000,
  });

  io.use(async (socket, next) => {
    try {
      // Sockets need the token in the handshake (browsers cannot set headers on WebSockets).
      const token = (socket.handshake.auth?.token as string) || (socket.handshake.query?.token as string) || '';
      const claims = verifyAccess(token);
      await assertSessionActive(claims);
      (socket.data as any).user = claims;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const user = (socket.data as any).user as { sub: string; name: string; email: string };
    socket.join(`user:${user.sub}`);

    const presenceKey = `presence:${user.sub}`;
    const savePresence = async (state: Partial<PresenceState>) => {
      try {
        await redis.set(
          presenceKey,
          JSON.stringify({
            userId: user.sub, name: user.name,
            color: `hsl(${Number(BigInt(`0x${Buffer.from(user.sub).toString('hex').slice(0, 6)}`) % 360n)} 70% 60%)`,
            at: Date.now(), ...state,
          }),
          'EX',
          PRESENCE_TTL,
        );
      } catch { /* presence is best-effort */ }
    };

    socket.on('workspace:join', async (payload: { workspaceId: string }, ack?: Function) => {
      try {
        await requireWorkspaceAccess(user.sub, payload.workspaceId, 'view');
        if (socket.data.workspaceId && socket.data.workspaceId !== payload.workspaceId) {
          socket.leave(`workspace:${socket.data.workspaceId}`);
        }
        socket.join(`workspace:${payload.workspaceId}`);
        socket.data.workspaceId = payload.workspaceId;
        await savePresence({});
        socket.to(`workspace:${payload.workspaceId}`).emit('presence:online', {
          userId: user.sub, name: user.name, socketId: socket.id,
        });
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    // Rooms are only joined after a permission check. The room name is built by US from a
    // fixed list of entity types, so nobody can join "workspace:<id>", "user:<id>" or "call:<id>" rooms by name.
    socket.on('entity:subscribe', async (payload: { entity: string; id: string | number }, ack?: Function) => {
      try {
        const id = String(payload?.id ?? '');
        if (!/^[\w-]{1,64}$/.test(id)) throw new Error('Invalid id');
        switch (payload?.entity) {
          case 'task': await requireTaskAccess(user.sub, Number(id), 'view'); break;
          case 'doc': await requireDocAccess(user.sub, id, 'view'); break;
          case 'list': await requireScopeAccess(user.sub, await scopeRefFor('list', id), 'view'); break;
          case 'channel': {
            const ch = await one<any>('SELECT * FROM channels WHERE id=$1', [id]);
            if (!ch) throw new Error('Not found');
            await requireChannelAccess(user.sub, ch, 'view');
            break;
          }
          default: throw new Error('Unsupported entity');
        }
        socket.join(`entity:${payload.entity}:${id}`);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });
    socket.on('entity:unsubscribe', (payload: { entity: string; id: string | number }) => {
      socket.leave(`entity:${String(payload?.entity)}:${String(payload?.id)}`);
    });

    socket.on('typing', (payload: { entityType: string; entityId: string; typing: boolean }) => {
      const workspaceId = socket.data.workspaceId;
      if (!workspaceId) return;
      socket.to(`workspace:${workspaceId}`).emit('typing', {
        ...payload, userId: user.sub, name: user.name,
      });
    });

    socket.on('cursor', (payload: { x: number; y: number; entity?: string }) => {
      const workspaceId = socket.data.workspaceId;
      if (!workspaceId) return;
      void savePresence({ cursor: payload });
      socket.to(`workspace:${workspaceId}`).volatile.emit('cursor', {
        userId: user.sub, name: user.name, ...payload,
      });
    });

    /** Low-latency task patch; REST stays the canonical write path. */
    socket.on('task:patch', async (payload: { taskId: number; patch: Record<string, unknown> }, ack?: Function) => {
      try {
        const workspaceId = socket.data.workspaceId;
        if (!workspaceId) throw new Error('Join a workspace first');
        // Same rule as the REST endpoint: you must be allowed to EDIT this task.
        const { task } = await requireTaskAccess(user.sub, Number(payload?.taskId), 'edit');
        if (task.workspace_id !== workspaceId) throw new Error('Task not found');
        const updated = await applyTaskPatch({
          taskId: Number(payload.taskId), workspaceId, actorId: user.sub, patch: payload.patch ?? {},
        });
        await emitToSpaceAudience(workspaceId, task.space_id ?? null, 'task:updated', { task: updated });
        ack?.({ ok: true, task: updated });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('message:send', async (payload: { channelId: string; text: string }, ack?: Function) => {
      try {
      const workspaceId = socket.data.workspaceId;
      if (!workspaceId) return ack?.({ ok: false });
      const text = String(payload?.text ?? '').slice(0, 20_000);
      if (!text.trim()) return ack?.({ ok: false, error: 'Message is empty' });
      const channel = await one<any>('SELECT * FROM channels WHERE id=$1 AND workspace_id=$2', [payload?.channelId, workspaceId]);
      if (!channel) return ack?.({ ok: false, error: 'Channel not found' });
      await requireChannelAccess(user.sub, channel, 'comment');
      payload = { channelId: payload.channelId, text };
      const message = await one<any>(
        `INSERT INTO messages (workspace_id, channel_id, author_id, body, body_text)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [workspaceId, payload.channelId, user.sub, JSON.stringify({ text: payload.text }), payload.text],
      );
      await emitToChannelAudience(channel, 'message.created', {
        channelId: payload.channelId,
        message: { ...message, author_name: user.name },
      });
      ack?.({ ok: true, message });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    // ── SyncUp / WebRTC signalling ───────────────────────────────────────────
    // The server only relays SDP offers/answers and ICE candidates. Audio and
    // video flow peer-to-peer (TURN is used when peers cannot connect directly).
    socket.data.calls = new Set<string>();

    const leaveCall = async (callId: string, options: { ended?: boolean } = {}) => {
      const peers = activeCalls.get(callId);
      (socket.data.calls as Set<string>).delete(callId);
      socket.leave(`call:${callId}`);
      if (!peers) return;
      const hadPeer = peers.delete(socket.id);
      if (hadPeer) {
        socket.to(`call:${callId}`).emit('call:participant-left', { socketId: socket.id, userId: user.sub });
      }
      if (peers.size === 0) {
        activeCalls.delete(callId);
        await q('UPDATE call_sessions SET ended_at=coalesce(ended_at, now()) WHERE id=$1', [callId]).catch(() => undefined);
        io.to(`call:${callId}`).emit('call:ended', { callId });
      } else {
        await persistParticipants(callId);
      }
    };

    socket.on('call:join', async (payload: { callId: string }, ack?: Function) => {
      try {
        if (!payload?.callId) throw new Error('callId is required');
        const call = await one<any>('SELECT * FROM call_sessions WHERE id=$1', [payload.callId]);
        if (!call) throw new Error('Call not found');
        if (call.ended_at) throw new Error('Call has already ended');
        await requireWorkspaceAccess(user.sub, call.workspace_id, 'view');
        if (call.channel_id) {
          const member = await one<any>(
            'SELECT 1 AS ok FROM channel_members WHERE channel_id=$1 AND user_id=$2',
            [call.channel_id, user.sub],
          );
          if (!member) {
            // Public channels allow any workspace member with view access.
            const channel = await one<any>('SELECT is_private FROM channels WHERE id=$1', [call.channel_id]);
            if (channel?.is_private) throw new Error('You are not a member of this channel');
          }
        }

        const peers = activeCalls.get(payload.callId) ?? new Map<string, CallPeer>();
        const existing = Array.from(peers.values());
        const peer: CallPeer = {
          socketId: socket.id, userId: user.sub, name: user.name,
          mic: true, camera: true, screen: false, joinedAt: Date.now(),
        };
        peers.set(socket.id, peer);
        activeCalls.set(payload.callId, peers);
        socket.join(`call:${payload.callId}`);
        (socket.data.calls as Set<string>).add(payload.callId);
        (socket.data as any).callWorkspace = call.workspace_id;
        await persistParticipants(payload.callId);

        socket.to(`call:${payload.callId}`).emit('call:participant-joined', { participant: peer });
        if (existing.length === 0) {
          io.to(`workspace:${call.workspace_id}`).emit('call:started', {
            callId: payload.callId, channelId: call.channel_id, startedBy: user.sub,
          });
        }
        ack?.({ ok: true, self: socket.id, participants: existing });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('call:signal', (payload: { callId: string; target: string; data: unknown }, ack?: Function) => {
      const peers = activeCalls.get(payload?.callId);
      if (!peers?.has(socket.id) || !peers.has(payload.target)) {
        return ack?.({ ok: false, error: 'Both peers must be in the call' });
      }
      io.to(payload.target).emit('call:signal', {
        callId: payload.callId,
        from: socket.id,
        userId: user.sub,
        name: user.name,
        data: payload.data,
      });
      ack?.({ ok: true });
    });

    socket.on('call:state', (payload: { callId: string; mic?: boolean; camera?: boolean; screen?: boolean }, ack?: Function) => {
      const peers = activeCalls.get(payload?.callId);
      const self = peers?.get(socket.id);
      if (!peers || !self) return ack?.({ ok: false });
      if (payload.mic !== undefined) self.mic = payload.mic;
      if (payload.camera !== undefined) self.camera = payload.camera;
      if (payload.screen !== undefined) self.screen = payload.screen;
      socket.to(`call:${payload.callId}`).emit('call:participant-state', {
        socketId: socket.id, mic: self.mic, camera: self.camera, screen: self.screen,
      });
      ack?.({ ok: true });
    });

    socket.on('call:leave', async (payload: { callId: string }, ack?: Function) => {
      await leaveCall(payload.callId);
      ack?.({ ok: true });
    });

    socket.on('call:end', async (payload: { callId: string }, ack?: Function) => {
      const peers = activeCalls.get(payload?.callId);
      if (peers?.has(socket.id)) {
        await q('UPDATE call_sessions SET ended_at=now() WHERE id=$1', [payload.callId]).catch(() => undefined);
        io.to(`call:${payload.callId}`).emit('call:ended', { callId: payload.callId });
        activeCalls.delete(payload.callId);
      }
      ack?.({ ok: true });
    });

    socket.on('presence:ping', () => { void savePresence({}); });

    socket.on('disconnect', () => {
      const workspaceId = socket.data.workspaceId;
      if (workspaceId) {
        io.to(`workspace:${workspaceId}`).emit('presence:offline', { userId: user.sub, socketId: socket.id });
      }
      for (const callId of Array.from(socket.data.calls as Set<string>)) {
        void leaveCall(callId);
      }
      redis.del(presenceKey).catch(() => undefined);
    });
  });

  setIo(io);
  // Fan out domain events published by workers to socket rooms.
  const sub = redis.duplicate();
  sub.subscribe('ynk:presence').catch(() => undefined);
  console.log(`[socket] realtime server ready on ${env.APP_NAME} /ws/socket.io`);
  return io;
}
