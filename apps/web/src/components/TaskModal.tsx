import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AlarmClock, ArrowUpRight, CalendarDays, CheckSquare, ChevronRight,
  CirclePlay, Clock, Copy, Download, ExternalLink, FileText, Flag, Link2, ListTree,
  MessageSquare, MoreHorizontal, Paperclip, Play, Plus, RefreshCw, Repeat, Square,
  Tag as TagIcon, Timer, Trash2, Upload, UserPlus, X,
} from 'lucide-react';
import {
  cn, fmtDate, fmtDateTime, fmtDuration, fmtMinutes, isOverdue, PRIORITY_META, relTime,
} from '../lib/utils';
import type { Comment, CustomFieldDef, Status, Tag, Task, TimeEntry } from '../lib/types';
import {
  useComments, useCreateTask, useMembers, useTask, useUpdateTask, useInvalidate, useTree, useWorkspace,
} from '../lib/queries';
import { api, isDemo, submitTaskReview, type ReviewDecision } from '../lib/api';
import { managesTasks } from '../lib/access';
import { RecurrenceEditor } from './RecurrenceEditor';
import { useApp } from '../store/app';
import {
  Avatar, AvatarStack, Badge, Button, Checkbox, IconButton, Menu, MenuItem, Modal,
  Progress, Spinner, StatusDot, Tabs, Tooltip,
} from './ui';
import {
  AssigneePicker, CustomFieldCell, DateField, PriorityPicker, StatusPicker, TagPicker,
} from './fields';

const FALLBACK_STATUSES: Status[] = [
  { id: 'st1', name: 'Backlog', color: '#94a3b8', bucket: 'not_started', position: 0 },
  { id: 'st2', name: 'To Do', color: '#60a5fa', bucket: 'not_started', position: 1 },
  { id: 'st3', name: 'In Progress', color: '#f59e0b', bucket: 'active', position: 2 },
  { id: 'st4', name: 'In Review', color: '#a78bfa', bucket: 'active', position: 3 },
  { id: 'st5', name: 'Complete', color: '#22c55e', bucket: 'done', position: 4 },
  { id: 'st6', name: 'Closed', color: '#475569', bucket: 'closed', position: 5 },
];

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'subtasks', label: 'Subtasks' },
  { id: 'comments', label: 'Comments' },
  { id: 'files', label: 'Files' },
  { id: 'time', label: 'Time' },
  { id: 'activity', label: 'Activity' },
];

export function TaskModal() {
  const taskId = useApp((s) => s.taskModalId);
  const openTask = useApp((s) => s.openTask);
  const { data: task, isLoading } = useTask(taskId);
  const { data: comments = [] } = useComments(taskId);
  const { data: members = [] } = useMembers();
  const { data: tree } = useTree();
  const { data: workspace } = useWorkspace();
  const timeAllowed = Boolean(workspace) && workspace?.features?.time !== false;
  const canManage = task?.canManage ?? managesTasks(workspace?.role);
  const update = useUpdateTask();
  const createTask = useCreateTask();
  const invalidate = useInvalidate();
  const [tab, setTab] = useState('overview');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [commentText, setCommentText] = useState('');
  const [handoffTo, setHandoffTo] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [reviewPending, setReviewPending] = useState(false);
  const [actionError, setActionError] = useState('');
  const [subtaskTitle, setSubtaskTitle] = useState('');
  const [checklistInput, setChecklistInput] = useState('');
  const [newTag, setNewTag] = useState('');
  const [tags, setTags] = useState<Tag[]>([]);
  const [timeEntries, setTimeEntries] = useState<TimeEntry[]>([]);
  const [savedFlash, setSavedFlash] = useState(false);
  const [timer, setTimer] = useState<{ taskId: number; startedAt: number } | null>(null);
  const [annotation, setAnnotation] = useState<{ x: number; y: number } | null>(null);
  const [commentPending, setCommentPending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const statuses = useMemo(() => {
    if (!task) return FALLBACK_STATUSES;
    const list = tree?.spaces.flatMap((s) => s.lists).find((l) => l.id === task.primary_list_id);
    return list?.statuses?.length ? list.statuses : FALLBACK_STATUSES;
  }, [tree, task]);

  useEffect(() => {
    if (!task) return;
    setDraftTitle(task.title);
    setDraftDescription(task.description_text ?? '');
    setHandoffTo('');
    setReviewNote('');
    setActionError('');
  }, [task?.id]);

  useEffect(() => {
    if (!timeAllowed || !taskId || !task || task.canEdit === false) return;
    api.time.active().then(setTimer).catch(() => undefined);
  }, [taskId, task?.id, task?.canEdit, timeAllowed]);

  useEffect(() => {
    api.tags().then(setTags).catch(() => setTags([]));
  }, []);

  useEffect(() => {
    if (!timeAllowed || !taskId || !task || task.canEdit === false) return;
    api.time.taskEntries(taskId).then(setTimeEntries).catch(() => setTimeEntries([]));
  }, [taskId, task?.id, task?.canEdit, timer, timeAllowed]);

  useEffect(() => {
    if (!savedFlash) return;
    const t = setTimeout(() => setSavedFlash(false), 1400);
    return () => clearTimeout(t);
  }, [savedFlash]);

  if (!taskId) return null;

  const patch = (values: Record<string, any>) => {
    setActionError('');
    update.mutate({ id: taskId, patch: values }, {
      onSuccess: () => setSavedFlash(true),
      onError: (error) => setActionError(error instanceof Error ? error.message : 'Could not update task.'),
    });
  };

  const assigneeIds = task?.assignees?.map((a) => a.user_id) ?? [];
  const selectedTags = task?.tags?.map((t) => t.id) ?? [];
  const checklists = task?.checklists ?? [];
  const checklistTotal = checklists.reduce((a, c) => a + c.items.length, 0);
  const checklistDone = checklists.reduce((a, c) => a + c.items.filter((i) => i.resolved).length, 0);
  const running = timer?.taskId === taskId;

  const submitComment = async () => {
    if (!commentText.trim() || !task) return;
    setCommentPending(true);
    try {
      await api.comments.add(task.id, commentText.trim(), { assignedTo: handoffTo || undefined });
      setCommentText('');
      setHandoffTo('');
      invalidate('comments');
      invalidate('task');
      invalidate('assigned-comments');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not post comment.');
    } finally {
      setCommentPending(false);
    }
  };

  const addSubtask = async () => {
    if (!subtaskTitle.trim() || !task) return;
    await createTask.mutateAsync({
      listId: task.primary_list_id,
      title: subtaskTitle.trim(),
      fields: { parent_task_id: task.id, status_id: task.status_id },
    });
    setSubtaskTitle('');
    invalidate('task');
  };

  const uploadFile = async (file: File) => {
    if (!task) return;
    await api.files.upload(file, file.name, { type: 'task', id: String(task.id) });
    invalidate('task');
  };

  const review = async (decision: ReviewDecision) => {
    if (!task || reviewPending) return;
    setReviewPending(true);
    setActionError('');
    try {
      await submitTaskReview(task.id, decision, reviewNote.trim() || undefined);
      invalidate('task', 'tasks', 'company-audit');
      setReviewNote('');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not record review.');
    } finally { setReviewPending(false); }
  };

  if (task?.canEdit === false) return (
    <Modal open onClose={() => openTask(null)} width="max-w-xl">
      <div className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <h2 className="break-words text-lg font-semibold">{task.title}</h2>
          <IconButton icon={X} label="Close" onClick={() => openTask(null)} />
        </div>
        <p className="text-xs text-muted">{task.status_name} · Read-only access</p>
        {task.description_text && <p className="whitespace-pre-wrap break-words text-sm">{task.description_text}</p>}
        {task.assignees.length > 0 && <p className="text-xs text-muted">Assigned to {task.assignees.map((assignee) => assignee.name).join(', ')}</p>}
      </div>
    </Modal>
  );

  return (
    <Modal open onClose={() => openTask(null)} width="max-w-5xl" className="max-h-[92vh] overflow-hidden">
      {isLoading || !task ? (
        <div className="flex h-64 items-center justify-center"><Spinner /></div>
      ) : (
        <div className="flex max-h-[92vh] flex-col">
          {/* Header */}
          <div className="flex items-center gap-2 border-b border-line px-4 py-2">
            <div className="flex min-w-0 items-center gap-1.5 text-2xs text-faint">
              <span className="truncate">{task.space_name}</span>
              <ChevronRight size={10} />
              <span className="truncate text-muted">{task.list_name}</span>
              <span className="ml-1 rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-muted">{task.custom_id}</span>
            </div>
            <div className="flex-1" />
            {savedFlash && <span className="flex items-center gap-1 text-2xs text-success"><CheckSquare size={11} /> Saved</span>}
            <Tooltip label="Copy link"><IconButton icon={Link2} label="Copy link" onClick={() => { navigator.clipboard?.writeText(location.href); setSavedFlash(true); }} /></Tooltip>
            <Menu
              align="right"
              width={210}
              trigger={<button className="icon-btn"><MoreHorizontal size={15} /></button>}
            >
              {canManage && <MenuItem icon={Copy} onClick={() => {
                createTask.mutate({ listId: task.primary_list_id, title: `${task.title} (copy)` });
                openTask(null);
              }}>Duplicate</MenuItem>}
              <MenuItem icon={Plus} onClick={() => { useApp.getState().addToTray(task.id); openTask(null); }}>Minimize to tray</MenuItem>
              <div className="divider my-1" />
              {canManage && <MenuItem icon={Trash2} danger onClick={async () => {
                if (!window.confirm('Delete this task?')) return;
                await api.tasks.remove(task.id); invalidate('tasks', 'tree'); openTask(null);
              }}>Delete task</MenuItem>}
            </Menu>
            <IconButton icon={X} label="Close" onClick={() => openTask(null)} />
          </div>

          <div className="flex flex-1 flex-col overflow-y-auto scroll-thin lg:flex-row lg:overflow-hidden">
            {/* Main */}
            <div className="flex min-w-0 flex-1 flex-col lg:overflow-y-auto lg:scroll-thin">
              <div className="px-4 pb-3 pt-4 sm:px-6">
                <textarea
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  readOnly={!canManage}
                  onBlur={() => canManage && draftTitle.trim() && draftTitle !== task.title && patch({ title: draftTitle.trim() })}
                  rows={1}
                  className="w-full resize-none bg-transparent text-xl font-semibold leading-snug tracking-tight outline-none placeholder:text-faint"
                  placeholder="Task title"
                />
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
                  <StatusPicker value={task.status_id} statuses={statuses.filter((status) => canManage || task.review_state === 'approved' || status.id === task.status_id || !['done', 'closed'].includes(status.bucket))} onChange={(id) => patch({ status_id: id })} />
                  {canManage && <div className="flex items-center gap-1"><Flag size={12} /><PriorityPicker value={task.priority} onChange={(p) => patch({ priority: p })} /></div>}
                  {canManage && <div className="flex items-center gap-1"><CalendarDays size={12} /><DateField value={task.due_date} onChange={(iso) => patch({ due_date: iso })} label="Due date" /></div>}
                  {task.review_state === 'approved' && <Badge color="#22c55e">Approved</Badge>}
                  {task.review_state === 'changes_requested' && <Badge color="#f59e0b">Changes requested</Badge>}
                  {task.time_estimate ? <Badge color="#64748b">{fmtMinutes(task.time_estimate)} est.</Badge> : null}
                  {task.time_tracked ? <Badge color="#22c55e">{fmtDuration(task.time_tracked)} tracked</Badge> : null}
                  {timeAllowed && <button
                    className={cn('flex items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs', running ? 'bg-success/10 text-success' : 'text-muted hover:bg-elevated')}
                    onClick={async () => {
                      if (running) { await api.time.stop(); setTimer(null); }
                      else { await api.time.start(task.id); setTimer({ taskId: task.id, startedAt: Date.now() }); }
                    }}
                  >
                    {running ? <Square size={10} /> : <Play size={10} />}
                    {running ? 'Stop timer' : 'Start timer'}
                  </button>}
                </div>
                {task.review_note && <p className="mt-2 whitespace-pre-wrap break-words text-xs text-muted">Review note: {task.review_note}</p>}
                {actionError && <p role="alert" className="mt-2 text-xs text-danger">{actionError}</p>}
                {!isDemo() && canManage && task.status_name?.trim().toLowerCase() === 'in review' && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-line p-2">
                    <input aria-label="Review note" maxLength={2000} className="input min-w-36 flex-1"
                      value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} placeholder="Review note (optional)" />
                    <Button size="sm" variant="primary" disabled={reviewPending} onClick={() => review('approved')}>Approve</Button>
                    <Button size="sm" variant="outline" disabled={reviewPending} onClick={() => review('changes_requested')}>Request changes</Button>
                  </div>
                )}
              </div>

              <div className="px-4 sm:px-6">
                <Tabs tabs={TABS.filter((t) => timeAllowed || t.id !== 'time').map((t) => t.id === 'comments' ? { ...t, count: comments.length } : t)} value={tab} onChange={setTab} className="border-b border-line pb-1" />
              </div>

              <div className="flex-1 px-4 py-4 sm:px-6">
                {tab === 'overview' && (
                  <div className="space-y-6">
                    <div>
                      <p className="label mb-2">Description</p>
                      <textarea
                        value={draftDescription}
                        onChange={(e) => setDraftDescription(e.target.value)}
                        onBlur={() => draftDescription !== (task.description_text ?? '') && patch({ description_text: draftDescription })}
                        placeholder="Add context, acceptance criteria, links…"
                        rows={6}
                        className="textarea min-h-[110px] bg-transparent px-0 leading-relaxed focus:ring-0"
                      />
                    </div>

                    <div>
                      <div className="mb-2 flex items-center justify-between">
                        <p className="label">Checklists</p>
                        <span className="text-2xs tabular-nums text-faint">{checklistDone}/{checklistTotal}</span>
                      </div>
                      <Progress value={checklistTotal ? (checklistDone / checklistTotal) * 100 : 0} className="mb-3" color="#22c55e" />
                      {checklists.map((checklist) => (
                        <div key={checklist.id} className="mb-3">
                          <p className="mb-1 text-xs font-medium text-muted">{checklist.title}</p>
                          <div className="space-y-0.5">
                            {checklist.items.map((item) => (
                              <div key={item.id} className="group flex items-center gap-2 rounded-md px-1 py-1 hover:bg-elevated">
                                <Checkbox
                                  checked={item.resolved}
                                  onChange={async (v) => { await api.checklists.toggle(task.id, item.id, v); invalidate('task'); }}
                                />
                                <span className={cn('flex-1 text-[13px]', item.resolved && 'text-faint line-through')}>{item.content}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                      <div className="flex items-center gap-1.5">
                        <Plus size={12} className="text-faint" />
                        <input
                          aria-label="Add checklist item"
                          value={checklistInput}
                          onChange={(e) => setChecklistInput(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key === 'Enter' && checklistInput.trim()) {
                              try {
                                await api.checklists.add(task.id, checklistInput.trim());
                                setChecklistInput('');
                                invalidate('task', 'tasks');
                              } catch (error) {
                                setActionError(error instanceof Error ? error.message : 'Could not add checklist item');
                              }
                            }
                          }}
                          placeholder="Add checklist item…"
                          className="flex-1 bg-transparent py-1 text-xs outline-none placeholder:text-faint"
                        />
                      </div>
                    </div>

                    <div>
                      <p className="label mb-2">Subtasks <span className="text-faint">({task.subtasks?.length ?? 0})</span></p>
                      <div className="space-y-0.5">
                        {(task.subtasks ?? []).map((sub) => (
                          <button
                            key={sub.id}
                            onClick={() => openTask(sub.id as number)}
                            className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-elevated"
                          >
                            <StatusDot color={sub.status_color} />
                            <span className="flex-1 truncate text-[13px]">{sub.title}</span>
                            <AvatarStack users={[]} />
                            <ChevronRight size={12} className="text-faint" />
                          </button>
                        ))}
                      </div>
                      {canManage && <div className="mt-1 flex items-center gap-1.5">
                        <Plus size={12} className="text-faint" />
                        <input
                          value={subtaskTitle}
                          onChange={(e) => setSubtaskTitle(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && addSubtask()}
                          placeholder="Add subtask…"
                          className="flex-1 bg-transparent py-1 text-xs outline-none placeholder:text-faint"
                        />
                      </div>}
                    </div>

                    {task.dependencies && task.dependencies.length > 0 && (
                      <div>
                        <p className="label mb-2">Dependencies</p>
                        <div className="space-y-1">
                          {task.dependencies.map((dep) => (
                            <div key={dep.id} className="flex items-center gap-2 rounded-md border border-line px-2 py-1.5 text-xs">
                              <Link2 size={12} className="text-faint" />
                              <span className="text-muted">{dep.dep_type === 'blocking' ? 'Blocks' : dep.dep_type === 'waiting_on' ? 'Waiting on' : 'Linked'}</span>
                              <span className="flex-1 truncate">{dep.related_title ?? `Task ${dep.related_task_id}`}</span>
                              <span className="text-2xs text-faint">{dep.related_due ? fmtDate(dep.related_due) : ''}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {tab === 'subtasks' && (
                  <div className="space-y-1">
                    {(task.subtasks ?? []).map((sub) => (
                      <button key={sub.id} onClick={() => openTask(sub.id as number)} className="flex w-full items-center gap-2 rounded-md border border-line px-2.5 py-2 text-left hover:bg-elevated">
                        <StatusDot color={sub.status_color} />
                        <span className="flex-1 text-[13px]">{sub.title}</span>
                        <span className="text-2xs text-faint">{sub.due_date ? fmtDate(sub.due_date) : ''}</span>
                        <ChevronRight size={12} className="text-faint" />
                      </button>
                    ))}
                    <div className="flex items-center gap-2 rounded-md border border-dashed border-line px-2.5 py-2">
                      <Plus size={13} className="text-faint" />
                      <input
                        value={subtaskTitle}
                        onChange={(e) => setSubtaskTitle(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && addSubtask()}
                        placeholder="Add a subtask and press Enter"
                        className="flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
                      />
                    </div>
                  </div>
                )}

                {tab === 'comments' && (
                  <div className="space-y-3">
                    {comments.map((comment) => (
                      <div key={comment.id} className="group flex gap-2.5">
                        <Avatar name={comment.author_name} size={24} className="mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-medium">{comment.author_name}</span>
                            <span className="text-2xs text-faint">{relTime(comment.created_at)}</span>
                            {comment.assigned_to && <Badge color="#f59e0b">assigned</Badge>}
                            {comment.resolved && <Badge color="#22c55e">resolved</Badge>}
                          </div>
                          <p className="mt-0.5 whitespace-pre-wrap text-[13px] leading-relaxed text-muted">{comment.body_text}</p>
                          <div className="mt-1 flex items-center gap-2">
                            {(comment.reactions ?? []).map((r, i) => (
                              <span key={i} className="rounded-full border border-line bg-elevated px-1.5 py-0.5 text-2xs">{r.emoji} 1</span>
                            ))}
                            <button className="text-2xs text-faint hover:text-ink" onClick={() => api.comments.resolve(comment.id, !comment.resolved).then(() => invalidate('comments'))}>
                              {comment.resolved ? 'Reopen' : 'Resolve'}
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                    {!comments.length && <p className="py-6 text-center text-xs text-muted">No comments yet. Start the thread.</p>}
                    <div className="rounded-xl border border-line p-2">
                      <textarea
                        value={commentText}
                        onChange={(e) => setCommentText(e.target.value)}
                        placeholder="Write a comment… use @ to mention, or assign it as an approval"
                        rows={2}
                        className="w-full resize-none bg-transparent px-1 text-[13px] outline-none placeholder:text-faint"
                      />
                      <div className="mt-1 flex items-center gap-2">
                        <select aria-label="Hand off comment to" className="input max-w-48"
                          value={handoffTo} onChange={(event) => setHandoffTo(event.target.value)}>
                          <option value="">No handoff</option>
                          {members.filter((member) => member.role !== 'guest' && (!member.status || member.status === 'active')).map((member) => (
                            <option key={member.id} value={member.id}>{member.name}</option>
                          ))}
                        </select>
                        <div className="flex-1" />
                        <Button size="sm" variant="primary" onClick={submitComment} disabled={!commentText.trim()} loading={commentPending}>Comment</Button>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {['👍 Looks good', '🚀 Ship it', '🙋 Needs input'].map((q) => (
                        <button key={q} onClick={() => setCommentText(q)} className="rounded-full border border-line px-2 py-0.5 text-2xs text-muted hover:border-faint hover:text-ink">{q}</button>
                      ))}
                    </div>
                  </div>
                )}

                {tab === 'files' && (
                  <div className="space-y-3">
                    <input
                      ref={fileInput}
                      type="file"
                      className="hidden"
                      onChange={(e) => e.target.files?.[0] && uploadFile(e.target.files[0])}
                    />
                    <button
                      onClick={() => fileInput.current?.click()}
                      className="flex w-full flex-col items-center gap-1.5 rounded-xl border border-dashed border-line py-8 text-xs text-muted hover:border-brand/40 hover:text-ink"
                    >
                      <Upload size={18} />
                      Drop files or click to upload to local MinIO
                      <span className="text-2xs text-faint">Images, PDFs, videos and recordings up to 1 GB</span>
                    </button>
                    {(task.attachments ?? []).map((att) => (
                      <div key={att.id} className="rounded-xl border border-line p-3">
                        <div className="flex items-center gap-2">
                          <FileText size={15} className="text-muted" />
                          <span className="flex-1 truncate text-xs">{att.filename}</span>
                          <span className="text-2xs text-faint">{(att.size_bytes / 1024).toFixed(0)} KB</span>
                          {att.url && <a href={att.url} target="_blank" rel="noreferrer" className="text-2xs text-brand">Open</a>}
                        </div>
                        {att.mime_type?.startsWith('image/') && att.url && (
                          <div className="relative mt-2 overflow-hidden rounded-lg">
                            <img
                              src={att.url}
                              alt={att.filename}
                              className="max-h-72 w-full object-contain"
                              onClick={(e) => {
                                const rect = e.currentTarget.getBoundingClientRect();
                                setAnnotation({ x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height });
                              }}
                            />
                            {annotation && (
                              <span
                                className="absolute flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-brand text-[10px] font-bold text-white ring-2 ring-white/70"
                                style={{ left: `${annotation.x * 100}%`, top: `${annotation.y * 100}%` }}
                              >
                                1
                              </span>
                            )}
                            <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-2xs text-white">Click to pin a proofing annotation</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {timeAllowed && tab === 'time' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between rounded-xl border border-line p-3">
                      <div>
                        <p className="text-xs text-muted">Tracked on this task</p>
                        <p className="text-lg font-semibold tabular-nums">{fmtDuration(task.time_tracked ?? 0)}</p>
                        <p className="text-2xs text-faint">Estimate {fmtMinutes(task.time_estimate) || '—'}</p>
                      </div>
                      <Button variant={running ? 'danger' : 'primary'} onClick={async () => {
                        if (running) { await api.time.stop(); setTimer(null); }
                        else { await api.time.start(task.id); setTimer({ taskId: task.id, startedAt: Date.now() }); }
                        invalidate('task');
                      }}>
                        {running ? <Square size={12} /> : <Play size={12} />}
                        {running ? 'Stop' : 'Start timer'}
                      </Button>
                    </div>
                    <div className="rounded-xl border border-line">
                      {timeEntries.map((entry) => (
                        <div key={entry.id} className="flex items-center gap-2 border-b border-line/60 px-3 py-2 text-xs last:border-0">
                          <Timer size={12} className="text-faint" />
                          <span className="flex-1">{entry.notes || entry.user_name || 'Focus session'}</span>
                          <span className="text-2xs text-faint">{fmtDate(entry.started_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
                          <span className="tabular-nums text-muted">{fmtDuration(entry.duration_seconds)}</span>
                        </div>
                      ))}
                      {!timeEntries.length && <p className="p-3 text-xs text-muted">No time entries yet.</p>}
                    </div>
                  </div>
                )}

                {tab === 'activity' && (
                  <div className="space-y-2">
                    {[...(task.activity ?? []), {
                      id: 'seed', entity_type: 'task', entity_id: String(task.id), actor_id: 'u1', actor_name: 'Maya Chen',
                      verb: 'task.created', created_at: task.created_at ?? new Date().toISOString(),
                    }].map((event: any) => (
                      <div key={event.id} className="flex items-start gap-2.5 text-xs">
                        <span className="mt-1 h-1.5 w-1.5 rounded-full bg-brand" />
                        <div>
                          <p><span className="font-medium">{event.actor_name ?? 'Someone'}</span> <span className="text-muted">{String(event.verb).replace('task.', '').replace(/_/g, ' ')}</span></p>
                          <p className="text-2xs text-faint">{relTime(event.created_at)}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Right rail */}
            {canManage && <aside className="w-full shrink-0 border-t border-line bg-bg/40 p-4 lg:w-[258px] lg:overflow-y-auto lg:border-l lg:border-t-0 lg:scroll-thin">
              <div className="space-y-4">
                <div>
                  <p className="label mb-1.5">Assignees</p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {task.assignees.map((a) => (
                      <span key={a.user_id} className="inline-flex items-center gap-1 rounded-full border border-line bg-surface py-0.5 pl-0.5 pr-1.5 text-2xs">
                        <Avatar name={a.name} size={16} />
                        {a.name}
                      </span>
                    ))}
                    <AssigneePicker selected={assigneeIds} users={members.filter((member) => !member.status || member.status === 'active')} onChange={(ids) => patch({ assignees: ids })}>
                      <button className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-faint text-faint hover:border-brand hover:text-brand">
                        <Plus size={11} />
                      </button>
                    </AssigneePicker>
                  </div>
                </div>

                <div>
                  <p className="label mb-1.5">Dates</p>
                  <div className="space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-muted">Start</span>
                      <DateField value={task.start_date} onChange={(iso) => patch({ start_date: iso })} />
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted">Due</span>
                      <DateField value={task.due_date} onChange={(iso) => patch({ due_date: iso })} />
                    </div>
                    {isOverdue(task) && <p className="text-2xs text-danger">Overdue by {Math.ceil((Date.now() - new Date(task.due_date!).getTime()) / 86400000)}d</p>}
                  </div>
                </div>

                <div>
                  <p className="label mb-1.5">Estimate & points</p>
                  <div className="flex items-center gap-2 text-xs">
                    <input
                      type="number"
                      value={task.time_estimate ? Math.round(task.time_estimate / 60) : ''}
                      onChange={(e) => patch({ time_estimate: e.target.value ? Number(e.target.value) * 60 : null })}
                      placeholder="0"
                      className="h-7 w-16 rounded-md border border-line bg-surface px-1.5 text-xs"
                    />
                    <span className="text-faint">min</span>
                    <input
                      type="number"
                      value={task.sprint_points ?? ''}
                      onChange={(e) => patch({ sprint_points: e.target.value ? Number(e.target.value) : null })}
                      placeholder="0"
                      className="ml-auto h-7 w-14 rounded-md border border-line bg-surface px-1.5 text-xs"
                    />
                    <span className="text-faint">pts</span>
                  </div>
                </div>

                <div>
                  <p className="label mb-1.5">Tags</p>
                  <div className="flex flex-wrap items-center gap-1">
                    {task.tags.map((tag) => (
                      <Badge key={tag.id} color={tag.color}>{tag.name}</Badge>
                    ))}
                    <TagPicker selected={selectedTags} tags={tags} onChange={(ids) => patch({ tags: ids })}>
                      <button className="rounded-full border border-dashed border-faint px-1.5 py-0.5 text-2xs text-faint hover:border-brand hover:text-brand">+ tag</button>
                    </TagPicker>
                  </div>
                </div>

                <div className="divider" />

                <div>
                  <p className="label mb-2 flex items-center justify-between">
                    Custom fields
                    <span className="text-faint normal-case tracking-normal">{(task.fieldDefs ?? []).length}</span>
                  </p>
                  <div className="space-y-2.5">
                    {(task.fieldDefs ?? []).slice(0, 8).map((def) => (
                      <div key={def.id}>
                        <p className="mb-0.5 text-2xs text-faint">{def.name}</p>
                        <CustomFieldCell
                          def={def}
                          value={(task.customValues ?? {})[def.id]}
                          users={members}
                          onChange={(value) => patch({ custom_fields: { [def.id]: value } })}
                        />
                      </div>
                    ))}
                    {!(task.fieldDefs ?? []).length && <p className="text-2xs text-faint">No custom fields on this list.</p>}
                  </div>
                </div>

                <div className="divider" />

                <div className="space-y-1.5 text-xs">
                  <p className="label mb-1">Relationships</p>
                  <button className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-muted hover:bg-elevated hover:text-ink">
                    <Link2 size={12} /> Linked tasks
                  </button>
                  <button className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-muted hover:bg-elevated hover:text-ink">
                    <FileText size={12} /> Linked docs
                  </button>
                  <button className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-muted hover:bg-elevated hover:text-ink">
                    <ExternalLink size={12} /> External URL
                  </button>
                </div>
                {!isDemo() && <RecurrenceEditor key={task.id} taskId={task.id} openTask={openTask} onChange={() => invalidate('tasks', 'dashboard', 'team-workload')} />}

                <div className="rounded-lg border border-line bg-surface p-2 text-2xs text-faint">
                  <p className="flex items-center gap-1 text-muted"><Activity size={10} /> Activity</p>
                  <p className="mt-1">Created {task.created_at ? relTime(task.created_at) : 'recently'} · Updated {task.updated_at ? relTime(task.updated_at) : 'just now'}</p>
                </div>
              </div>
            </aside>}
          </div>
        </div>
      )}
    </Modal>
  );
}
