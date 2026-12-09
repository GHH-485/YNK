import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import Placeholder from '@tiptap/extension-placeholder';
import {
  BadgeCheck, Bold, Check, ChevronDown, ChevronRight, Code, Download, FileText,
  Heading1, Heading2, Italic, Link2, List, ListOrdered, Plus, Quote, Search,
  Share2, ShieldCheck, Sparkles, Trash2, Users,
} from 'lucide-react';
import { api, isDemo } from '../lib/api';
import { useTree, useWorkspace } from '../lib/queries';
import { useApp } from '../store/app';
import { Button, EmptyState, IconButton, Menu, MenuItem, Modal, SearchInput, Spinner, Tooltip } from '../components/ui';
import { cn, download, relTime } from '../lib/utils';
import type { Doc } from '../lib/types';

function encodeDocState(doc: Y.Doc): string {
  const update = Y.encodeStateAsUpdate(doc);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < update.length; i += chunk) {
    binary += String.fromCharCode(...update.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function docTree(docs: Array<{ id: string; parent_doc_id?: string | null; title: string; icon?: string | null; verified?: boolean }>) {
  const byParent: Record<string, typeof docs> = {};
  for (const doc of docs) {
    const key = doc.parent_doc_id ?? 'root';
    (byParent[key] ??= []).push(doc);
  }
  return byParent;
}

function DocTree({ parentId = 'root', docs, depth = 0 }: { parentId?: string; docs: any[]; depth?: number }) {
  const navigate = useNavigate();
  const { id } = useParams();
  const expanded = useApp((s) => s.expandedDocs);
  const toggleDoc = useApp((s) => s.toggleDoc);
  const node = useTree();
  const map = useMemo(() => docTree(docs), [docs]);
  const children = map[parentId] ?? [];

  return (
    <>
      {children.map((doc) => {
        const hasChildren = Boolean(map[doc.id]?.length);
        const isOpen = expanded.includes(doc.id);
        return (
          <div key={doc.id}>
            <div className={cn('group flex items-center rounded-md pr-1', id === doc.id && 'bg-elevated')}>
              <button
                onClick={() => toggleDoc(doc.id)}
                className={cn('ml-1 flex h-5 w-4 items-center justify-center text-faint', !hasChildren && 'invisible')}
              >
                {isOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              </button>
              <button
                onClick={() => navigate(`/docs/${doc.id}`)}
                className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-1 text-left text-xs text-muted hover:text-ink"
                style={{ paddingLeft: depth * 6 }}
              >
                <FileText size={12} className="shrink-0 opacity-60" />
                <span className="flex-1 truncate">{doc.title}</span>
                {doc.verified && <BadgeCheck size={11} className="shrink-0 text-success" />}
              </button>
            </div>
            {isOpen && hasChildren && <DocTree parentId={doc.id} docs={docs} depth={depth + 1} />}
          </div>
        );
      })}
    </>
  );
}

function Editor({ doc, onSaved }: { doc: Doc; onSaved: () => void }) {
  const [aiError, setAiError] = useState('');
  const { data: workspace } = useWorkspace();
  const [title, setTitle] = useState(doc.title);
  const [verified, setVerified] = useState(Boolean(doc.verified));
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [query, setQuery] = useState('');
  const ydocRef = useRef<Y.Doc | null>(null);
  if (!ydocRef.current) ydocRef.current = new Y.Doc();
  const providerRef = useRef<WebsocketProvider | null>(null);
  const [peers, setPeers] = useState(0);
  const [synced, setSynced] = useState(isDemo());

  useEffect(() => {
    const ydoc = ydocRef.current!;
    if (!isDemo() && localStorage.getItem('ynk.token')) {
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      const provider = new WebsocketProvider(
        `${protocol}://${location.host}/ws/yjs`,
        `doc:${doc.id}`,
        ydoc,
        { params: { token: localStorage.getItem('ynk.token') ?? '' } },
      );
      provider.on('sync', (isSynced: boolean) => setSynced(isSynced));
      provider.on('status', (event: { status: string }) => setPeers(event.status === 'connected' ? provider.awareness.getStates().size : 0));
      providerRef.current = provider;
    }
    return () => {
      providerRef.current?.destroy();
      providerRef.current = null;
    };
  }, [doc.id]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ history: false }),
      Collaboration.configure({ document: ydocRef.current!, field: 'default' }),
      Placeholder.configure({ placeholder: 'Start writing. Use / for commands, @ to mention, [[ to link pages…' }),
    ],
    editorProps: {
      attributes: { class: 'ProseMirror focus:outline-none' },
    },
    onUpdate: ({ editor: ed }) => {
      if (isDemo()) {
        setSaving('saving');
        const text = ed.getText();
        api.docs.update(doc.id, { content_text: text, title }).finally(() => {
          setSaving('saved');
          onSaved();
        });
      }
    },
  });

  useEffect(() => {
    if (!editor) return;
    if (isDemo() && doc.content_text) {
      const html = doc.content_text
        .split('\n\n')
        .map((block) => {
          const lines = block.split('\n');
          return lines.map((line) => {
            if (line.startsWith('• ') || line.startsWith('- ')) return `<li>${line.slice(2)}</li>`;
            return line ? `<p>${line}</p>` : '';
          }).join('');
        })
        .join('')
        .replace(/(<li>.*?<\/li>)+/g, (m) => `<ul>${m}</ul>`);
      editor.commands.setContent(html || '<p></p>');
    }
  }, [editor, doc.id]);

  useEffect(() => {
    if (!editor) return;
    const timeout = setTimeout(async () => {
      if (isDemo() || !synced) return;
      setSaving('saving');
      const contentText = editor.getText();
      const state = ydocRef.current ? encodeDocState(ydocRef.current) : undefined;
      await api.docs.update(doc.id, { content_text: contentText, content_state: state });
      setSaving('saved');
      onSaved();
    }, 1200);
    return () => clearTimeout(timeout);
  }, [editor?.state.doc.content.size, title, synced]);

  if (!editor) return <Spinner />;

  const saveTitle = async () => {
    if (title.trim() && title !== doc.title) {
      await api.docs.update(doc.id, { title: title.trim() });
      onSaved();
    }
  };

  const wordCount = editor.getText().split(/\s+/).filter(Boolean).length;

  return (
    <div className="mx-auto max-w-3xl px-5 py-6 sm:px-8">
      <div className="mb-2 flex items-center gap-2 text-2xs text-faint">
        <span>Docs</span>
        <ChevronRight size={10} />
        <span className="text-muted">{doc.title}</span>
        {verified && (
          <span className="ml-1 flex items-center gap-1 rounded-full bg-success/10 px-1.5 py-0.5 text-success">
            <ShieldCheck size={10} /> Verified wiki
          </span>
        )}
        <span className="ml-auto">{saving === 'saving' ? 'Saving…' : saving === 'saved' ? 'Saved' : ''}</span>
        {peers > 1 && <span className="flex items-center gap-1 text-brand"><Users size={10} /> {peers} editing</span>}
      </div>

      <div className="group flex items-start gap-2">
        <span className="mt-2 text-3xl">{doc.icon === 'book-open' ? '📘' : doc.icon === 'rocket' ? '🚀' : doc.icon === 'code' ? '🧑‍💻' : '📄'}</span>
        <textarea
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={saveTitle}
          rows={1}
          className="mt-1 w-full resize-none bg-transparent text-3xl font-bold tracking-tight outline-none"
        />
      </div>
      <div className="mb-4 mt-1 flex flex-wrap items-center gap-3 text-2xs text-faint">
        <span>Updated {doc.updated_at ? relTime(doc.updated_at) : 'just now'}</span>
        <span>{wordCount} words</span>
        <button
          onClick={async () => {
            await api.docs.verify(doc.id, !verified);
            setVerified((v) => !v);
            onSaved();
          }}
          className={cn('flex items-center gap-1 rounded-full border px-1.5 py-0.5', verified ? 'border-success/40 text-success' : 'border-line hover:border-brand/40 hover:text-brand')}
        >
          <BadgeCheck size={10} /> {verified ? 'Verified until Jan' : 'Mark verified'}
        </button>
        <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-success" /> Yjs CRDT</span>
      </div>

      <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-0.5 rounded-lg border border-line bg-surface/95 p-1 backdrop-blur">
        {[
          { icon: Bold, run: () => editor.chain().focus().toggleBold().run(), active: editor.isActive('bold'), label: 'Bold' },
          { icon: Italic, run: () => editor.chain().focus().toggleItalic().run(), active: editor.isActive('italic'), label: 'Italic' },
          { icon: Heading1, run: () => editor.chain().focus().toggleHeading({ level: 1 }).run(), active: editor.isActive('heading', { level: 1 }), label: 'H1' },
          { icon: Heading2, run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(), active: editor.isActive('heading', { level: 2 }), label: 'H2' },
          { icon: List, run: () => editor.chain().focus().toggleBulletList().run(), active: editor.isActive('bulletList'), label: 'Bullets' },
          { icon: ListOrdered, run: () => editor.chain().focus().toggleOrderedList().run(), active: editor.isActive('orderedList'), label: 'Numbered' },
          { icon: Quote, run: () => editor.chain().focus().toggleBlockquote().run(), active: editor.isActive('blockquote'), label: 'Quote' },
          { icon: Code, run: () => editor.chain().focus().toggleCodeBlock().run(), active: editor.isActive('codeBlock'), label: 'Code' },
        ].map((action) => (
          <Tooltip key={action.label} label={action.label}>
            <button
              onClick={action.run}
              className={cn('flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-elevated hover:text-ink', action.active && 'bg-elevated text-ink')}
            >
              <action.icon size={13} />
            </button>
          </Tooltip>
        ))}
        <span className="mx-1 h-4 w-px bg-line" />
        {workspace?.features?.ai !== false && <Menu
          width={190}
          trigger={<button className="flex h-6 items-center gap-1 rounded px-1 text-2xs text-brand hover:bg-brand/10"><Sparkles size={11} /> AI</button>}
        >
          <MenuItem onClick={async () => {
            setAiError('');
            try {
              const status = await api.ai.status();
              if (status.ready === false || (status.config?.provider === 'ollama' && !status.ollama?.ok)) {
                setAiError('The local AI service is unavailable.');
                return;
              }
              const result = await api.ai.chat(`Summarise this wiki page in three bullets:\n\n${editor.getText().slice(0, 4000)}`);
              const paragraphs = result.answer.split('\n').filter((line) => line.trim())
                .map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] }));
              if (paragraphs.length) editor.chain().focus().insertContent(paragraphs).run();
            } catch (error) {
              setAiError(error instanceof Error ? error.message : 'Could not summarise this page.');
            }
          }}>Summarise page</MenuItem>
        </Menu>}
        {aiError && <p role="status" className="text-xs text-muted">{aiError}</p>}
        <div className="ml-auto flex items-center gap-1">
          <Menu
            align="right"
            trigger={<button className="flex h-6 items-center gap-1 rounded px-1 text-2xs text-muted hover:bg-elevated hover:text-ink"><Download size={11} /> Export</button>}
          >
            <MenuItem onClick={() => download(`${doc.title}.md`, `# ${doc.title}\n\n${editor.getText()}`, 'text/markdown')}>Markdown</MenuItem>
            <MenuItem onClick={() => download(`${doc.title}.html`, `<!doctype html><h1>${doc.title}</h1><pre>${editor.getText()}</pre>`, 'text/html')}>HTML</MenuItem>
            <MenuItem onClick={() => window.print()}>PDF (print)</MenuItem>
          </Menu>
          <Button size="sm" variant="ghost"><Share2 size={11} /> Share</Button>
        </div>
      </div>

      <div className="ynk-editor">
        <EditorContent editor={editor} />
      </div>

      <div className="mt-8 flex flex-wrap gap-2 border-t border-line pt-3 text-2xs text-faint">
        <span className="rounded-full border border-line px-2 py-0.5">Embedded task</span>
        <span className="rounded-full border border-line px-2 py-0.5">/callout</span>
        <span className="rounded-full border border-line px-2 py-0.5">/table</span>
        <span className="rounded-full border border-line px-2 py-0.5">Bidirectional links</span>
        <span className="ml-auto flex items-center gap-1"><Users size={10} /> {doc.children?.length ?? 0} nested pages</span>
      </div>
    </div>
  );
}

export function DocsPage() {
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { data: tree, refetch } = useTree();
  const openTask = useApp((s) => s.openTask);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [sidebar, setSidebar] = useState(true);
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const showCreate = () => {
    setTitle('');
    setCreateError('');
    setSearchParams({ new: '1' });
  };
  const closeCreate = () => {
    if (!creating) setSearchParams({}, { replace: true });
  };

  const docs = tree?.docs ?? [];
  const filtered = query ? docs.filter((d) => d.title.toLowerCase().includes(query.toLowerCase())) : docs;
  const activeId = id ?? docs[0]?.id;

  useEffect(() => {
    if (!activeId) return;
    setLoading(true);
    api.docs.get(activeId).then((d) => setDoc(d)).catch(() => setDoc(null)).finally(() => setLoading(false));
  }, [activeId]);

  return (
    <div className="flex h-full">
      <Modal open={searchParams.get('new') === '1'} onClose={closeCreate} width="max-w-sm">
        <form className="space-y-3 p-4" onSubmit={async (event) => {
          event.preventDefault();
          if (!title.trim() || creating) return;
          setCreating(true);
          setCreateError('');
          try {
            const created = await api.docs.create(title.trim());
            await refetch();
            navigate(`/docs/${created.id}`, { replace: true });
          } catch (error) {
            setCreateError(error instanceof Error ? error.message : 'Could not create page.');
          } finally { setCreating(false); }
        }}>
          <label className="block text-sm">Page title
            <input className="input mt-1" value={title} onChange={(event) => setTitle(event.target.value)} required autoFocus />
          </label>
          {createError && <p role="alert" className="text-xs text-danger">{createError}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={closeCreate} disabled={creating}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!title.trim()} loading={creating}>Create page</Button>
          </div>
        </form>
      </Modal>
      <aside className={cn('w-[230px] shrink-0 border-r border-line bg-surface/50 p-2', sidebar ? 'block' : 'hidden', 'md:block')}>
        <div className="mb-2 flex items-center gap-1">
          <SearchInput value={query} onChange={setQuery} placeholder="Find a page…" className="flex-1" />
          <IconButton
            icon={Plus}
            label="New page"
            onClick={showCreate}
          />
        </div>
        <p className="px-1 pb-1 text-2xs font-semibold uppercase tracking-wider text-faint">Workspace wiki</p>
        <div className="max-h-[calc(100vh-160px)] overflow-y-auto scroll-thin">
          <DocTree docs={filtered} />
        </div>
        <div className="mt-3 rounded-lg border border-line bg-surface p-2 text-2xs text-faint">
          <p className="flex items-center gap-1 text-muted"><ShieldCheck size={10} /> Verified wikis</p>
          <p className="mt-1">Pages with an unexpired verified badge are preferred sources for YNK Brain answers.</p>
        </div>
      </aside>

      <div className="min-w-0 flex-1 overflow-y-auto scroll-thin">
        {loading ? (
          <div className="flex h-40 items-center justify-center"><Spinner /></div>
        ) : doc ? (
          <>
            <div className="flex items-center gap-1 border-b border-line px-3 py-1.5 md:hidden">
              <button onClick={() => setSidebar((s) => !s)} className="btn text-xs">Pages</button>
            </div>
            <Editor key={doc.id} doc={doc} onSaved={() => refetch()} />
          </>
        ) : (
          <EmptyState
            icon={FileText}
            title="No page selected"
            description="Create a doc to start your workspace wiki. Verified pages become trusted answers for YNK Brain."
            action={<Button variant="primary" onClick={showCreate}><Plus size={13} /> New page</Button>}
          />
        )}
      </div>
    </div>
  );
}
