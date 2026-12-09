import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AtSign, Check, Hash, Lock, MessageSquare, Mic, MicOff, MoreHorizontal, Paperclip,
  Phone, Plus, ScreenShare, Send, Smile, Sparkles, Square, Video, VideoOff, X,
} from 'lucide-react';
import { api, reactToMessage } from '../lib/api';
import { getSocket } from '../lib/realtime';
import { useTree, useWorkspace } from '../lib/queries';
import { managesTasks } from '../lib/access';
import { useApp } from '../store/app';
import { Avatar, Badge, Button, EmptyState, IconButton, Menu, MenuItem, Tooltip } from '../components/ui';
import { cn, relTime } from '../lib/utils';
import type { Channel, Message } from '../lib/types';
import { Huddle } from '../components/Huddle';
import { ChannelFiles } from '../components/ChannelFiles';

function groupMessages(messages: Message[]) {
  const groups: Array<{ day: string; items: Message[] }> = [];
  for (const message of messages) {
    const day = new Date(message.created_at).toDateString();
    const last = groups[groups.length - 1];
    if (last?.day === day) last.items.push(message);
    else groups.push({ day, items: [message] });
  }
  return groups;
}

export function ChatPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data: tree } = useTree();
  const { data: workspace } = useWorkspace();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState('');
  const [thread, setThread] = useState<Message | null>(null);
  const [replyText, setReplyText] = useState('');
  const [huddle, setHuddle] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const [picker, setPicker] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const channelId = id ?? channels[0]?.id;
  const channel = channels.find((c) => c.id === channelId);

  useEffect(() => {
    api.channels().then(setChannels).catch(() => undefined);
  }, []);

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;
    const onMessage = (payload: { channelId?: string }) => {
      if (payload?.channelId !== channelId) return;
      api.messages.list(payload.channelId).then(setMessages).catch(() => undefined);
    };
    socket.on('message.created', onMessage);
    return () => { socket.off('message.created', onMessage); };
  }, [channelId]);

  useEffect(() => {
    if (!channelId) return;
    api.messages.list(channelId).then(setMessages).catch(() => setMessages([]));
  }, [channelId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, channelId]);

  const groups = useMemo(() => groupMessages(messages), [messages]);
  const replies = thread ? messages.filter((m) => m.parent_message_id === thread.id) : [];

  const send = async () => {
    if (!text.trim() || !channelId) return;
    setSending(true);
    try {
      const message = await api.messages.send(channelId, text.trim());
      setMessages((m) => [...m, message]);
      setText('');
    } finally {
      setSending(false);
    }
  };

  const lists = tree?.spaces.flatMap((s) => s.lists) ?? [];
  const [channelError, setChannelError] = useState('');
  const createChannel = async () => {
    const name = window.prompt('Channel name (without #)')?.trim();
    if (!name) return;
    setChannelError('');
    try {
      const created = await api.createChannel({ name: name.toLowerCase().replace(/\s+/g, '-') });
      setChannels((current) => [...current, created]);
      navigate(`/chat/${created.id}`);
    } catch (error) {
      setChannelError(error instanceof Error ? error.message : 'Could not create the channel.');
    }
  };

  return (
    <div className="flex h-full">
      <aside className="hidden w-[218px] shrink-0 flex-col border-r border-line bg-surface/40 md:flex">
        <div className="flex h-10 items-center justify-between px-2.5">
          <span className="text-xs font-semibold">Chat</span>
          <IconButton
            icon={Plus}
            label="New channel"
            onClick={createChannel}
          />
        </div>
        <div className="flex-1 overflow-y-auto px-1.5 scroll-thin">
          <p className="px-1.5 py-1 text-2xs font-semibold uppercase tracking-wider text-faint">Channels</p>
          {channels.filter((c) => c.kind === 'channel').map((c) => (
            <button
              key={c.id}
              onClick={() => navigate(`/chat/${c.id}`)}
              className={cn('flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs', channelId === c.id ? 'bg-elevated text-ink' : 'text-muted hover:bg-elevated/60 hover:text-ink')}
            >
              <Hash size={12} className="shrink-0 opacity-60" />
              <span className="flex-1 truncate">{c.name}</span>
              {Boolean(c.unread) && <span className="rounded-full bg-brand px-1 text-[9px] font-semibold text-brand-ink">{c.unread}</span>}
            </button>
          ))}
          <p className="mt-2 px-1.5 py-1 text-2xs font-semibold uppercase tracking-wider text-faint">Direct messages</p>
          {channels.filter((c) => c.kind !== 'channel').map((c) => (
            <button
              key={c.id}
              onClick={() => navigate(`/chat/${c.id}`)}
              className={cn('flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs', channelId === c.id ? 'bg-elevated text-ink' : 'text-muted hover:bg-elevated/60 hover:text-ink')}
            >
              <Avatar name={c.name} size={16} />
              <span className="flex-1 truncate">{c.name}</span>
              {c.kind === 'group_dm' && <span className="text-2xs text-faint">group</span>}
            </button>
          ))}
        </div>
        <div className="border-t border-line p-2">
          <p className="flex items-center gap-1 text-2xs text-faint"><Lock size={9} /> Local workspace chat</p>
          <p className="mt-0.5 text-2xs text-faint">Messages stay on this server.</p>
        </div>
      </aside>

      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line p-2 md:hidden">
          <select className="input min-h-11" aria-label="Select channel" value={channelId ?? ''} onChange={(event) => navigate(`/chat/${event.target.value}`)}>
            {!channels.length && <option value="">No channels</option>}
            {channels.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
          <IconButton icon={Plus} className="h-11 w-11" label="Create channel" onClick={createChannel} />
        </div>
        {channelError && channel && <p role="alert" className="px-3 py-2 text-xs text-danger">{channelError}</p>}
        {channel ? (
          <>
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
              <span className="text-sm font-semibold">{channel.kind === 'channel' ? `#${channel.name}` : channel.name}</span>
              <span className="hidden truncate text-2xs text-faint sm:inline">{channel.topic}</span>
              <div className="ml-auto flex items-center gap-1">
                <Button size="sm" variant="outline" aria-expanded={showFiles} onClick={() => setShowFiles((value) => !value)}>Files</Button>
                <Button size="sm" variant="outline" onClick={() => setHuddle(true)}><Video size={12} /> Huddle</Button>
                <IconButton icon={MoreHorizontal} label="Copy channel link" onClick={async () => {
                  try { await navigator.clipboard.writeText(new URL(`/chat/${channel.id}`, location.origin).href); setChannelError(''); }
                  catch { setChannelError('Could not copy the channel link.'); }
                }} />
              </div>
            </div>
            {showFiles && <div className="border-b border-line p-2"><ChannelFiles key={channel.id} channelId={channel.id} /></div>}

            <div className="flex-1 overflow-y-auto scroll-thin px-3 py-3">
              {groups.map((group) => (
                <div key={group.day} className="mb-4">
                  <div className="mb-2 flex items-center gap-2">
                    <div className="h-px flex-1 bg-line" />
                    <span className="text-2xs text-faint">
                      {new Date(group.day).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}
                    </span>
                    <div className="h-px flex-1 bg-line" />
                  </div>
                  {group.items.filter((m) => !m.parent_message_id).map((message) => (
                    <div key={message.id} className="group mb-3 flex gap-2.5">
                      <Avatar name={message.author_name} size={26} className="mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold">{message.author_name}</span>
                          <span className="text-2xs text-faint">{relTime(message.created_at)}</span>
                          {message.edited_at && <span className="text-2xs text-faint">(edited)</span>}
                        </div>
                        <p className="mt-0.5 whitespace-pre-wrap text-[13px] leading-relaxed text-muted">{message.body_text}</p>
                        {message.task_id && (
                          <button
                            onClick={() => useApp.getState().openTask(message.task_id!)}
                            className="mt-1.5 flex max-w-sm items-center gap-2 rounded-lg border border-line bg-surface px-2 py-1.5 text-left hover:border-brand/40"
                          >
                            <Check size={12} className="text-success" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium">{message.task_title}</span>
                              <span className="block text-2xs text-faint">{message.task_custom_id} · created from chat</span>
                            </span>
                          </button>
                        )}
                        <div className="mt-1 flex items-center gap-1.5">
                          {(message.reactions ?? []).map((reaction, i) => (
                            <span key={i} className="rounded-full border border-line bg-elevated px-1.5 py-0.5 text-2xs">{reaction.emoji} 1</span>
                          ))}
                          <div className="flex items-center gap-0.5 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                            {['👍', '🚀', '🎯'].map((emoji) => <button key={emoji} aria-label={`React ${emoji}`} className="rounded px-1 text-2xs hover:bg-elevated" onClick={async () => {
                              try { await reactToMessage(message.id, emoji); setMessages(await api.messages.list(channel.id)); }
                              catch (error) { setChannelError(error instanceof Error ? error.message : 'Could not add reaction.'); }
                            }}>{emoji}</button>)}
                            <button onClick={() => setThread(message)} className="flex items-center gap-0.5 rounded px-1 text-2xs text-muted hover:bg-elevated">
                              <MessageSquare size={10} /> {message.reply_count || 'reply'}
                            </button>
                            {managesTasks(workspace?.role) && workspace?.features?.tasks !== false && <Menu
                              align="left"
                              width={200}
                              trigger={<button className="flex items-center gap-0.5 rounded px-1 text-2xs text-muted hover:bg-elevated"><Plus size={10} /> task</button>}
                            >
                              {managesTasks(workspace?.role) && <MenuItem icon={Check} onClick={() => setPicker(message)}>Convert to task…</MenuItem>}
                            </Menu>}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
              <div ref={bottomRef} />
            </div>

            <div className="shrink-0 border-t border-line p-2.5">
              <div className="rounded-xl border border-line bg-surface focus-within:border-brand/50">
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
                  }}
                  placeholder={`Message ${channel.kind === 'channel' ? `#${channel.name}` : channel.name}…  Enter to send, Shift+Enter for newline`}
                  rows={2}
                  className="w-full resize-none bg-transparent px-2.5 pt-2 text-[13px] outline-none placeholder:text-faint"
                />
                <div className="flex items-center gap-1 px-1.5 pb-1.5">
                  <IconButton icon={AtSign} label="Insert mention" className="h-6 w-6" onClick={() => setText((value) => value + (value && !value.endsWith(' ') ? ' @' : '@'))} />
                  <Menu trigger={<IconButton icon={Smile} label="Insert emoji" className="h-6 w-6" />}>
                    {['👍', '🚀', '🎯'].map((emoji) => <MenuItem key={emoji} onClick={() => setText((value) => value + emoji)}>{emoji}</MenuItem>)}
                  </Menu>
                  <span className="ml-auto" />
                  <Button size="sm" variant="primary" onClick={send} disabled={!text.trim()} loading={sending}>
                    <Send size={11} /> Send
                  </Button>
                </div>
              </div>
            </div>

            {thread && (
              <aside className="absolute inset-y-0 right-0 z-20 flex w-[300px] max-w-full flex-col border-l border-line bg-surface shadow-pop">
                <div className="flex h-10 items-center justify-between border-b border-line px-2.5">
                  <span className="text-xs font-semibold">Thread</span>
                  <IconButton icon={X} label="Close thread" onClick={() => setThread(null)} />
                </div>
                <div className="flex-1 overflow-y-auto p-2.5 scroll-thin">
                  <div className="mb-3 rounded-lg bg-elevated p-2">
                    <p className="text-2xs font-semibold">{thread.author_name}</p>
                    <p className="mt-0.5 text-xs text-muted">{thread.body_text}</p>
                  </div>
                  <p className="mb-1 text-2xs text-faint">{replies.length} replies</p>
                  {replies.map((reply) => (
                    <div key={reply.id} className="mb-2 flex gap-1.5">
                      <Avatar name={reply.author_name} size={18} />
                      <div>
                        <p className="text-2xs font-medium">{reply.author_name}</p>
                        <p className="text-xs text-muted">{reply.body_text}</p>
                      </div>
                    </div>
                  ))}
                  {!replies.length && <p className="text-2xs text-faint">No replies yet.</p>}
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!thread || !replyText.trim()) return;
                    const reply = await api.messages.send(channelId, replyText.trim(), thread.id);
                    setMessages((current) => [...current, reply]);
                    setReplyText('');
                  }}
                  className="flex items-center gap-1.5 border-t border-line p-2"
                >
                  <input
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="Reply in thread…"
                    className="input h-8 flex-1 text-xs"
                  />
                  <Button type="submit" size="sm" variant="primary" disabled={!replyText.trim()}>Reply</Button>
                </form>
              </aside>
            )}

            {huddle && <Huddle channel={channel} onClose={() => setHuddle(false)} />}
          </>
        ) : (
            <EmptyState icon={MessageSquare} title={channels.length ? 'Select a channel' : 'No channels yet'}
              description={channelError || (channels.length ? 'Open a channel to join its conversation.' : 'Create a channel to start a team conversation.')}
              action={<Button variant="primary" className="min-h-11" onClick={createChannel}>New channel</Button>} />
        )}
      </div>

      {picker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setPicker(null)}>
          <div className="w-full max-w-sm rounded-xl border border-line bg-surface p-3 shadow-pop" onClick={(e) => e.stopPropagation()}>
            <p className="mb-2 text-xs font-semibold">Create task from message</p>
            <div className="max-h-56 space-y-1 overflow-y-auto scroll-thin">
              {lists.map((list) => (
                <button
                  key={list.id}
                  onClick={async () => {
                    const task = await api.messages.toTask(picker.id, list.id);
                    setPicker(null);
                    if (task) useApp.getState().openTask(task.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-elevated"
                >
                  <Hash size={11} className="text-faint" /> {list.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
