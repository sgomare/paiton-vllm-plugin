/** Tiny SVG charts for the Monitor screen: an arc gauge and a sparkline. */

export function Gauge({ value, max = 100, label, unit, tone }: {
  value: number | null;
  max?: number;
  label: string;
  unit: string;
  tone?: string;
}) {
  const pct = value === null ? 0 : Math.max(0, Math.min(1, value / max));
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const sweep = 0.75; // 270° arc
  const dash = circumference * sweep * pct;
  const color = tone ?? (pct > 0.85 ? 'var(--pd-danger)' : pct > 0.6 ? 'var(--pd-warn)' : 'var(--pd-accent)');

  return (
    <div className="row" style={{ gap: 10 }}>
      <svg width="84" height="84" viewBox="0 0 84 84" aria-label={`${label}: ${value ?? '—'}${unit}`}>
        <circle cx="42" cy="42" r={radius} fill="none" stroke="var(--pd-surface-3)" strokeWidth="8"
          strokeDasharray={`${circumference * sweep} ${circumference}`} strokeLinecap="round"
          transform="rotate(135 42 42)" />
        <circle cx="42" cy="42" r={radius} fill="none" stroke={value === null ? 'var(--pd-line-strong)' : color} strokeWidth="8"
          strokeDasharray={`${dash} ${circumference}`} strokeLinecap="round"
          transform="rotate(135 42 42)" style={{ transition: 'stroke-dasharray 300ms ease' }} />
        <text x="42" y="40" textAnchor="middle" fontSize="15" fontWeight="700" fill="var(--pd-ink)" fontFamily="var(--pd-font)">
          {value === null ? '—' : Math.round(value)}
        </text>
        <text x="42" y="54" textAnchor="middle" fontSize="9" fill="var(--pd-ink-faint)" fontFamily="var(--pd-font)">
          {unit}
        </text>
      </svg>
      <div className="col" style={{ gap: 2 }}>
        <span className="stat-label">{label}</span>
      </div>
    </div>
  );
}

export function Sparkline({ values, width = 220, height = 44, color = 'var(--pd-accent)', max }: {
  values: (number | null)[];
  width?: number;
  height?: number;
  color?: string;
  max?: number;
}) {
  const clean = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (clean.length < 2) {
    return <div className="muted small" style={{ height }}>No history yet</div>;
  }
  const top = max ?? Math.max(...clean, 1);
  const step = width / (values.length - 1);
  const points = values
    .map((value, index) => {
      if (value === null || !Number.isFinite(value)) return null;
      const x = index * step;
      const y = height - 2 - (Math.max(0, Math.min(top, value)) / top) * (height - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .filter((point): point is string => point !== null)
    .join(' ');
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polyline points={points} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}