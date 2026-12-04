import { useId } from 'react';
import { cn } from '../lib/utils';

export interface ChartDatum {
  label: string;
  value: number;
  color?: string;
}

const PALETTE = ['#6366f1', '#22c55e', '#f59e0b', '#ec4899', '#06b6d4', '#a78bfa', '#ef4444', '#84cc16'];

export function BarChart({ data, height = 170, className }: { data: ChartDatum[]; height?: number; className?: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className={cn('flex items-end gap-2', className)} style={{ height }}>
      {data.map((d, i) => (
        <div key={d.label} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
          <span className="text-2xs tabular-nums text-muted opacity-0 transition-opacity group-hover:opacity-100">{d.value}</span>
          <div
            className="w-full rounded-t-md transition-all duration-500"
            style={{
              height: `${Math.max(4, (d.value / max) * (height - 40))}px`,
              background: d.color ?? PALETTE[i % PALETTE.length],
              opacity: 0.9,
            }}
            title={`${d.label}: ${d.value}`}
          />
          <span className="w-full truncate text-center text-2xs text-faint">{d.label}</span>
        </div>
      ))}
    </div>
  );
}

export function LineChart({
  data, height = 170, area, className,
}: { data: ChartDatum[]; height?: number; area?: boolean; className?: string }) {
  const id = useId().replace(/:/g, '');
  const width = 520;
  const max = Math.max(1, ...data.map((d) => d.value));
  const points = data.map((d, i) => {
    const x = data.length === 1 ? width / 2 : (i / (data.length - 1)) * (width - 24) + 12;
    const y = height - 26 - (d.value / max) * (height - 44);
    return { x, y, ...d };
  });
  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
  const areaPath = `${path} L ${points[points.length - 1]?.x ?? 0} ${height - 26} L ${points[0]?.x ?? 0} ${height - 26} Z`;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className={cn('w-full', className)} style={{ height }} preserveAspectRatio="none">
      <defs>
        <linearGradient id={`g-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#6366f1" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <line key={f} x1={0} x2={width} y1={height - 26 - f * (height - 44)} y2={height - 26 - f * (height - 44)} stroke="rgb(var(--line))" strokeDasharray="3 5" strokeWidth={0.7} />
      ))}
      {area && <path d={areaPath} fill={`url(#g-${id})`} />}
      <path d={path} fill="none" stroke="#6366f1" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      {points.map((p) => (
        <g key={p.label}>
          <circle cx={p.x} cy={p.y} r={2.5} fill="#6366f1" />
          <title>{`${p.label}: ${p.value}`}</title>
        </g>
      ))}
      {points.filter((_, i) => i % Math.ceil(points.length / 5) === 0).map((p) => (
        <text key={`t-${p.label}`} x={p.x} y={height - 8} textAnchor="middle" className="fill-faint" style={{ fontSize: 8 }}>
          {p.label}
        </text>
      ))}
    </svg>
  );
}

export function DonutChart({ data, size = 160, thickness = 18 }: { data: ChartDatum[]; size?: number; thickness?: number }) {
  const total = data.reduce((a, d) => a + d.value, 0) || 1;
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <div className="flex items-center gap-4">
      <svg width={size} height={size} className="shrink-0 -rotate-90">
        {data.map((d, i) => {
          const fraction = d.value / total;
          const dash = fraction * circumference;
          const el = (
            <circle
              key={d.label}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={d.color ?? PALETTE[i % PALETTE.length]}
              strokeWidth={thickness}
              strokeDasharray={`${Math.max(0, dash - 2)} ${circumference}`}
              strokeDashoffset={-offset}
              strokeLinecap="round"
            />
          );
          offset += dash;
          return el;
        })}
        <circle cx={size / 2} cy={size / 2} r={radius - thickness / 2 - 3} fill="none" stroke="rgb(var(--line))" strokeWidth={0.5} />
      </svg>
      <div className="min-w-0 flex-1 space-y-1">
        {data.map((d, i) => (
          <div key={d.label} className="flex items-center gap-1.5 text-2xs">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: d.color ?? PALETTE[i % PALETTE.length] }} />
            <span className="flex-1 truncate text-muted">{d.label}</span>
            <span className="tabular-nums text-faint">{d.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Sparkline({ data, height = 34, color = '#6366f1' }: { data: number[]; height?: number; color?: string }) {
  const max = Math.max(1, ...data);
  const points = data.map((v, i) => `${(i / Math.max(1, data.length - 1)) * 100},${height - (v / max) * (height - 4) - 2}`).join(' ');
  return (
    <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }}>
      <polyline points={points} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" strokeLinecap="round" />
    </svg>
  );
}
