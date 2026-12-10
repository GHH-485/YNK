import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type TaskQuery } from './api';
import { isStaff } from './access';
import type { Task } from './types';

export const keys = {
  me: ['me'] as const,
  tree: ['tree'] as const,
  workspace: ['workspace'] as const,
  members: ['members'] as const,
  tasks: (query: TaskQuery) => ['tasks', query] as const,
  task: (id: number) => ['task', id] as const,
  comments: (id: number) => ['comments', id] as const,
  docs: ['docs'] as const,
  doc: (id: string) => ['doc', id] as const,
  channels: ['channels'] as const,
  messages: (id: string) => ['messages', id] as const,
  goals: ['goals'] as const,
  sprints: ['sprints'] as const,
  workload: ['workload'] as const,
  notifications: ['notifications'] as const,
  activity: ['activity'] as const,
  dashboard: ['dashboard'] as const,
  views: (scope: string) => ['views', scope] as const,
};

export function useInvalidate() {
  const qc = useQueryClient();
  return (...prefixes: string[]) => {
    for (const prefix of prefixes) {
      qc.invalidateQueries({ queryKey: [prefix] });
    }
  };
}

export const useTree = () =>
  useQuery({ queryKey: keys.tree, queryFn: () => api.tree(), staleTime: 15_000 });

export const useWorkspace = () =>
  useQuery({ queryKey: keys.workspace, queryFn: () => api.workspace() });

export const useMembers = () => {
  const { data: workspace } = useWorkspace();
  return useQuery({ queryKey: keys.members, queryFn: () => api.members(), staleTime: 60_000, enabled: isStaff(workspace?.role) });
};

export const useMe = () =>
  useQuery({ queryKey: keys.me, queryFn: () => api.me(), staleTime: 60_000 });

export const useTasks = (query: TaskQuery) => {
  const { data: workspace } = useWorkspace();
  return useQuery({ queryKey: keys.tasks(query), queryFn: () => api.tasks.list(query), enabled: Boolean(workspace) && workspace?.features?.tasks !== false });
};

export const useTask = (id: number | null) =>
  useQuery({
    queryKey: keys.task(id ?? 0),
    queryFn: () => api.tasks.get(id as number),
    enabled: Boolean(id),
  });

export const useComments = (taskId: number | null) =>
  useQuery({
    queryKey: keys.comments(taskId ?? 0),
    queryFn: () => api.comments.list(taskId as number),
    enabled: Boolean(taskId),
  });

export const useUpdateTask = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: Record<string, any> }) => api.tasks.patch(id, patch),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: keys.task(id) });
      const previous = qc.getQueryData<Task>(keys.task(id));
      const lists = typeof patch.completed === 'boolean' ? qc.getQueriesData<Task[]>({ queryKey: ['tasks'] }) : [];
      if (lists.length) await qc.cancelQueries({ queryKey: ['tasks'] });
      const optimistic = typeof patch.completed === 'boolean'
        ? { completed_at: patch.completed ? new Date().toISOString() : null, status_bucket: patch.completed ? 'done' : 'not_started' } : patch;
      if (previous) qc.setQueryData(keys.task(id), { ...previous, ...optimistic });
      for (const [key] of lists) qc.setQueryData<Task[]>(key, rows => rows?.map(task => task.id === id ? { ...task, ...optimistic } : task));
      return { previous, lists };
    },
    onError: (_err, vars, ctx) => {
      if (ctx?.previous) qc.setQueryData(keys.task(vars.id), ctx.previous);
      for (const [key, rows] of ctx?.lists ?? []) {
        const previous = rows?.find(task => task.id === vars.id);
        if (previous) qc.setQueryData<Task[]>(key, current => current?.map(task => task.id === vars.id ? previous : task));
      }
    },
    onSettled: (_, __, { id }) => {
      qc.invalidateQueries({ queryKey: keys.task(id) });
      qc.invalidateQueries({ queryKey: ['tasks'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['workload'] });
      qc.invalidateQueries({ queryKey: ['activity'] });
      qc.invalidateQueries({ queryKey: ['tree'] });
    },
  });
};

export const useCreateTask = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.tasks.create,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] });
      qc.invalidateQueries({ queryKey: ['tree'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
};

export const useNotifications = () =>
  useQuery({ queryKey: keys.notifications, queryFn: () => api.notifications.list(), refetchInterval: 60_000 });

export const useActivity = (entityType?: string, entityId?: string) =>
  useQuery({
    queryKey: [...keys.activity, entityType, entityId],
    queryFn: async () => {
      const events = await api.activity(150);
      return events.filter((e) => (!entityType || e.entity_type === entityType) && (!entityId || e.entity_id === entityId));
    },
  });
