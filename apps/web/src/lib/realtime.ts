import { io, type Socket } from 'socket.io-client';
import { currentWorkspaceId, getToken, isDemo } from './api';

/**
 * Single authenticated Socket.io connection for the whole app.
 * Events: task/message/doc updates, presence, typing, calls (WebRTC signalling).
 */
let socket: Socket | null = null;
let boundToken: string | null = null;

export function getSocket(): Socket | null {
  if (typeof window === 'undefined' || isDemo()) return null;
  const token = getToken();
  if (!token) return null;

  if (socket && boundToken === token) {
    if (!socket.connected) socket.connect();
    return socket;
  }

  socket?.disconnect();
  socket = io({
    path: '/ws/socket.io',
    transports: ['websocket', 'polling'],
    auth: { token },
    reconnection: true,
    reconnectionDelay: 800,
    reconnectionDelayMax: 5000,
    withCredentials: true,
  });
  boundToken = token;

  socket.on('connect', () => {
    const workspaceId = currentWorkspaceId();
    if (workspaceId) socket?.emit('workspace:join', { workspaceId }, () => undefined);
  });

  return socket;
}

export function joinWorkspaceRoom(workspaceId: string) {
  const s = getSocket();
  if (!s) return;
  const join = () => s.emit('workspace:join', { workspaceId }, () => undefined);
  if (s.connected) join();
  else s.once('connect', join);
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
  boundToken = null;
}

export function onRealtime(event: string, handler: (...args: any[]) => void): () => void {
  const s = getSocket();
  if (!s) return () => undefined;
  s.on(event, handler);
  return () => { s.off(event, handler); };
}
