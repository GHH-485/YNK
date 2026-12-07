import { safeUrl } from '../lib/safeUrl';
import { useMemo, useState } from 'react';
import { Check, ChevronDown, Plus, Search, Star, X } from 'lucide-react';
import { cn, fmtDate, PRIORITY_META, PRIORITY_META as PM } from '../lib/utils';
import type { CustomFieldDef, Status, Tag, User } from '../lib/types';
import { Avatar, Badge, Menu, MenuItem, MenuLabel, Popover, Progress, StatusDot } from './ui';

export function StatusPicker({
  value, statuses, onChange, compact,
}: { value?: string | null; statuses: Status[]; onChange: (id: string) => void; compact?: boolean }) {
  const status = statuses.find((s) => s.id === value);
  return (
    <Menu
      width={210}
      trigger={
        <button
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-xs transition-colors hover:bg-elevated hover:border-line',
            compact && 'px-1',
          )}
        >
          <StatusDot color={status?.color} />
          <span className="truncate" style={{ color: status?.color }}>{status?.name ?? 'No status'}</span>
          <ChevronDown size={11} className="text-faint" />
        </button>
      }
    >
      <MenuLabel>Status</MenuLabel>
      {statuses.map((s) => (
        <MenuItem key={s.id} icon={() => <StatusDot color={s.color} />} active={s.id === value} onClick={() => onChange(s.id)}>
          {s.name}
        </MenuItem>
      ))}
    </Menu>
  );
}

export function PriorityPicker({ value, onChange }: { value: string; onChange: (p: string) => void }) {
  const meta = PRIORITY_META[value] ?? PRIORITY_META.none;
  return (
    <Menu
      width={180}
      trigger={
        <button className="inline-flex items-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-xs hover:border-line hover:bg-elevated">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: meta.color }} />
          {meta.label}
          <ChevronDown size={11} className="text-faint" />
        </button>
      }
    >
      <MenuLabel>Priority</MenuLabel>
      {Object.entries(PM).map(([key, m]) => (
        <MenuItem key={key} active={key === value} onClick={() => onChange(key)}>
          <span className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: m.color }} />
            {m.label}
          </span>
        </MenuItem>
      ))}
    </Menu>
  );
}

export function AssigneePicker({
  selected, users, onChange, children,
}: { selected: string[]; users: User[]; onChange: (ids: string[]) => void; children?: React.ReactNode }) {
  const [query, setQuery] = useState('');
  const filtered = users.filter((u) => `${u.name} ${u.email}`.toLowerCase().includes(query.toLowerCase()));
  return (
    <Menu
      width={250}
      trigger={
        children ?? (
          <button className="inline-flex items-center gap-1 rounded-md border border-transparent px-1 py-0.5 hover:border-line hover:bg-elevated">
            {selected.length ? (
              <span className="flex -space-x-1.5">
                {users.filter((u) => selected.includes(u.id)).slice(0, 3).map((u) => (
                  <Avatar key={u.id} name={u.name} src={u.avatar_url} size={18} ring />
                ))}
                {selected.length > 3 && <span className="text-2xs text-muted">+{selected.length - 3}</span>}
              </span>
            ) : (
              <span className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-faint text-faint">
                <Plus size={10} />
              </span>
            )}
          </button>
        )
      }
    >
      <div className="p-1">
        <div className="relative">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-faint" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Assign someone…"
            className="input h-7 pl-7 text-xs"
          />
        </div>
      </div>
      <div className="max-h-56 overflow-y-auto scroll-thin">
        {filtered.map((user) => {
          const isSelected = selected.includes(user.id);
          return (
            <button
              key={user.id}
              className="menu-item"
              onClick={() => onChange(isSelected ? selected.filter((id) => id !== user.id) : [...selected, user.id])}
            >
              <Avatar name={user.name} src={user.avatar_url} size={20} />
              <span className="flex-1 truncate">{user.name}</span>
              {isSelected && <Check size={13} className="text-brand" />}
            </button>
          );
        })}
        {!filtered.length && <p className="px-2 py-3 text-center text-2xs text-faint">No people match “{query}”</p>}
      </div>
    </Menu>
  );
}

export function TagPicker({
  selected, tags, onChange, children,
}: { selected: string[]; tags: Tag[]; onChange: (ids: string[]) => void; children: React.ReactNode }) {
  return (
    <Menu width={210} trigger={children}>
      <MenuLabel>Tags</MenuLabel>
      {tags.map((tag) => (
        <button
          key={tag.id}
          className="menu-item"
          onClick={() => onChange(selected.includes(tag.id) ? selected.filter((id) => id !== tag.id) : [...selected, tag.id])}
        >
          <span className="h-2 w-2 rounded-full" style={{ background: tag.color }} />
          <span className="flex-1">{tag.name}</span>
          {selected.includes(tag.id) && <Check size={13} />}
        </button>
      ))}
    </Menu>
  );
}

export function DateField({
  value, onChange, withTime, label, className,
}: { value?: string | null; onChange: (iso: string | null) => void; withTime?: boolean; label?: string; className?: string }) {
  const local = value ? new Date(value) : null;
  const inputValue = local
    ? withTime
      ? new Date(local.getTime() - local.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
      : local.toISOString().slice(0, 10)
    : '';
  return (
    <div className={cn('flex items-center gap-1', className)}>
      <input
        type={withTime ? 'datetime-local' : 'date'}
        value={inputValue}
        onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : null)}
        className="h-7 rounded-md border border-transparent bg-transparent px-1.5 text-xs text-ink outline-none hover:border-line focus:border-brand/50"
        aria-label={label}
      />
      {value && (
        <button onClick={() => onChange(null)} className="text-faint hover:text-ink" aria-label="Clear date">
          <X size={11} />
        </button>
      )}
    </div>
  );
}

export function CustomFieldCell({
  def, value, onChange, users,
}: { def: CustomFieldDef; value: any; onChange: (v: any) => void; users: User[] }) {
  const [text, setText] = useState('');
  const config = def.config ?? {};

  switch (def.field_type) {
    case 'dropdown': {
      const options: Array<{ id: string; label: string; color: string }> = config.options ?? [];
      const current = options.find((o) => o.id === value);
      return (
        <Menu
          width={190}
          trigger={
            <button className="flex items-center gap-1 rounded-md px-1 py-0.5 text-xs hover:bg-elevated">
              {current ? <Badge color={current.color}>{current.label}</Badge> : <span className="text-faint">Select…</span>}
            </button>
          }
        >
          {options.map((o) => (
            <MenuItem key={o.id} active={o.id === value} onClick={() => onChange(o.id)}>
              <span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: o.color }} />{o.label}</span>
            </MenuItem>
          ))}
          <MenuItem onClick={() => onChange(null)}>Clear</MenuItem>
        </Menu>
      );
    }
    case 'labels': {
      const options: Array<{ id: string; label: string; color: string }> = config.options ?? [];
      const selected: string[] = Array.isArray(value) ? value : [];
      return (
        <Menu
          width={190}
          trigger={
            <button className="flex flex-wrap gap-1 rounded-md px-1 py-0.5 text-xs hover:bg-elevated">
              {selected.length ? selected.map((id) => {
                const o = options.find((x) => x.id === id);
                return o ? <Badge key={id} color={o.color}>{o.label}</Badge> : null;
              }) : <span className="text-faint">Select…</span>}
            </button>
          }
        >
          {options.map((o) => (
            <MenuItem
              key={o.id}
              active={selected.includes(o.id)}
              onClick={() => onChange(selected.includes(o.id) ? selected.filter((x) => x !== o.id) : [...selected, o.id])}
            >
              <span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: o.color }} />{o.label}</span>
            </MenuItem>
          ))}
        </Menu>
      );
    }
    case 'rating': {
      const max = Number(config.max ?? 5);
      return (
        <div className="flex items-center gap-0.5">
          {Array.from({ length: max }).map((_, i) => (
            <button key={i} onClick={() => onChange(i + 1 === value ? 0 : i + 1)} aria-label={`Rate ${i + 1}`}>
              <Star size={13} className={cn(i < Number(value ?? 0) ? 'fill-warning text-warning' : 'text-line')} />
            </button>
          ))}
        </div>
      );
    }
    case 'progress': {
      const pct = Number(value ?? 0);
      return (
        <div className="flex items-center gap-2">
          <Progress value={pct} height={5} className="w-20" color={pct >= 100 ? '#22c55e' : '#6366f1'} />
          <span className="w-7 text-2xs tabular-nums text-muted">{pct}%</span>
        </div>
      );
    }
    case 'checkbox':
      return (
        <input
          type="checkbox"
          checked={Boolean(value)}
          onChange={(e) => onChange(e.target.checked)}
          className="h-3.5 w-3.5 accent-[rgb(var(--brand))]"
        />
      );
    case 'date':
      return <DateField value={value} onChange={onChange} />;
    case 'people': {
      const ids: string[] = Array.isArray(value) ? value : [];
      return <AssigneePicker selected={ids} users={users} onChange={onChange} />;
    }
    case 'currency':
      return (
        <div className="flex items-center gap-1">
          <span className="text-2xs text-faint">$</span>
          <input
            type="number"
            value={value ?? ''}
            onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
            className="w-20 bg-transparent text-xs tabular-nums outline-none"
          />
        </div>
      );
    case 'percent':
      return (
        <div className="flex items-center gap-1">
          <input
            type="number"
            value={value ?? ''}
            onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
            className="w-14 bg-transparent text-xs tabular-nums outline-none"
          />
          <span className="text-2xs text-faint">%</span>
        </div>
      );
    case 'number':
      return (
        <input
          type="number"
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          className="w-20 bg-transparent text-xs tabular-nums outline-none"
        />
      );
    case 'url':
      return (
        <a href={safeUrl(value) ?? undefined} target="_blank" rel="noopener noreferrer" className="max-w-[180px] truncate text-xs text-brand hover:underline">
          {value || 'Add link'}
        </a>
      );
    case 'email':
      return <span className="text-xs text-brand">{value || '—'}</span>;
    case 'formula':
    case 'rollup':
      return (
        <span className="text-xs tabular-nums text-muted">
          {value === null || value === undefined ? '—' : Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })}
        </span>
      );
    case 'location':
      return <span className="text-xs text-muted">{value?.address ?? (value ? `${value.lat}, ${value.lng}` : '—')}</span>;
    case 'ai_summary':
    case 'ai_sentiment':
    case 'ai_tags':
    case 'ai_translation': {
      const textValue = typeof value === 'string' ? value : value?.text ?? '';
      return (
        <div className="flex items-center gap-1.5">
          <span className="line-clamp-2 max-w-[220px] text-xs text-muted">{textValue || 'Not generated yet'}</span>
          <button onClick={() => onChange(textValue ? null : 'Executive summary: launch work is on track; two approvals remain.')} className="text-2xs text-brand hover:underline">
            {textValue ? 'clear' : 'run'}
          </button>
        </div>
      );
    }
    default:
      return (
        <input
          value={value ?? text}
          onChange={(e) => { setText(e.target.value); onChange(e.target.value); }}
          placeholder="—"
          className="w-full bg-transparent text-xs outline-none placeholder:text-faint"
        />
      );
  }
}

export function UserChip({ user, onRemove }: { user: User; onRemove?: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface py-0.5 pl-0.5 pr-1.5 text-2xs">
      <Avatar name={user.name} src={user.avatar_url} size={16} />
      {user.name.split(' ')[0]}
      {onRemove && <button onClick={onRemove} className="text-faint hover:text-ink"><X size={9} /></button>}
    </span>
  );
}

export function useStatuses(statuses: Status[] | undefined, fallback: Status[]) {
  return useMemo(() => (statuses?.length ? statuses : fallback), [statuses, fallback]);
}
