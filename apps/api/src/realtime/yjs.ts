import type { Server as HttpServer, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { assertSessionActive, verifyAccess } from '../lib/auth';
import { one, q } from '../db';
import { requireDocAccess, requireWorkspaceAccess } from '../lib/permissions';

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;

interface Room {
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  conns: Map<WebSocket, Set<number>>;
  dirty: boolean;
  timer?: NodeJS.Timeout;
}

const rooms = new Map<string, Room>();

async function loadRoom(name: string): Promise<Room> {
  const doc = new Y.Doc();
  const room: Room = { doc, awareness: new awarenessProtocol.Awareness(doc), conns: new Map(), dirty: false };

  if (name.startsWith('doc:')) {
    const docId = name.slice(4);
    const row = await one<{ content_state: Buffer | null }>(
      'SELECT content_state FROM docs WHERE id=$1', [docId],
    ).catch(() => null);
    if (row?.content_state?.length) {
      try {
        Y.applyUpdate(doc, new Uint8Array(row.content_state), 'db');
      } catch (err) {
        console.warn('[yjs] failed to load doc state', docId, (err as Error).message);
      }
    }
  }

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    room.dirty = true;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const payload = encoding.toUint8Array(encoder);
    for (const conn of room.conns.keys()) {
      if (conn.readyState === WebSocket.OPEN && conn !== origin) conn.send(payload);
    }
    scheduleFlush(name, room);
  });

  room.awareness.on(
    'update',
    ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
      const changed = [...added, ...updated, ...removed];
      if (!changed.length) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_AWARENESS);
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(room.awareness, changed),
      );
      const payload = encoding.toUint8Array(encoder);
      for (const conn of room.conns.keys()) {
        if (conn.readyState === WebSocket.OPEN) conn.send(payload);
      }
    },
  );

  rooms.set(name, room);
  return room;
}

function scheduleFlush(name: string, room: Room) {
  if (room.timer) clearTimeout(room.timer);
  room.timer = setTimeout(async () => {
    if (!room.dirty) return;
    room.dirty = false;
    try {
      if (name.startsWith('doc:') && room.conns.size > 0) {
        const docId = name.slice(4);
        const state = Buffer.from(Y.encodeStateAsUpdate(room.doc));
        const text = room.doc.getText('default').toString();
        await q(
          `UPDATE docs SET content_state=$1, content_text=CASE WHEN $2 = '' THEN content_text ELSE $2 END,
             updated_at=now() WHERE id=$3`,
          [state, text, docId],
        );
      }
    } catch (err) {
      console.warn('[yjs] flush failed', (err as Error).message);
    }
  }, 1200);
}

async function handleConnection(conn: WebSocket, roomName: string) {
  const room = rooms.get(roomName) ?? (await loadRoom(roomName));
  room.conns.set(conn, new Set());

  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_SYNC);
  syncProtocol.writeSyncStep1(encoder, room.doc);
  conn.send(encoding.toUint8Array(encoder));

  const states = room.awareness.getStates();
  if (states.size > 0) {
    const awarenessEncoder = encoding.createEncoder();
    awarenessEncoder && encoding.writeVarUint(awarenessEncoder, MSG_AWARENESS);
    const clients = [...states.keys()];
    encoding.writeVarUint8Array(
      awarenessEncoder,
      awarenessProtocol.encodeAwarenessUpdate(room.awareness, clients),
    );
    conn.send(encoding.toUint8Array(awarenessEncoder));
  }

  conn.on('message', (data: ArrayBuffer | Buffer) => {
    try {
      const decoder = decoding.createDecoder(new Uint8Array(data as ArrayBuffer));
      const type = decoding.readVarUint(decoder);
      if (type === MSG_SYNC) {
        const reply = encoding.createEncoder();
        encoding.writeVarUint(reply, MSG_SYNC);
        syncProtocol.readSyncMessage(decoder, reply, room.doc, conn);
        if (encoding.length(reply) > 1) conn.send(encoding.toUint8Array(reply));
      } else if (type === MSG_AWARENESS) {
        const update = decoding.readVarUint8Array(decoder);
        awarenessProtocol.applyAwarenessUpdate(room.awareness, update, conn);
        const controlled = room.conns.get(conn);
        try {
          const parsed = decoding.createDecoder(update);
          const count = decoding.readVarUint(parsed);
          for (let i = 0; i < count; i += 1) {
            const clientId = decoding.readVarUint(parsed);
            decoding.readVarUint(parsed);
            decoding.readVarUint8Array(parsed);
            controlled?.add(clientId);
          }
        } catch {
          /* awareness payload with no client ids */
        }
      }
    } catch (err) {
      console.warn('[yjs] bad message', (err as Error).message);
    }
  });

  const cleanup = () => {
    const controlled = room.conns.get(conn);
    if (controlled && controlled.size) {
      awarenessProtocol.removeAwarenessStates(room.awareness, [...controlled], null);
    }
    room.conns.delete(conn);
    if (room.conns.size === 0) {
      scheduleFlush(roomName, room);
      setTimeout(() => {
        if (room.conns.size === 0) rooms.delete(roomName);
      }, 30_000);
    }
  };
  conn.on('close', cleanup);
  conn.on('error', cleanup);
}

const collaboratorSockets = new Map<string, Set<WebSocket>>();

export function disconnectCollaborator(userId: string) {
  for (const socket of collaboratorSockets.get(userId) ?? []) socket.terminate();
}

export function attachYjs(server: HttpServer) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/ws/yjs/')) return;

    try {
      const token =
        url.searchParams.get('token') ??
        request.headers.authorization?.replace('Bearer ', '') ??
        '';
      const claims = verifyAccess(token);
      await assertSessionActive(claims);
      const room = decodeURIComponent(url.pathname.replace('/ws/yjs/', ''));
      if (!room) throw new Error('Missing room');

      // Only two kinds of room exist, and each one is permission-checked. Arbitrary room
      // names used to be accepted, which let anyone allocate server memory or squat on a name.
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (room.startsWith('doc:')) {
        if (!uuid.test(room.slice(4))) throw new Error('Bad room');
        await requireDocAccess(claims.sub, room.slice(4), 'edit');
      } else if (room.startsWith('whiteboard:')) {
        if (!uuid.test(room.slice(11))) throw new Error('Bad room');
        const board = await one<{ workspace_id: string }>(
          'SELECT workspace_id FROM whiteboards WHERE id=$1', [room.slice(11)],
        );
        if (!board) throw new Error('Board not found');
        await requireWorkspaceAccess(claims.sub, board.workspace_id, 'edit');
      } else {
        throw new Error('Unknown room type');
      }
      if ((rooms.get(room)?.conns.size ?? 0) >= 100) throw new Error('Room is full');

      wss.handleUpgrade(request, socket, head, (ws) => {
        const sockets = collaboratorSockets.get(claims.sub) ?? new Set<WebSocket>();
        sockets.add(ws);
        collaboratorSockets.set(claims.sub, sockets);
        ws.once('close', () => {
          sockets.delete(ws);
          if (!sockets.size) collaboratorSockets.delete(claims.sub);
        });
        handleConnection(ws, room).catch((err) => {
          console.warn('[yjs] connection failed', err.message);
          ws.close();
        });
      });
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
    }
  });

  console.log('[yjs] websocket server ready at /ws/yjs/:room');
  return wss;
}
