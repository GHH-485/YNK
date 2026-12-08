import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot, Brain, Check, Copy, Cpu, FileSearch, FileText, Loader2, Mic, Plus,
  Send, Shield, Sparkles, Trash2, Zap,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useApp } from '../store/app';
import { Badge, Button, IconButton, Spinner, Tooltip } from '../components/ui';
import { cn, relTime } from '../lib/utils';
import type { AiSource } from '../lib/types';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  sources?: AiSource[];
  at: number;
}

const PROMPTS = [
  'What is at risk for the launch this week?',
  'Summarise decisions from the pricing doc',
  'Which tasks are blocked or overdue?',
  'Draft a standup update for my team',
  'What did engineering commit to this sprint?',
];

const AGENTS = [
  { id: 'pm', name: 'Project pulse', icon: Zap, description: 'Scans open tasks, overdue work and blockers, then writes a daily health brief.', prompt: 'Give me the project pulse for the workspace' },
  { id: 'standup', name: 'Standup writer', icon: Sparkles, description: 'Turns yesterday’s activity into a concise standup update per person.', prompt: 'Draft a standup update for the team based on recent activity' },
  { id: 'docs', name: 'Docs librarian', icon: FileSearch, description: 'Finds stale or unverified wiki pages that need an owner.', prompt: 'Which documentation looks stale or unverified?' },
  { id: 'test', name: 'Test-case generator', icon: Bot, description: 'Creates acceptance criteria and edge cases from a task description.', prompt: 'Generate acceptance criteria for the launch checklist task' },
];

export function AiPage() {
  const openTask = useApp((s) => s.openTask);
  const [tab, setTab] = useState<'chat' | 'agents'>('chat');
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Hi Maya — I’m YNK Brain, running against your local workspace. I read tasks, docs, comments and chat without sending anything off this machine. Ask me about status, risks, owners or decisions, and I’ll cite the sources I used.',
      at: Date.now(),
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<any>(null);
  const { data: agents = [] } = useQuery({ queryKey: ['ai-agents'], queryFn: () => api.agents.list() });
  const [copied, setCopied] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.ai.status().then(setStatus).catch(() => undefined);
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, busy]);

  const localModelOffline = status?.config?.provider === 'ollama' && status?.ollama?.ok === false;
  const ask = async (question: string) => {
    if (!question.trim() || busy || localModelOffline) return;
    const userMessage: ChatMessage = { id: `u-${Date.now()}`, role: 'user', text: question.trim(), at: Date.now() };
    setMessages((m) => [...m, userMessage]);
    setInput('');
    setBusy(true);
    try {
      const res = await api.ai.chat(question.trim());
      setMessages((m) => [...m, {
        id: `a-${Date.now()}`, role: 'assistant', text: res.answer, sources: res.sources, at: Date.now(),
      }]);
    } catch (error) {
      setMessages((m) => [...m, {
        id: `e-${Date.now()}`, role: 'assistant',
        text: `I could not reach the local model. ${error instanceof Error ? error.message : ''}\n\nStart Ollama with \`docker compose up -d ollama\` and pull a model (\`ollama pull llama3.1:8b\`), then try again.`,
        at: Date.now(),
      }]);
    } finally {
      setBusy(false);
    }
  };

  const model = status?.config?.chatModel ?? 'llama3.1:8b';
  const sourceCount = useMemo(() => messages.reduce((a, m) => a + (m.sources?.length ?? 0), 0), [messages]);

  return (
    <div className="flex h-full">
      <aside className="hidden w-[236px] shrink-0 flex-col border-r border-line bg-surface/40 p-2 md:flex">
        <div className="mb-2 flex items-center gap-1.5 px-1">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-brand/15 text-brand"><Brain size={13} /></span>
          <span className="text-xs font-semibold">YNK Brain</span>
          <Badge color="#22c55e" className="ml-auto">local</Badge>
        </div>
        <Button variant="outline" size="sm" className="mb-2 w-full justify-start" onClick={() => setMessages((m) => m.slice(0, 1))}>
          <Plus size={12} /> New thread
        </Button>
        <p className="px-1 pb-1 text-2xs font-semibold uppercase tracking-wider text-faint">Threads</p>
        <div className="space-y-0.5">
          <button onClick={() => setTab('chat')} className="w-full rounded-md bg-elevated px-2 py-1.5 text-left text-xs">
            Workspace Q&A
            <span className="block text-2xs text-faint">{sourceCount} sources cited</span>
          </button>
          {['Launch risk review', 'Pricing decision log', 'Sprint retro notes'].map((thread) => (
            <button key={thread} className="w-full rounded-md px-2 py-1.5 text-left text-xs text-muted hover:bg-elevated hover:text-ink">
              {thread}
            </button>
          ))}
        </div>
        <div className="mt-3 rounded-lg border border-line bg-surface p-2">
          <p className="flex items-center gap-1 text-2xs font-medium"><Cpu size={11} /> {model}</p>
          <p className="mt-0.5 text-2xs text-faint">Embeddings: {status?.config?.embedModel ?? 'nomic-embed-text'}</p>
          <p className="mt-1 flex items-center gap-1 text-2xs text-success"><span className="h-1.5 w-1.5 rounded-full bg-success" /> {status ? 'Ollama responding' : 'Checking model…'}</p>
        </div>
        <div className="mt-2 rounded-lg border border-line bg-surface p-2 text-2xs text-faint">
          <p className="flex items-center gap-1 text-muted"><Shield size={10} /> Private by design</p>
          <p className="mt-1">Prompts, documents and embeddings stay on your machine. No third-party API calls.</p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
          <button onClick={() => setTab('chat')} className={cn('rounded-md px-2 py-1 text-xs', tab === 'chat' ? 'bg-elevated font-medium' : 'text-muted')}>Ask</button>
          <button onClick={() => setTab('agents')} className={cn('rounded-md px-2 py-1 text-xs', tab === 'agents' ? 'bg-elevated font-medium' : 'text-muted')}>Agents</button>
          <div className="ml-auto flex items-center gap-1 text-2xs text-faint">
            <Mic size={11} /> Whisper {status?.whisper?.ok ? 'ready' : 'idle'}
          </div>
        </div>

        {tab === 'chat' ? (
          <>
            <div className="flex-1 overflow-y-auto scroll-thin">
              <div className="mx-auto max-w-2xl space-y-4 px-4 py-4">
                {messages.map((message) => (
                  <div key={message.id} className={cn('flex gap-2.5', message.role === 'user' && 'justify-end')}>
                    {message.role === 'assistant' && (
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand/15 text-brand"><Brain size={14} /></span>
                    )}
                    <div className={cn('min-w-0 max-w-[85%]', message.role === 'user' && 'rounded-2xl rounded-tr-md bg-brand px-3 py-2 text-brand-ink')}>
                      {message.role === 'assistant' ? (
                        <>
                          <div className="prose-ynk whitespace-pre-wrap text-[13px] leading-relaxed text-muted">{message.text}</div>
                          {!!message.sources?.length && (
                            <div className="mt-2 space-y-1">
                              <p className="text-2xs font-medium uppercase tracking-wider text-faint">Sources</p>
                              {message.sources.map((source, i) => (
                                <button
                                  key={`${source.entityId}-${i}`}
                                  onClick={() => source.entityType === 'task' && openTask(Number(source.entityId))}
                                  className="flex w-full items-start gap-2 rounded-lg border border-line bg-surface p-2 text-left hover:border-brand/40"
                                >
                                  <span className="mt-0.5 flex h-4 w-4 items-center justify-center rounded bg-elevated text-2xs font-semibold">{i + 1}</span>
                                  {source.entityType === 'task' ? <Check size={11} className="mt-0.5 text-success" /> : <FileText size={11} className="mt-0.5 text-brand" />}
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-2xs font-medium">{source.title}</span>
                                    <span className="line-clamp-2 block text-2xs text-faint">{source.excerpt}</span>
                                  </span>
                                  <span className="text-2xs tabular-nums text-faint">{Math.round(source.score * 100)}%</span>
                                </button>
                              ))}
                            </div>
                          )}
                          <div className="mt-1.5 flex items-center gap-1 text-2xs text-faint">
                            <span>{relTime(new Date(message.at).toISOString())}</span>
                            <button
                              onClick={() => { navigator.clipboard.writeText(message.text); setCopied(message.id); setTimeout(() => setCopied(null), 1200); }}
                              className="rounded p-0.5 hover:bg-elevated hover:text-ink"
                            >
                              {copied === message.id ? <Check size={10} /> : <Copy size={10} />}
                            </button>
                            <button className="ml-auto rounded px-1 hover:bg-elevated hover:text-ink">Regenerate</button>
                          </div>
                        </>
                      ) : (
                        <p className="text-[13px]">{message.text}</p>
                      )}
                    </div>
                  </div>
                ))}
                {busy && (
                  <div className="flex items-center gap-2 text-2xs text-muted">
                    <Loader2 size={13} className="animate-spin" /> Searching tasks, docs and comments on your machine…
                  </div>
                )}
                <div ref={bottomRef} />
              </div>
            </div>

            <div className="shrink-0 border-t border-line p-3">
              <div className="mx-auto max-w-2xl">
                {localModelOffline && (
                  <p role="status" className="mb-2 text-xs text-warning">The local AI service is unavailable. Reopen YNK Brain after the service is online.</p>
                )}
                {messages.length <= 1 && (
                  <div className="mb-2 flex flex-wrap gap-1">
                    {PROMPTS.slice(0, 4).map((prompt) => (
                      <button key={prompt} disabled={localModelOffline || busy} onClick={() => ask(prompt)} className="rounded-full border border-line bg-surface px-2 py-1 text-2xs text-muted hover:border-brand/40 hover:text-ink disabled:opacity-50">
                        {prompt}
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex items-end gap-1.5 rounded-xl border border-line bg-surface p-1.5 focus-within:border-brand/50">
                  <textarea
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input); }
                    }}
                    rows={1}
                    placeholder="Ask anything about your workspace…"
                    className="max-h-32 min-h-[30px] flex-1 resize-none bg-transparent px-1.5 py-1 text-[13px] outline-none placeholder:text-faint"
                  />
                  <Tooltip label="Voice question (Whisper)">
                    <button className="icon-btn"><Mic size={14} /></button>
                  </Tooltip>
                  <Button variant="primary" size="sm" onClick={() => ask(input)} disabled={!input.trim() || busy || localModelOffline}>
                    <Send size={11} /> Ask
                  </Button>
                </div>
                <p className="mt-1 text-center text-2xs text-faint">Answers are grounded in your workspace. Verify before acting on them.</p>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 overflow-y-auto p-3 scroll-thin">
            <div className="grid gap-2.5 sm:grid-cols-2">
              {agents.map((agent) => (
                <div key={agent.id} className="rounded-xl border border-line bg-surface p-3">
                  <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand/10 text-brand"><Bot size={14} /></span>
                    <p className="text-xs font-semibold">{agent.name}</p>
                    <Badge color="#94a3b8" className="ml-auto">{agent.kind}</Badge>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-2xs leading-relaxed text-muted">{agent.instructions}</p>
                  <div className="mt-2 flex items-center gap-1.5">
                    <Button size="sm" variant="outline" onClick={async () => {
                      await api.agents.run(agent.id).catch(() => undefined);
                      setTab('chat');
                      ask(agent.instructions);
                    }}>
                      <Sparkles size={11} /> Run agent
                    </Button>
                    {agent.model && <span className="text-2xs text-faint">{agent.model}</span>}
                  </div>
                </div>
              ))}
              {!agents.length && (
                <div className="rounded-xl border border-dashed border-line p-4 text-2xs text-faint sm:col-span-2">
                  No agents configured yet. Create one through <code className="rounded bg-elevated px-1">POST /api/ai/agents</code>; runs execute on the BullMQ AI queue with the local model.
                </div>
              )}
            </div>
            <div className="mt-3 rounded-xl border border-line bg-surface p-3">
              <p className="text-xs font-semibold">Agents run through the BullMQ worker</p>
              <p className="mt-1 text-2xs leading-relaxed text-muted">
                Scheduled agents create runs and activity entries, write summaries into docs, and can post results to a chat channel.
                Configure prompts and schedules under Settings → AI. Everything uses the same local Ollama instance.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
