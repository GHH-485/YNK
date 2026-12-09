import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Loader2, Search, X } from 'lucide-react';
import { cn, avatarColor, initials } from '../lib/utils';

export const Button = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: 'default' | 'primary' | 'outline' | 'ghost' | 'danger';
    size?: 'sm' | 'md' | 'icon';
    loading?: boolean;
  }
>(({ className, variant = 'default', size = 'md', loading, children, disabled, ...props }, ref) => (
  <button
    ref={ref}
    disabled={disabled || loading}
    className={cn(
      'btn',
      variant === 'primary' && 'btn-primary',
      variant === 'outline' && 'btn-outline',
      variant === 'ghost' && 'btn-ghost',
      variant === 'danger' && 'btn-danger',
      size === 'sm' && 'h-7 px-2 text-xs',
      size === 'icon' && 'h-7 w-7 px-0',
      className,
    )}
    {...props}
  >
    {loading && <Loader2 size={13} className="animate-spin" />}
    {children}
  </button>
));
Button.displayName = 'Button';

export function IconButton({
  icon: Icon, label, className, ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: any; label: string }) {
  return (
    <button className={cn('icon-btn', className)} aria-label={label} title={label} {...props}>
      <Icon size={15} />
    </button>
  );
}

export function Avatar({
  name, src, size = 24, className, ring,
}: { name?: string; src?: string | null; size?: number; className?: string; ring?: boolean }) {
  const label = name ?? '?';
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-white',
        ring && 'ring-2 ring-surface',
        className,
      )}
      style={{
        width: size, height: size, fontSize: Math.max(9, size * 0.38),
        background: src ? undefined : avatarColor(label),
      }}
      title={label}
    >
      {src && /^(https:\/\/|\/storage\/|data:image\/(png|jpeg|gif|webp);)/i.test(src) ? <img src={src} alt={label} referrerPolicy="no-referrer" className="h-full w-full object-cover" /> : initials(label)}
    </span>
  );
}

export function AvatarStack({ users, max = 4, size = 22 }: {
  users: Array<{ id?: string; name?: string; user_id?: string; avatar_url?: string | null }>;
  max?: number; size?: number;
}) {
  const shown = users.slice(0, max);
  return (
    <span className="flex items-center -space-x-1.5">
      {shown.map((u, i) => (
        <Avatar key={u.id ?? u.user_id ?? i} name={u.name} src={u.avatar_url} size={size} ring />
      ))}
      {users.length > max && (
        <span
          className="inline-flex items-center justify-center rounded-full bg-elevated text-2xs font-medium text-muted ring-2 ring-surface"
          style={{ width: size, height: size }}
        >
          +{users.length - max}
        </span>
      )}
    </span>
  );
}

export function Badge({
  children, color, className, dot, soft = true,
}: { children: React.ReactNode; color?: string; className?: string; dot?: boolean; soft?: boolean }) {
  return (
    <span
      className={cn('chip', className)}
      style={
        color
          ? {
              color: soft ? color : '#fff',
              background: soft ? `${color}1f` : color,
              border: soft ? undefined : `1px solid ${color}`,
            }
          : undefined
      }
    >
      {dot && <span className="h-1.5 w-1.5 rounded-full" style={{ background: color ?? 'currentColor' }} />}
      {children}
    </span>
  );
}

export function StatusDot({ color, size = 8 }: { color?: string | null; size?: number }) {
  return <span className="inline-block shrink-0 rounded-full" style={{ width: size, height: size, background: color ?? '#94a3b8' }} />;
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function Progress({
  value, color = '#6366f1', className, height = 6,
}: { value: number; color?: string; className?: string; height?: number }) {
  return (
    <div className={cn('w-full overflow-hidden rounded-full bg-line', className)} style={{ height }}>
      <div
        className="h-full rounded-full transition-all duration-300"
        style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: color }}
      />
    </div>
  );
}

export function Tooltip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span className="group relative inline-flex">
      {children}
      <span className="pointer-events-none absolute -top-7 left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-md border border-line bg-elevated px-1.5 py-1 text-2xs text-ink opacity-0 shadow-panel transition-opacity group-hover:opacity-100">
        {label}
      </span>
    </span>
  );
}

export function Modal({
  open, onClose, children, className, width = 'max-w-3xl',
}: { open: boolean; onClose: () => void; children: React.ReactNode; className?: string; width?: string }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/55 p-3 backdrop-blur-[2px] sm:p-6" onMouseDown={onClose}>
      <div
        className={cn('animate-slide-up w-full rounded-2xl border border-line bg-surface shadow-pop', width, className)}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({
  open, onClose, children, side = 'right', width = 'w-[420px]',
}: { open: boolean; onClose: () => void; children: React.ReactNode; side?: 'right' | 'left'; width?: string }) {
  useEffect(() => {
    if (!open) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => window.removeEventListener('keydown', handleEscape, true);
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-40 flex bg-black/40" onMouseDown={onClose}>
      <div
        className={cn('absolute top-0 h-full max-w-full animate-fade-in border-line bg-surface shadow-pop', width, side === 'right' ? 'right-0 border-l' : 'left-0 border-r')}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Menu({
  trigger, children, align = 'left', width,
}: { trigger: React.ReactNode; children: React.ReactNode; align?: 'left' | 'right'; width?: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      ref.current?.querySelector<HTMLElement>('[data-menu-trigger] button')?.focus();
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onEscape, true);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onEscape, true);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <div data-menu-trigger onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>{trigger}</div>
      {open && (
        <div
          className={cn('menu absolute top-full mt-1 animate-fade-in', align === 'right' ? 'right-0' : 'left-0')}
          style={width ? { width } : undefined}
          onClick={() => setOpen(false)}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function MenuItem({
  children, onClick, icon: Icon, danger, active,
}: { children: React.ReactNode; onClick?: () => void; icon?: any; danger?: boolean; active?: boolean }) {
  return (
    <button
      className={cn('menu-item', danger && 'text-danger hover:bg-danger/10', active && 'bg-elevated')}
      onClick={onClick}
    >
      {Icon && <Icon size={14} className="shrink-0 opacity-70" />}
      <span className="flex-1 truncate">{children}</span>
      {active && <Check size={13} />}
    </button>
  );
}

export function MenuLabel({ children }: { children: React.ReactNode }) {
  return <div className="px-2.5 py-1.5 text-2xs font-semibold uppercase tracking-wider text-faint">{children}</div>;
}

export function Popover({
  trigger, children, className, align = 'left', defaultOpen = false,
}: { trigger: React.ReactNode; children: React.ReactNode; className?: string; align?: 'left' | 'right'; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <div onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>{trigger}</div>
      {open && (
        <div
          className={cn('absolute top-full z-40 mt-1 animate-fade-in rounded-xl border border-line bg-surface p-3 shadow-pop', align === 'right' ? 'right-0' : 'left-0', className)}
          onClick={(e) => e.stopPropagation()}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function Tabs({
  tabs, value, onChange, className, size = 'md',
}: {
  tabs: Array<{ id: string; label: React.ReactNode; count?: number }>;
  value: string; onChange: (id: string) => void; className?: string; size?: 'sm' | 'md';
}) {
  return (
    <div className={cn('flex items-center gap-0.5 overflow-x-auto scroll-thin', className)}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          onClick={() => onChange(tab.id)}
          className={cn(
            'relative shrink-0 rounded-lg font-medium transition-colors',
            size === 'sm' ? 'px-2 py-1 text-xs' : 'px-2.5 py-1.5 text-[13px]',
            value === tab.id ? 'bg-elevated text-ink' : 'text-muted hover:bg-elevated/60 hover:text-ink',
          )}
        >
          {tab.label}
          {tab.count !== undefined && <span className="ml-1.5 text-2xs text-faint">{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function SearchInput({
  value, onChange, placeholder = 'Search…', className, autoFocus,
}: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string; autoFocus?: boolean }) {
  return (
    <div className={cn('relative', className)}>
      <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
      <input
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="input pl-8"
      />
      {value && (
        <button className="absolute right-2 top-1/2 -translate-y-1/2 text-faint hover:text-ink" onClick={() => onChange('')}>
          <X size={13} />
        </button>
      )}
    </div>
  );
}

export function Select({
  value, onChange, options, className, placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
  className?: string;
  placeholder?: string;
}) {
  return (
    <div className={cn('relative', className)}>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="input appearance-none pr-7"
      >
        {placeholder && <option value="">{placeholder}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <ChevronDown size={13} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-faint" />
    </div>
  );
}

export function EmptyState({
  icon: Icon, title, description, action, className,
}: { icon?: any; title: string; description?: string; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-3 px-6 py-16 text-center', className)}>
      {Icon && (
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-elevated text-muted">
          <Icon size={22} />
        </div>
      )}
      <div>
        <p className="text-sm font-semibold">{title}</p>
        {description && <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-muted">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 size={16} className={cn('animate-spin text-muted', className)} />;
}

export function Checkbox({
  checked, onChange, className,
}: { checked: boolean; onChange: (v: boolean) => void; className?: string }) {
  return (
    <button
      onClick={(e) => { e.stopPropagation(); onChange(!checked); }}
      className={cn(
        'flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors',
        checked ? 'border-brand bg-brand text-brand-ink' : 'border-line hover:border-faint',
        className,
      )}
      aria-checked={checked}
      role="checkbox"
    >
      {checked && <Check size={11} strokeWidth={3} />}
    </button>
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-muted">{label}</label>
      {children}
      {hint && <p className="text-2xs text-faint">{hint}</p>}
    </div>
  );
}

const ToggleCtx = createContext<{ on: boolean; toggle: () => void }>({ on: false, toggle: () => {} });
export function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={() => onChange(!checked)}
      className={cn('relative h-5 w-9 shrink-0 rounded-full transition-colors', checked ? 'bg-brand' : 'bg-line')}
      role="switch"
      aria-checked={checked}
    >
      <span
        className={cn('absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-4.5' : 'translate-x-0.5')}
        style={{ transform: `translateX(${checked ? 18 : 2}px)` }}
      />
    </button>
  );
}

export function Stat({ label, value, hint, accent }: { label: string; value: React.ReactNode; hint?: string; accent?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <p className="text-2xs font-medium uppercase tracking-wider text-faint">{label}</p>
      <p className="mt-1.5 text-2xl font-semibold tracking-tight" style={accent ? { color: accent } : undefined}>{value}</p>
      {hint && <p className="mt-0.5 text-2xs text-muted">{hint}</p>}
    </div>
  );
}
