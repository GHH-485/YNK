import { useEffect, useRef, useState } from 'react';
import {
  Download, Eraser, MousePointer2, PenLine, Plus, Square, StickyNote, Trash2, Type,
} from 'lucide-react';
import { api } from '../lib/api';
import { Button, EmptyState, IconButton, Spinner, Tooltip } from '../components/ui';
import { cn, download } from '../lib/utils';
import type { Whiteboard } from '../lib/types';
import { useApp } from '../store/app';
import { useTree } from '../lib/queries';

type Tool = 'select' | 'pen' | 'eraser' | 'sticky' | 'text' | 'rect';

interface Sticky {
  id: string;
  type: 'sticky' | 'text' | 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  text: string;
}

const COLORS = ['#fde68a', '#bbf7d0', '#bfdbfe', '#fecdd3', '#e9d5ff', '#fed7aa'];

export function WhiteboardPage() {
  const openTask = useApp((s) => s.openTask);
  const { data: tree } = useTree();
  const [boards, setBoards] = useState<Whiteboard[]>([]);
  const [board, setBoard] = useState<Whiteboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [tool, setTool] = useState<Tool>('select');
  const [color, setColor] = useState('#fde68a');
  const [stickies, setStickies] = useState<Sticky[]>([]);
  const [strokes, setStrokes] = useState<Array<{ color: string; width: number; points: Array<[number, number]> }>>([]);
  const [saved, setSaved] = useState(true);
  const [boardError, setBoardError] = useState('');
  const [creatingBoard, setCreatingBoard] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const current = useRef<Array<[number, number]>>([]);
  const dragRef = useRef<{ id: string; dx: number; dy: number } | null>(null);

  const createBoard = async () => {
    const title = window.prompt('Name your whiteboard')?.trim();
    if (!title || creatingBoard) return;
    setCreatingBoard(true);
    setBoardError('');
    try {
      const created = await api.whiteboards.create(title);
      setBoards((current) => [created, ...current]);
      setBoard(created);
    } catch (error) {
      setBoardError(error instanceof Error ? error.message : 'Could not create whiteboard.');
    } finally { setCreatingBoard(false); }
  };

  useEffect(() => {
    api.whiteboards.list().then((list) => {
      setBoards(list);
      if (list[0]) setBoard(list[0]);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!board) return;
    const scene = board.scene ?? {};
    setStickies(scene.elements ?? []);
    setStrokes(scene.strokes ?? []);
    setSaved(true);
  }, [board?.id]);

  const redraw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, rect.width, rect.height);
    for (const stroke of strokes) {
      ctx.beginPath();
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = stroke.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      stroke.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.stroke();
    }
  };

  useEffect(redraw, [strokes]);

  const persist = (nextStickies: Sticky[], nextStrokes = strokes) => {
    if (!board) return;
    setSaved(false);
    const timeout = setTimeout(() => {
      api.whiteboards.update(board.id, { scene: { elements: nextStickies, strokes: nextStrokes } })
        .then(() => setSaved(true))
        .catch(() => setSaved(false));
    }, 700);
    return () => clearTimeout(timeout);
  };

  const addSticky = (x: number, y: number, type: Sticky['type'] = 'sticky') => {
    const sticky: Sticky = { id: Math.random().toString(36).slice(2, 9), type, x, y, w: type === 'sticky' ? 160 : 200, h: type === 'sticky' ? 120 : 40, color, text: '' };
    const next = [...stickies, sticky];
    setStickies(next);
    persist(next);
    setTool('select');
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (tool === 'pen' || tool === 'eraser') {
      drawing.current = true;
      current.current = [[x, y]];
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    } else if (tool === 'sticky' || tool === 'text' || tool === 'rect') {
      addSticky(x - 70, y - 40, tool === 'sticky' ? 'sticky' : tool);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drawing.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    current.current.push([x, y]);
    redraw();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (ctx && current.current.length > 1) {
      ctx.beginPath();
      ctx.strokeStyle = tool === 'eraser' ? 'rgb(10,12,16)' : '#e2e8f0';
      ctx.lineWidth = tool === 'eraser' ? 18 : 2.5;
      ctx.lineCap = 'round';
      const points = current.current;
      points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.stroke();
    }
  };

  const onPointerUp = () => {
    if (!drawing.current) return;
    drawing.current = false;
    if (current.current.length > 1) {
      if (tool === 'eraser') {
        // erase stickies under the gesture
        setStickies((prev) => prev.filter((s) => !current.current.some(([x, y]) => x > s.x && x < s.x + s.w && y > s.y && y < s.y + s.h)));
      } else {
        const next = [...strokes, { color: '#e2e8f0', width: 2.5, points: current.current }];
        setStrokes(next);
        persist(stickies, next);
      }
    }
    current.current = [];
    redraw();
  };

  const exportPng = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1400;
    canvas.height = 900;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setLineDash([4, 6]);
    ctx.strokeStyle = 'rgba(148,163,184,.18)';
    for (let x = 0; x < canvas.width; x += 32) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, canvas.height); ctx.stroke(); }
    for (let y = 0; y < canvas.height; y += 32) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(canvas.width, y); ctx.stroke(); }
    ctx.setLineDash([]);
    for (const sticky of stickies) {
      ctx.fillStyle = sticky.type === 'sticky' ? sticky.color : 'rgba(17,24,39,.85)';
      ctx.beginPath();
      ctx.roundRect(sticky.x, sticky.y, sticky.w, sticky.h, 8);
      ctx.fill();
      ctx.fillStyle = '#111827';
      ctx.font = '13px Inter, sans-serif';
      wrapText(ctx, sticky.text, sticky.x + 10, sticky.y + 24, sticky.w - 20, 18);
    }
    for (const stroke of strokes) {
      ctx.beginPath();
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = stroke.width;
      stroke.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.stroke();
    }
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${board?.title ?? 'board'}.png`;
      a.click();
      URL.revokeObjectURL(url);
    });
  };

  if (loading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (boards.length === 0) return <EmptyState icon={Square} title="No whiteboards yet"
    description={boardError || 'Create a board to sketch ideas and work together.'}
    action={<Button variant="primary" className="min-h-11" disabled={creatingBoard} onClick={createBoard}>New board</Button>} />;

  return (
    <div className="flex h-full">
      <aside className="hidden w-[210px] shrink-0 flex-col border-r border-line bg-surface/40 p-2 md:flex">
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="text-xs font-semibold">Whiteboards</span>
          <IconButton
            icon={Plus}
            label="New board"
            onClick={createBoard}
            disabled={creatingBoard}
          />
        </div>
        {boards.map((b) => (
          <button
            key={b.id}
            onClick={() => setBoard(b)}
            className={cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs', board?.id === b.id ? 'bg-elevated text-ink' : 'text-muted hover:bg-elevated/60 hover:text-ink')}
          >
            <Square size={12} className="shrink-0 text-faint" />
            <span className="flex-1 truncate">{b.title}</span>
          </button>
        ))}
        <div className="mt-3 rounded-lg border border-line bg-surface p-2 text-2xs text-faint">
          <p className="text-muted">Freehand, stickies and task cards.</p>
          <p className="mt-1">Board scenes are saved to your workspace storage.</p>
        </div>
      </aside>

      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-line p-2 md:hidden">
          <select aria-label="Whiteboard" className="input min-w-0 flex-1" value={board?.id ?? ''}
            onChange={(event) => setBoard(boards.find((item) => item.id === event.target.value) ?? null)}>
            <option value="" disabled>{boards.length ? 'Select board' : 'No whiteboards'}</option>
            {boards.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
          <IconButton icon={Plus} label="New board" className="h-11 w-11" disabled={creatingBoard} onClick={createBoard} />
        </div>
        {boardError && <p role="alert" className="px-3 py-1 text-xs text-danger">{boardError}</p>}
        <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-2.5 py-1">
          <input
            aria-label="Board title"
            value={board?.title ?? ''}
            onChange={(e) => setBoard((b) => (b ? { ...b, title: e.target.value } : b))}
            onBlur={() => board && api.whiteboards.update(board.id, { title: board.title })}
            className="min-w-0 max-w-[220px] border-none bg-transparent text-sm font-semibold outline-none"
          />
          <span className={cn('text-2xs', saved ? 'text-faint' : 'text-warning')}>{saved ? 'Saved' : 'Saving…'}</span>
          <div className="mx-1 h-4 w-px bg-line" />
          {([
            ['select', MousePointer2],
            ['pen', PenLine],
            ['eraser', Eraser],
            ['sticky', StickyNote],
            ['text', Type],
            ['rect', Square],
          ] as Array<[Tool, any]>).map(([id, Icon]) => (
            <Tooltip key={id} label={id}>
              <button
                onClick={() => setTool(id)}
                className={cn('flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-elevated hover:text-ink', tool === id && 'bg-elevated text-brand')}
              >
                <Icon size={13} />
              </button>
            </Tooltip>
          ))}
          <div className="ml-1 flex items-center gap-1">
            {COLORS.map((c) => (
              <button
                key={c}
                onClick={() => setColor(c)}
                className={cn('h-4 w-4 rounded-full border', color === c ? 'border-ink' : 'border-transparent')}
                style={{ background: c }}
                aria-label={`Colour ${c}`}
              />
            ))}
          </div>
          <div className="ml-auto flex items-center gap-1">
            <Button size="sm" variant="outline" onClick={exportPng}><Download size={11} /> Export</Button>
            <IconButton
              icon={Trash2}
              label="Clear board"
              onClick={() => {
                setStickies([]);
                setStrokes([]);
                persist([], []);
              }}
            />
          </div>
        </div>

        <div
          className="relative flex-1 touch-none overflow-hidden bg-[#0d1117]"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          style={{
            cursor: tool === 'select' ? 'default' : tool === 'eraser' ? 'cell' : 'crosshair',
            backgroundImage: 'radial-gradient(circle, rgba(148,163,184,.18) 1px, transparent 1px)',
            backgroundSize: '24px 24px',
          }}
        >
          <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
          {stickies.map((sticky) => (
            <div
              key={sticky.id}
              className="group absolute rounded-lg border border-black/10 p-2 text-[12px] text-slate-900 shadow-md"
              style={{
                left: sticky.x, top: sticky.y, width: sticky.w, minHeight: sticky.h,
                background: sticky.type === 'sticky' ? sticky.color : sticky.type === 'text' ? 'transparent' : 'rgba(17,24,39,.85)',
                color: sticky.type === 'sticky' ? '#111827' : sticky.type === 'text' ? '#e2e8f0' : '#e2e8f0',
              }}
              onPointerDown={(e) => {
                if (tool !== 'select') return;
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                dragRef.current = { id: sticky.id, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (!dragRef.current || dragRef.current.id !== sticky.id) return;
                const parent = e.currentTarget.parentElement!.getBoundingClientRect();
                const x = e.clientX - parent.left - dragRef.current.dx;
                const y = e.clientY - parent.top - dragRef.current.dy;
                setStickies((prev) => prev.map((s) => (s.id === sticky.id ? { ...s, x, y } : s)));
              }}
              onPointerUp={() => {
                if (dragRef.current?.id === sticky.id) {
                  dragRef.current = null;
                  persist(stickies);
                }
              }}
            >
              <textarea
                value={sticky.text}
                onChange={(e) => setStickies((prev) => prev.map((s) => (s.id === sticky.id ? { ...s, text: e.target.value } : s)))}
                onBlur={() => persist(stickies)}
                placeholder="Write here…"
                className="h-full min-h-[60px] w-full resize-none bg-transparent outline-none placeholder:text-slate-500"
              />
              <div className="mt-1 flex items-center justify-between opacity-0 group-hover:opacity-100">
                <button
                  onClick={async () => {
                    const list = tree?.spaces[0]?.lists[0];
                    if (!list) return;
                    const created = await api.tasks.create({ listId: list.id, title: sticky.text.slice(0, 140) || 'Whiteboard note' });
                    openTask(created.id);
                  }}
                  className="rounded px-1 text-[10px] text-slate-600 hover:bg-black/10"
                >
                  → task
                </button>
                <button
                  onClick={() => {
                    const next = stickies.filter((s) => s.id !== sticky.id);
                    setStickies(next);
                    persist(next);
                  }}
                  className="rounded px-1 text-[10px] text-slate-600 hover:bg-black/10"
                >
                  delete
                </button>
              </div>
            </div>
          ))}
          {!stickies.length && !strokes.length && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <p className="rounded-lg border border-line bg-surface/80 px-3 py-2 text-xs text-muted backdrop-blur">
                Pick the sticky tool and click the board to add a note.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, lineHeight: number) {
  const words = text.split(' ');
  let line = '';
  let offset = 0;
  for (const word of words) {
    const test = `${line}${word} `;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, y + offset);
      line = `${word} `;
      offset += lineHeight;
    } else {
      line = test;
    }
  }
  ctx.fillText(line, x, y + offset);
}
