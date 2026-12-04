import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

export const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);

export const DAY = 86_400_000;

export const startOfDay = (d: Date | string) => {
  const date = new Date(d);
  date.setHours(0, 0, 0, 0);
  return date;
};

export const addDays = (d: Date | string, days: number) => new Date(new Date(d).getTime() + days * DAY);

export const isSameDay = (a: Date | string, b: Date | string) => {
  const da = new Date(a);
  const db = new Date(b);
  return da.toDateString() === db.toDateString();
};

export const fmtDate = (value?: string | null, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) => {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, opts);
};

export const fmtDateTime = (value?: string | null) => {
  if (!value) return '';
  return new Date(value).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
};

export const relTime = (value?: string | null) => {
  if (!value) return '';
  const diff = Date.now() - new Date(value).getTime();
  const abs = Math.abs(diff);
  const units: Array<[number, Intl.RelativeTimeFormatUnit]> = [
    [60_000, 'second'], [3_600_000, 'minute'], [86_400_000, 'hour'],
    [604_800_000, 'day'], [2_629_800_000, 'week'], [31_557_600_000, 'month'], [Infinity, 'year'],
  ];
  const fmt = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  let last = 1000;
  for (const [limit, unit] of units) {
    if (abs < limit) {
      const divisor = last === 1000 ? 1000 : last;
      return fmt.format(-Math.round(diff / divisor), unit);
    }
    last = limit;
  }
  return fmt.format(-Math.round(diff / 31_557_600_000), 'year');
};

export const fmtDuration = (seconds: number) => {
  if (!seconds || seconds < 0) return '0m';
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  if (h === 0) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
};

export const fmtMinutes = (minutes?: number | null) => {
  if (!minutes) return '';
  return fmtDuration(minutes * 60);
};

export const fmtHours = (seconds: number) => (seconds / 3600).toFixed(1).replace(/\.0$/, '');

export const initials = (name?: string) =>
  (name ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((n) => n[0]?.toUpperCase())
    .join('');

export const colorFor = (seed: string) => {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) % 360;
  return `hsl(${hash} 65% 58%)`;
};

export const avatarColor = (name: string) => colorFor(name);

export const PRIORITIES = ['urgent', 'high', 'normal', 'low', 'none'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const PRIORITY_META: Record<string, { label: string; color: string; bg: string }> = {
  urgent: { label: 'Urgent', color: '#ef4444', bg: 'rgba(239,68,68,.14)' },
  high: { label: 'High', color: '#f59e0b', bg: 'rgba(245,158,11,.14)' },
  normal: { label: 'Normal', color: '#38bdf8', bg: 'rgba(56,189,248,.12)' },
  low: { label: 'Low', color: '#94a3b8', bg: 'rgba(148,163,184,.12)' },
  none: { label: 'None', color: '#64748b', bg: 'rgba(100,116,139,.12)' },
};

export const BUCKET_META: Record<string, { label: string; color: string }> = {
  not_started: { label: 'Not started', color: '#94a3b8' },
  active: { label: 'Active', color: '#f59e0b' },
  done: { label: 'Done', color: '#22c55e' },
  closed: { label: 'Closed', color: '#475569' },
};

export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export const percent = (value: number, total: number) => (total > 0 ? Math.round((value / total) * 100) : 0);

export const isOverdue = (task: { due_date?: string | null; completed_at?: string | null }) =>
  Boolean(task.due_date && !task.completed_at && new Date(task.due_date).getTime() < Date.now());

/** Minimal markdown -> plain text for previews. */
export const stripMd = (text: string) =>
  text.replace(/[#*_>`~\[\]()]/g, '').replace(/\s+/g, ' ').trim();

export function groupBy<T>(items: T[], key: (item: T) => string): Record<string, T[]> {
  return items.reduce<Record<string, T[]>>((acc, item) => {
    const k = key(item) || 'None';
    (acc[k] ??= []).push(item);
    return acc;
  }, {});
}

export function download(filename: string, content: string, mime = 'text/plain') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform);
export const modKey = isMac ? '⌘' : 'Ctrl';
