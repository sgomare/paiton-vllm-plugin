/** Tiny SVG charts for the Monitor screen: a sparkline. */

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