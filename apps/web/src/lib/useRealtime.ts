import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { currentWorkspaceId, isDemo } from './api';
import { getSocket, joinWorkspaceRoom } from './realtime';

/**
 * Keeps TanStack Query caches in sync with Socket.io events emitted by the
 * Fastify API (`emitToWorkspace`). No polling: the server is the source of truth
 * and every mutation, automation or worker publishes an event.
 */
export function useRealtime() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (isDemo()) return;
    const socket = getSocket();
    if (!socket) return;

    joinWorkspaceRoom(currentWorkspaceId());
    const invalidate = (keys: string[]) => {
      for (const key of keys) queryClient.invalidateQueries({ queryKey: [key] });
    };
    const taskChanged = () => invalidate(['tasks', 'task', 'activity', 'dashboard', 'tree', 'notifications', 'workload']);
    const onMessage = (payload: { channelId?: string }) => {
      if (payload?.channelId) queryClient.invalidateQueries({ queryKey: ['messages', payload.channelId] });
      invalidate(['channels', 'notifications']);
    };
    const onDoc = () => invalidate(['tree', 'docs']);
    const onNotification = () => invalidate(['notifications']);
    const onCall = () => invalidate(['channels']);

    const handlers: Array<[string, (...args: any[]) => void]> = [
      ['task.created', taskChanged],
      ['task.updated', taskChanged],
      ['task.deleted', taskChanged],
      ['task:updated', taskChanged],
      ['message.created', onMessage],
      ['message.updated', onMessage],
      ['doc.updated', onDoc],
      ['doc.created', onDoc],
      ['notification.created', onNotification],
      ['call.started', onCall],
      ['call.ended', onCall],
    ];
    for (const [event, handler] of handlers) socket.on(event, handler);

    const onReconnect = () => joinWorkspaceRoom(currentWorkspaceId());
    socket.on('connect', onReconnect);

    return () => {
      for (const [event, handler] of handlers) socket.off(event, handler);
      socket.off('connect', onReconnect);
    };
  }, [queryClient]);
}
